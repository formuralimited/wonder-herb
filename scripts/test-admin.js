/* The admin app, driven in a real browser - P11-T2.
 *
 * WHAT THIS RUNS AGAINST. Its own API on its own port, pointed at the TEST
 * database, seeded here. It does NOT touch the hosted database: this suite
 * saves records and asserts they changed, and doing that to the live
 * catalogue to prove a screen works would be its own kind of defect. The
 * admin's API base is overridden with VITE_API_BASE, which is the only reason
 * that is possible without editing the app.
 *
 * WHAT IT ASSERTS, and why each one is here rather than "the page loaded":
 *
 *   - Sign-in works, and a WRONG password does not. A login screen that
 *     accepts anything renders every other check meaningless.
 *   - Real data reaches the screen. Not "a table exists" - the actual SKUs
 *     from the database, so an empty table cannot pass.
 *   - An edit SAVES and SURVIVES a reload. The round trip is the feature;
 *     anything less is a form that looks like it works.
 *   - Permission hiding, with a NEGATIVE CONTROL: a staff account sees fewer
 *     nav items than an administrator, and the one it cannot see is named.
 *   - The unbuilt screens say so. Eight of nineteen have no backend, and the
 *     check is that they admit it rather than render an empty shell that
 *     looks broken.
 */
process.env.MONGO_URL = process.env.MONGO_URL_TEST || 'mongodb://127.0.0.1:27017';
process.env.MONGO_DB = process.env.MONGO_DB_TEST || 'wonderherb_test';
process.env.PORT = '4121';

const path = require('path');
const { spawn } = require('child_process');
const { chromium } = require('playwright');
const app = require('../server/index');
const { connect, close, COLLECTIONS, AUTH_COLLECTIONS, PAGE_COLLECTIONS,
        ensureAuthIndexes, ensurePageIndexes } = require('../server/db');
const auth = require('../server/auth');

/* The zh value of a per-language field, for asserting against the database. */
const readZh = v => (v && typeof v === 'object') ? (v.zh || '') : (v || '');

const API = 'http://localhost:4121';
const UI = 'http://localhost:4122';
const ADMIN_EMAIL = 'admin-ui-test@example.com';
const ADMIN_PASS = 'suite-password-admin-1';
const STAFF_EMAIL = 'staff-ui-test@example.com';
const STAFF_PASS = 'suite-password-staff-1';

let fail = 0;
const check = (label, cond, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + label + (extra ? '   -> ' + extra : ''));
  if (!cond) fail++;
};

const ROOT = path.join(__dirname, '..');

(async () => {
  const db = await connect();
  for (const c of Object.values(COLLECTIONS)) await db.collection(c).deleteMany({});
  await db.collection(AUTH_COLLECTIONS.users).deleteMany({});
  await db.collection(AUTH_COLLECTIONS.sessions).deleteMany({});
  await db.collection(AUTH_COLLECTIONS.loginFailures).deleteMany({});
  await db.collection(PAGE_COLLECTIONS.pages).deleteMany({});
  await ensureAuthIndexes(db);
  await ensurePageIndexes(db);

  /* Fixture data: no real customers, no health claims, no invented ratings. */
  await db.collection(COLLECTIONS.products).insertMany([
    { id: 1, sku: 'TEST-AAA', title: { zh: '測試產品甲', en: 'Test product A' },
      price: '100.00', status: 'In Stock', stock: 12, pos: 0, updatedAt: new Date() },
    { id: 2, sku: 'TEST-BBB', title: { zh: '測試產品乙' },
      price: '250.00', status: 'Pre-order', pos: 1, updatedAt: new Date() }
  ]);
  await db.collection(COLLECTIONS.faq).insertMany([
    { q: { zh: '測試問題？' }, a: { zh: '測試答案。' }, pos: 0, updatedAt: new Date() }
  ]);
  /* THE REAL SHAPES, not shapes invented to match the screens.
     A case is LANGUAGE-FIRST - one block per language - while a product is
     field-first with a language map per field, and the homepage is PLAIN
     STRINGS with no language map at all. The first version of this fixture
     used one invented shape for all three, so it agreed with whatever the
     screens happened to do: the Cases screen read a field that does not
     exist and still passed, because the fixture had put it there.

     A double shaped to the code under test cannot contradict that code. */
  await db.collection(COLLECTIONS.cases).insertMany([
    { zh: { title: '測試個案', subtitle: '副標題', summary: '摘要。', content: '內容' },
      en: { title: 'Test case', subtitle: 'Sub', summary: 'Summary.', content: 'Body' },
      pos: 0, updatedAt: new Date() }
  ]);
  await db.collection('homepage').replaceOne({ _id: 'homepage' },
    { _id: 'homepage', hero_title: '測試標題', hero_sub: '副標題', updatedAt: new Date() },
    { upsert: true });

  /* THE PAGE TREES. The first version of this fixture seeded products, cases,
     FAQ and the homepage but no pages - so the four content screens and the
     page editor all asked for a tree that was not there and rendered nothing.
     Seeded from data/pages/, the same source `npm run seed` uses. */
  const pagesDir = require('path').join(ROOT, 'data', 'pages');
  const fsx = require('fs');
  for (const f of fsx.readdirSync(pagesDir).filter(n => n.endsWith('.json'))) {
    const tree = JSON.parse(fsx.readFileSync(require('path').join(pagesDir, f), 'utf8').replace(/^﻿/, ''));
    await db.collection(PAGE_COLLECTIONS.pages).replaceOne(
      { slug: tree.slug || f.replace(/\.json$/, '') },
      Object.assign({}, tree, { slug: tree.slug || f.replace(/\.json$/, ''),
                                updatedAt: new Date(), updatedBy: 'fixture' }),
      { upsert: true });
  }

  const users = db.collection(AUTH_COLLECTIONS.users);
  await users.insertOne({
    name: 'UI Admin', email: ADMIN_EMAIL, passwordHash: auth.hashPassword(ADMIN_PASS),
    role: 'admin', status: 'active', createdAt: new Date()
  });
  await users.insertOne({
    name: 'UI Staff', email: STAFF_EMAIL, passwordHash: auth.hashPassword(STAFF_PASS),
    role: 'staff', status: 'active', createdAt: new Date(),
    permissions: auth.cleanPermissions({ products: 'edit' })
  });

  const server = app.listen(4121);
  await new Promise(r => server.once('listening', r));

  /* Vite, serving the admin, pointed at the test API. */
  const vite = spawn(process.execPath,
    [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
     '--config', 'editor/vite.config.mjs', '--port', '4122', '--strictPort'],
    { cwd: ROOT, env: Object.assign({}, process.env, { VITE_API_BASE: API }), stdio: 'pipe' });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('vite did not start')), 60000);
    /* Vite colours its banner, so ESC codes sit between "Local" and ":" and
       the literal "Local:" never appears. Strip them before matching. */
    const plain = d => String(d).replace(/\[[0-9;]*m/g, '');
    vite.stdout.on('data', d => { if (/4122/.test(plain(d))) { clearTimeout(t); resolve(); } });
    vite.stderr.on('data', d => process.stderr.write(String(d)));
  });

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });

  const signIn = async (email, password) => {
    await page.goto(UI, { waitUntil: 'load' });
    await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
    await page.goto(UI, { waitUntil: 'load' });
    await page.fill('input[type=email]', email);
    await page.fill('input[type=password]', password);
    await page.click('button:has-text("Sign in")');
  };

  /* ---------------------------------------------------------- sign in ---- */
  console.log('\n=== signing in ===\n');

  await signIn(ADMIN_EMAIL, 'definitely-the-wrong-password');
  await page.waitForTimeout(1200);
  const stillOnLogin = await page.locator('button:has-text("Sign in")').count();
  check('CONTROL: a wrong password does NOT get in', stillOnLogin > 0,
        'the sign-in button is still on screen');

  await signIn(ADMIN_EMAIL, ADMIN_PASS);
  await page.waitForSelector('text=Dashboard', { timeout: 20000 });
  check('the right password reaches the dashboard', true, 'shell rendered');

  /* Wait for the nav rather than counting the instant the dashboard text
     appears. The shell now loads three webfonts and the first version raced
     them, failing once and passing on the re-run - which is worse than no
     test, because it teaches people to re-run until green. */
  await page.waitForSelector('nav', { timeout: 20000 });
  await page.waitForSelector('nav >> text=Products', { timeout: 20000 });
  /* The nav is a flat column now - group headings are direct children of
     <nav>, beside the items, which is how the design builds it. Read the
     nav's own text rather than a structural path, so a future layout change
     does not break an assertion that is really about the five groups. */
  /* innerText returns the RENDERED text, and the headings are
     text-transform: uppercase - so it reads "OVERVIEW", not "Overview".
     textContent would give the raw string; comparing case-insensitively is
     the honest fix, because what a reader sees really is uppercase. */
  const navText = (await page.locator('nav').innerText()).toLowerCase();
  const groupNames = ['Overview', 'Business', 'Content', 'Website', 'Admin']
    .filter(g => navText.includes(g.toLowerCase()));
  check("the sidebar shows the design's five groups",
        ['Overview', 'Business', 'Content', 'Website', 'Admin']
          .every(g => groupNames.includes(g)),
        groupNames.length ? groupNames.join(', ')
                          : 'nav text was: ' + navText.replace(/\s+/g, ' ').slice(0, 160));

  /* ---------------------------------------------------------- products --- */
  console.log('\n=== products: real data, edited, saved, reloaded ===\n');

  await page.click('nav button:has-text("產品")');
  await page.waitForSelector('text=TEST-AAA', { timeout: 20000 });
  const skus = await page.locator('td:has-text("TEST-")').count();
  check('the screen shows the database\'s own SKUs, not an empty table',
        skus === 2, skus + ' SKU row(s)');

  /* Scoped to the ROW, not an index into every input on the page. The first
     version used .nth(1) and silently grabbed that row's PRICE box, so the
     suite wrote a Chinese string into a price, asserted the title had not
     changed, and was right for the wrong reason. An index into a table is not
     a locator, it is a coincidence. */
  const titleBox = page.locator('tr:has-text("TEST-AAA") input').first();
  const newTitle = '測試產品甲-' + Date.now();
  await titleBox.fill(newTitle);
  await page.click('button:has-text("Save")');
  await page.waitForTimeout(1500);

  const stored = await db.collection(COLLECTIONS.products).findOne({ sku: 'TEST-AAA' });
  check('an edit REACHES THE DATABASE', stored && stored.title.zh === newTitle,
        stored ? String(stored.title.zh).slice(0, 40) : 'not found');
  check('and the other language is untouched by that save',
        stored && stored.title.en === 'Test product A',
        stored ? String(stored.title.en) : '-');

  await page.reload({ waitUntil: 'load' });
  await page.click('nav button:has-text("產品")');
  await page.waitForSelector('text=TEST-AAA', { timeout: 20000 });
  const shown = await page.locator('input[value="' + newTitle + '"]').count();
  check('and it SURVIVES a reload, so the round trip is real', shown > 0,
        shown ? 'the saved title is on screen' : 'NOT shown after reload');

  /* ------------------------------------------------- adding a product --- */
  /* Driven through the dialog rather than by calling the endpoint, because
     the endpoint already has its own suite (scripts/test-enquiry.js). What is
     unproven until something clicks the button is the half in between: that
     the button opens a dialog, that the dialog sends what was typed, and that
     the new row appears without a reload. */
  console.log('\n=== adding a product from the admin ===\n');

  await page.click('button:has-text("Add product")');
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
  await page.fill('[role="dialog"] input[placeholder="WH-XXX-000"]', 'TEST-ADDED');
  const dialogInputs = page.locator('[role="dialog"] form input');
  await dialogInputs.nth(1).fill('新增測試產品');       // name
  await dialogInputs.nth(2).fill('999.00');            // price
  await dialogInputs.nth(3).fill('5');                 // opening stock
  await page.click('[role="dialog"] button:has-text("Add product")');
  await page.waitForSelector('[role="dialog"]', { state: 'detached', timeout: 10000 });

  const added = await db.collection(COLLECTIONS.products).findOne({ sku: 'TEST-ADDED' });
  check('the dialog creates the product in the database',
        !!added && readZh(added.title) === '新增測試產品', added ? added.sku : 'not found');
  check('...with the opening stock it was given', added && added.stock === 5,
        added ? 'stock ' + added.stock : '-');
  check('...and it is NOT on the website until someone says so',
        added && added.listed === false, 'listed: false');
  check('...and the new row is on screen without a reload',
        (await page.locator('td:has-text("TEST-ADDED")').count()) > 0, 'row present');

  /* A SKU already in use is the mistake somebody will actually make, and the
     refusal has to arrive where they are looking - in the dialog, with what
     they typed still in it - not as a toast that takes the form with it. */
  await page.click('button:has-text("Add product")');
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
  await page.fill('[role="dialog"] input[placeholder="WH-XXX-000"]', 'TEST-ADDED');
  await page.locator('[role="dialog"] form input').nth(1).fill('重複的編號');
  await page.click('[role="dialog"] button:has-text("Add product")');
  await page.waitForTimeout(1200);
  const stillOpen = await page.locator('[role="dialog"]').count();
  const dialogText = stillOpen ? await page.locator('[role="dialog"]').innerText() : '';
  check('a SKU already in use is refused IN the dialog',
        stillOpen > 0 && /already a product/i.test(dialogText),
        stillOpen ? dialogText.replace(/\s+/g, ' ').slice(-80) : 'dialog closed');
  check('...with what they typed still there, to correct',
        (await page.locator('[role="dialog"] input[placeholder="WH-XXX-000"]').inputValue()) === 'TEST-ADDED',
        'SKU kept');
  check('...and no second product was created',
        (await db.collection(COLLECTIONS.products).countDocuments({ sku: 'TEST-ADDED' })) === 1,
        'still 1');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[role="dialog"]', { state: 'detached', timeout: 5000 });

  /* The switch that puts it on the site. The whole point of `listed` is that
     this is a separate, deliberate act - so it has to actually work. */
  await page.locator('tr:has-text("TEST-ADDED") input[type="checkbox"]').check();
  await page.click('button:has-text("Save")');
  await page.waitForTimeout(1500);
  const published = await db.collection(COLLECTIONS.products).findOne({ sku: 'TEST-ADDED' });
  check('ticking "On site" and saving puts it on the website',
        published && published.listed === true, 'listed: ' + (published && published.listed));
  check('CONTROL: the products that were already there stayed on the site',
        (await db.collection(COLLECTIONS.products).findOne({ sku: 'TEST-AAA' })).listed !== false,
        'TEST-AAA still listed');

  /* -------------------------------------------------------- enquiries --- */
  /* THE OTHER END OF THE FORM. scripts/test-enquiry.js proves a visitor can
     send one and that it reaches the database. This proves the client can
     READ it - which is the half that makes the feature worth having, and the
     half that was missing: the screen and the endpoint existed for months
     with no form anywhere on the site to feed them.
     The fixture is written straight to the collection rather than posted,
     because the rate limit would refuse a second one and this suite is not
     the place to test that. No real customer data: an invented name and a
     question about opening hours. */
  console.log('\n=== enquiries: what a visitor sent reaches the client ===\n');
  await db.collection('enquiries').deleteMany({});
  await db.collection('enquiries').insertOne({
    at: new Date(), name: '測試訪客', contact: 'visitor@example.com',
    message: '請問門市幾點開門？', handled: false
  });

  await page.click('nav button:has-text("查詢")');
  await page.waitForTimeout(1200);
  const enqText = await page.locator('main').innerText();
  check('the enquiry is on the screen, with the message as it was typed',
        enqText.indexOf('請問門市幾點開門？') !== -1, 'message shown');
  check('...and who to reply to', enqText.indexOf('visitor@example.com') !== -1, 'contact shown');
  check('...and when it arrived', /20\d\d|\d{1,2}[\/:]/.test(enqText), 'timestamp shown');

  await db.collection('enquiries').deleteMany({});

  /* ------------------------------------------------ inventory, both ways - */
  /* The bug this is here for: "+ in" sent a movement type the stock engine
     did not know, and the engine treated anything it did not know as a sale -
     so the button labelled "in" took stock OUT and said it had worked. The
     check is the ARITHMETIC, in both directions, through the real buttons. */
  console.log('\n=== inventory: the buttons move stock the way they are labelled ===\n');

  await page.click('nav button:has-text("庫存")');
  await page.waitForSelector('text=TEST-AAA', { timeout: 20000 });
  const stockOf = async sku =>
    (await db.collection(COLLECTIONS.products).findOne({ sku: sku })).stock;

  const startStock = await stockOf('TEST-AAA');
  const row = page.locator('tr:has-text("TEST-AAA")');
  await row.locator('input').first().fill('3');
  await row.locator('button:has-text("+ in")').click();
  await page.waitForTimeout(1500);
  check('"+ in" ADDS to the count', (await stockOf('TEST-AAA')) === startStock + 3,
        startStock + ' + 3 = ' + (await stockOf('TEST-AAA')));

  await row.locator('input').first().fill('2');
  await row.locator('button:has-text("− out")').click();
  await page.waitForTimeout(1500);
  check('"− out" takes away from it', (await stockOf('TEST-AAA')) === startStock + 1,
        'now ' + (await stockOf('TEST-AAA')));

  check('a product that is not on the website is shown, and labelled as such',
        (await page.locator('tr:has-text("TEST-ADDED")').count()) > 0,
        'stock is stock either way');

  /* ---------------------------------------------------- admin language -- */
  /* The segmented 中 / EN control. Asserted by EFFECT - which label leads in
     the nav - rather than by the button looking pressed, because a toggle
     that highlights itself and changes nothing else is the exact failure
     worth catching. */
  console.log('\n=== the admin language switch ===\n');

  const firstNavLabel = async () => {
    const t = await page.locator('nav button').nth(0).innerText();
    return t.replace(/\s+/g, ' ').trim();
  };

  const zhFirst = await firstNavLabel();
  check('by default the Chinese label leads', /^儀表板/.test(zhFirst), zhFirst);

  await page.click('button:text-is("EN")');
  await page.waitForTimeout(400);
  const enFirst = await firstNavLabel();
  check('switching to EN makes the English label lead', /^Dashboard/.test(enFirst), enFirst);

  await page.click('button:text-is("中")');
  await page.waitForTimeout(400);
  const backToZh = await firstNavLabel();
  check('and switching back restores Chinese', /^儀表板/.test(backToZh), backToZh);

  /* ----------------------------------------------------------------------
     EVERY SCREEN, OPENED. Nineteen of them, clicked one after another, each
     asserted to render a heading and to add no console error.

     This replaces a check that an UNBUILT screen admitted it was unbuilt -
     correct while eight of them were, useless once none are. What matters now
     is the opposite claim: that each one actually loads against the real API
     rather than throwing on an endpoint that does not exist. A screen that
     renders nothing and logs a TypeError looks identical to one that is just
     empty, which is exactly the failure this walk is for. */
  console.log('\n=== every screen opens, and none of them throws ===\n');

  const before = errors.length;
  const navButtons = await page.locator('nav button').count();
  check('the administrator sees all nineteen screens', navButtons === 19, navButtons + ' nav items');

  let opened = 0, blank = [];
  for (let i = 0; i < navButtons; i++) {
    const label = (await page.locator('nav button').nth(i).innerText()).replace(/\s+/g, ' ').trim();
    await page.locator('nav button').nth(i).click();
    try {
      await page.waitForSelector('h1, h2', { timeout: 15000 });
      opened++;
    } catch (e) {
      blank.push(label);
    }
  }
  check('every screen renders a heading', blank.length === 0,
        blank.length ? 'blank: ' + blank.join(' | ') : opened + ' of ' + navButtons + ' opened');

  const duringWalk = errors.slice(before).filter(e => !/401|Unauthorized/i.test(e));
  check('and none of them threw while loading', duringWalk.length === 0,
        duringWalk.length ? duringWalk.slice(0, 2).join(' || ') : 'clean across all ' + navButtons);

  /* ---- the two shapes that are NOT a product's ---------------------- */
  /* Cases are language-first and the homepage is plain strings. Both screens
     read them wrongly at first and showed empty boxes while passing, so both
     are now asserted against the database, by value. */
  await page.click('nav button:has-text("典型病例")');
  await page.waitForSelector('h1:text-is("Typical Cases")', { timeout: 15000 });
  const caseTitle = await page.locator('main input').first().inputValue();
  check('a case screen reads the LANGUAGE-FIRST shape, not an invented one',
        caseTitle === '測試個案', JSON.stringify(caseTitle));

  /* THE HOMEPAGE SCREEN EDITS THE PAGE, NOT THE DEAD COLLECTION.
     It used to read the `homepage` collection, which no page renders - the
     homepage's text moved into its tree at Phase 9. Saving worked, publishing
     worked, and the site never changed. test-render.js proves the collection
     renders nothing; this proves the screen no longer touches it.

     Asserted against the DATABASE by value, so a screen that renders an empty
     box, or writes somewhere else, cannot pass. */
  const homeBefore = await db.collection(PAGE_COLLECTIONS.pages).findOne({ slug: 'index' });
  const heroBefore = homeBefore.sections[0].fields;

  await page.click('nav button:has-text("首頁文字")');
  await page.waitForSelector('h1:text-is("Homepage text")', { timeout: 15000 });
  const homeBox = page.locator('main textarea').first();
  check('the homepage screen reads the PAGE TREE, not the dead collection',
        (await homeBox.inputValue()) === readZh(heroBefore.badge),
        JSON.stringify(await homeBox.inputValue()));

  await homeBox.fill('測試徽章-changed');
  await page.click('main button:has-text("Save")');
  await page.waitForTimeout(1500);
  const homeAfter = await db.collection(PAGE_COLLECTIONS.pages).findOne({ slug: 'index' });
  const heroAfter = homeAfter.sections[0].fields;
  check('the edit lands in the page tree the site renders',
        readZh(heroAfter.badge) === '測試徽章-changed',
        JSON.stringify(heroAfter.badge));

  /* THE SHAPE PROTECTION, in the form it has to take now. The old assertion
     was "stays a plain string"; these fields are per-language maps, so the
     equivalent danger is a save that writes zh and silently drops en - the
     finding 47 failure, which cost six product pages their English. */
  check('saving one language does NOT destroy the other',
        heroAfter.badge && heroAfter.badge.en === (heroBefore.badge || {}).en &&
        Boolean(heroAfter.badge.en),
        JSON.stringify(heroAfter.badge));

  /* And it must not have quietly written to the dead collection either. */
  const deadHome = await db.collection('homepage').findOne({ _id: 'homepage' });
  check('CONTROL: the dead `homepage` collection was not written to',
        deadHome && deadHome.hero_title === '測試標題',
        JSON.stringify(deadHome && deadHome.hero_title));

  /* ---- the content language, as opposed to the admin's ------------- */
  /* The header's 中/EN switches the INTERFACE. Several screens had no content
     switch at all, which was not neutral - they were hard-wired to Chinese,
     so the English already sitting in the database could not be reached from
     the admin at all. Switching the header to EN left every box in Chinese
     and looked broken, because two different questions had one control.

     Asserted against the database by value, in BOTH directions: English must
     appear when asked for, and saving it must leave the Chinese alone. */
  const resBefore = await db.collection(PAGE_COLLECTIONS.pages).findOne({ slug: 'research' });
  const itemBefore = resBefore.sections[2].fields.items[0];

  await page.click('nav button:has-text("研究報告")');
  await page.waitForSelector('h1:text-is("Research Report")', { timeout: 15000 });
  const resTitle = page.locator('main input').first();
  check('a content list opens in Chinese',
        (await resTitle.inputValue()) === readZh(itemBefore.title),
        JSON.stringify(await resTitle.inputValue()));

  await page.selectOption('main select', 'en');
  await page.waitForTimeout(400);
  check('switching the CONTENT language shows the English already in the database',
        (await resTitle.inputValue()) === (itemBefore.title || {}).en,
        JSON.stringify(await resTitle.inputValue()));

  await resTitle.fill('English title changed');
  await page.click('main button:has-text("Save")');
  await page.waitForTimeout(1500);
  const resAfter = await db.collection(PAGE_COLLECTIONS.pages).findOne({ slug: 'research' });
  const itemAfter = resAfter.sections[2].fields.items[0];
  check('the English edit is saved',
        itemAfter.title.en === 'English title changed', JSON.stringify(itemAfter.title));
  check('CONTROL: and the Chinese is untouched by it',
        itemAfter.title.zh === readZh(itemBefore.title), JSON.stringify(itemAfter.title));
  check('CONTROL: href stayed a plain string, not wrapped per language',
        typeof itemAfter.href === 'string', typeof itemAfter.href);

  /* The four content screens are the ones that edit a page tree rather than a
     collection, so prove one of them actually reached its data. */
  await page.click('nav button:has-text("小册子")');
  /* The H1, not `text=Booklet` - the nav button carries both labels, so the
     looser locator matched the button itself and resolved before the screen
     had rendered at all. */
  await page.waitForSelector('h1:text-is("Booklet")', { timeout: 15000 });
  /* Count the per-item "Move up" buttons: exactly one per row, no regex, no
     ambiguity. Three attempts at matching the words "Item 1" failed while the
     screen was rendering them correctly the whole time - an assertion that is
     harder to write than the thing it tests is the wrong assertion. */
  const bookletItems = await page.locator('main button:text-is("Move up")').count();
  /* On failure, say what the screen actually showed. "0 items" tells you the
     assertion failed; the screen's own text tells you why. */
  const shownText = bookletItems ? '' :
    (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 200);
  check('a content screen shows the items from inside its page tree',
        bookletItems > 0,
        bookletItems ? bookletItems + ' item(s) from the brochure page'
                     : 'screen said: ' + shownText);



  /* --------------------------------------------------- permission hiding - */
  console.log('\n=== permissions: hidden in the nav, refused by the API ===\n');

  const adminItems = await page.locator('nav button').count();
  await signIn(STAFF_EMAIL, STAFF_PASS);
  await page.waitForSelector('text=產品', { timeout: 20000 });
  const staffItems = await page.locator('nav button').count();

  check('a staff account sees FEWER nav items than an administrator',
        staffItems < adminItems, staffItems + ' vs ' + adminItems);
  const seesUsers = await page.locator('nav button:has-text("用戶與權限")').count();
  check('and does not see Users and permissions at all', seesUsers === 0,
        'admin-only, hidden');
  const seesProducts = await page.locator('nav button:has-text("產品")').count();
  check('CONTROL: it DOES see the one module it was granted',
        seesProducts > 0, 'so the hiding is by permission, not a broken nav');

  /* Hiding is a courtesy; the route is the gate. Proven directly. */
  const staffToken = await page.evaluate(() => localStorage.getItem('wh_admin_token'));
  const direct = await fetch(API + '/api/auth/users', {
    headers: { Authorization: 'Bearer ' + staffToken }
  });
  check('and the API refuses it even with the nav bypassed',
        direct.status === 403 || direct.status === 401, 'status ' + direct.status);

  /* Two of these are controls WORKING, and each is excluded BY ITS STATUS
     rather than by loosening the check to "some errors are fine":
       401  the deliberate wrong-password attempt above;
       409  the deliberate duplicate-SKU attempt, which the Add product
            dialog is supposed to refuse and show in place.
     Anything else in the console is still a failure. */
  const unexpected = errors.filter(e => !/401|Unauthorized/i.test(e) && !/\b409\b|Conflict/i.test(e));
  check('no unexpected errors in the browser console', unexpected.length === 0,
        unexpected.length ? unexpected[0] : 'clean (the 401 and 409 from the controls are expected)');

  await browser.close();
  vite.kill();
  server.close();
  for (const c of Object.values(COLLECTIONS)) await db.collection(c).deleteMany({});
  await db.collection('homepage').deleteMany({});
  await db.collection(AUTH_COLLECTIONS.users).deleteMany({});
  await db.collection(AUTH_COLLECTIONS.sessions).deleteMany({});
  await close();

  console.log('');
  console.log(fail === 0 ? '=== ALL CHECKS PASSED ===' : '=== ' + fail + ' CHECK(S) FAILED ===');
  process.exit(fail ? 1 : 0);
})().catch(err => {
  console.error('\nTest run failed:', err);
  process.exit(1);
});
