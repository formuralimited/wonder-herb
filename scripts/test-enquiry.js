/* The three things added for the client: the enquiry form on the public site,
 * and Add New on Products and on Inventory.
 *
 * Real Express, real MongoDB, throwaway database. Every check is by EFFECT -
 * what reached the database, what came back in the HTML - and the ones that
 * matter carry a negative control, because this project's record is that a
 * screen can pass "it rendered" with every control dead (findings 12, 23).
 *
 * THE BUG THIS SUITE EXISTS AROUND. Inventory's "+ in" button sent the
 * movement type 'restock'. server/stock.js knew 'correction' and 'receive'
 * and treated EVERYTHING ELSE as a sale, so the button labelled "in" took
 * stock out, by the amount typed, and reported success. Nothing threw. The
 * suite asserts the arithmetic in both directions and asserts that an unknown
 * movement is now REFUSED rather than guessed at - a default that quietly
 * does something is worse than one that stops.
 */
process.env.MONGO_URL = process.env.MONGO_URL_TEST || 'mongodb://127.0.0.1:27017';
process.env.MONGO_DB = process.env.MONGO_DB_TEST || 'wonderherb_test';
process.env.PORT = process.env.PORT_TEST || '4131';
/* The page has to be SERVED to be driven, and pages are served on demand from
   MongoDB only when this is on - the same switch production runs with. Set
   before server/index.js is required, because the route is registered at load
   time, not per request. */
process.env.LIVE_PAGES = '1';

const app = require('../server/index');
const { connect, close, COLLECTIONS, AUTH_COLLECTIONS } = require('../server/db');
const { publishedList, productForSite } = require('../server/projections');
const renderer = require('../renderer/render');

const BASE = 'http://localhost:' + process.env.PORT;
let fail = 0;
const check = (label, cond, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + label + (extra ? '   -> ' + extra : ''));
  if (!cond) fail++;
};

let TOKEN = null;
const headers = () => Object.assign({ 'Content-Type': 'application/json' },
  TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {});
const post = (p, body, extra) => fetch(BASE + p, {
  method: 'POST',
  headers: Object.assign(headers(), extra || {}),
  body: JSON.stringify(body)
}).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));

/* A page tree holding one section, rendered the way the site renders it. */
function renderWith(sections) {
  const tree = {
    slug: 'enq-fixture', path: 'enq-fixture.html',
    title: { zh: '測試' }, description: { zh: '測試' },
    assets: { stylesheets: ['assets/page-contact.css', 'assets/chrome.css'] },
    sections: sections
  };
  return renderer.renderPage(tree, 'zh', { products: [], cases: [], faq: [], homepage: {} },
    { styles: [], chrome: renderer.loadChrome(tree.assets, 'zh') });
}

const FORM_SECTION = {
  type: 'enquiry-form',
  wrap: { section: 'contact-section', label: '查詢表格', container: true },
  fields: {
    title: { zh: '查詢表格' }, nameLabel: { zh: '稱呼' },
    contactLabel: { zh: '聯絡方式' }, messageLabel: { zh: '查詢內容' },
    submitLabel: { zh: '提交查詢' }, sendingLabel: { zh: '提交中…' },
    successText: { zh: '多謝您的查詢' }, privacyNote: { zh: '請勿填寫病歷' },
    fallbackText: { zh: '此表格需要 JavaScript' },
    fallbackPhone: { zh: '+852 2757 3112' }, fallbackEmail: { zh: 'info@wonder-herb.com' }
  }
};
/* The control: a page with no form on it. Every assertion below about the
   form's script, sheet and scripts-off rule must FAIL against this one, or it
   is not testing anything. */
const CONTROL_SECTION = {
  type: 'text-block', wrap: { section: 'contact-section', container: true },
  fields: { heading: { zh: '沒有表格' } }
};

(async () => {
  const db = await connect();
  const wipe = async () => {
    for (const c of Object.values(COLLECTIONS)) await db.collection(c).deleteMany({});
    await db.collection('enquiries').deleteMany({});
    await db.collection(AUTH_COLLECTIONS.users).deleteMany({});
    await db.collection(AUTH_COLLECTIONS.sessions).deleteMany({});
  };
  await wipe();

  /* THE STYLESHEET AND THE BEHAVIOUR FILE HAVE TO BE REACHABLE.
     server/index.js mounts express.static only when it is the process being
     run (`npm run dev`) - deliberately, so the hosted API is not also an
     unasked-for file server. Imported here it is not, so the page would load
     with no CSS and no script: the honeypot would sit in the middle of the
     form and nothing would send, and every check below would fail for a
     reason that has nothing to do with the code it is testing. Production
     serves these from public/assets; the suite serves them from the repo. */
  const express = require('express');
  const path = require('path');
  app.use(express.static(path.join(__dirname, '..'), { dotfiles: 'ignore' }));

  const server = app.listen(Number(process.env.PORT));
  await new Promise(r => server.once('listening', r));

  const boot = await post('/api/auth/signup',
    { name: 'Enquiry Suite', email: 'enquiry-test@example.com', password: 'suite-password-1', asAdmin: true });
  TOKEN = boot.body.token;

  /* ================================================== 1. the form's markup */
  console.log('\n=== The enquiry form is on the page, and works without being wired by hand ===\n');
  const html = renderWith([FORM_SECTION]);
  const control = renderWith([CONTROL_SECTION]);

  const has = (s, needle) => s.indexOf(needle) !== -1;

  check('the form is pre-rendered, not built in the browser',
        has(html, 'data-enquiry-form') && has(html, 'name="message"'),
        'form and fields in the HTML');
  check('CONTROL: a page without the section has no form',
        !has(control, 'data-enquiry-form'), 'absent');

  check('its behaviour file is loaded, derived from the section type',
        has(html, 'assets/behaviour/enquiry-form.js'), 'script tag present');
  check('CONTROL: a page without the section does not load it',
        !has(control, 'assets/behaviour/enquiry-form.js'), 'absent');

  check('its stylesheet is linked, derived the same way',
        has(html, 'assets/enquiry-form.css'), 'link present');
  check('CONTROL: a page without the section does not link it',
        !has(control, 'assets/enquiry-form.css'), 'absent');

  /* D1: chrome.css must stay the LAST stylesheet, or the page sheet outranks
     it. A new sheet injected in the wrong place is exactly how that breaks. */
  const links = (html.match(/<link rel="stylesheet" href="([^"]+)"/g) || [])
    .map(l => l.replace(/.*href="/, '').replace('"', ''));
  check('assets/chrome.css is still the last stylesheet (D1)',
        links[links.length - 1] === 'assets/chrome.css', links.slice(-3).join(' → '));

  check('with scripts off the form is hidden and the phone number shown',
        has(html, '.enquiry-form { display: none !important; }') &&
        has(html, '.enquiry-fallback { display: block !important; }'),
        'noscript rule emitted');
  check('...and the fallback carries a real way to reach the company',
        has(html, 'tel:+85227573112') && has(html, 'mailto:info@wonder-herb.com'),
        'phone and email in the markup');

  check('the honeypot is in the markup and hidden from people',
        has(html, 'name="website"') && has(html, 'enquiry-trap') && has(html, 'aria-hidden="true"'),
        'off-screen trap present');

  /* Non-negotiable 4: editor instrumentation never reaches a published page. */
  check('no editor-only attribute is published',
        !has(html, 'data-wh-'), 'clean');

  /* ============================================== 2. what a stranger may do */
  console.log('\n=== An enquiry from the public ===\n');
  const noToken = { Authorization: '' };

  const sent = await post('/api/enquiries',
    { name: '陳先生', contact: '+852 1234 5678', message: '請問門市地址？' }, noToken);
  check('a visitor with no account can send one', sent.status === 200 && sent.body.ok === true,
        'status ' + sent.status);
  const stored = await db.collection('enquiries').find({}).toArray();
  check('...and it reaches the database, with what they typed',
        stored.length === 1 && stored[0].message === '請問門市地址？', stored.length + ' row(s)');
  check('the admin can read it back',
        (await (await fetch(BASE + '/api/enquiries', { headers: headers() })).json()).length === 1);

  /* The screen that reads them rides on `sales`, the privilege that sees
     customers. Console access alone must not be enough. */
  const peek = await fetch(BASE + '/api/enquiries');
  check('CONTROL: a stranger cannot READ the enquiries', peek.status === 401 || peek.status === 403,
        'status ' + peek.status);

  check('the IP is never stored, only a fingerprint of it',
        !Object.values(stored[0]).some(v => typeof v === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(v)),
        'no address in the record');

  const noMessage = await post('/api/enquiries', { contact: 'a@example.com' }, noToken);
  check('an enquiry with no message is refused', noMessage.status === 400, 'status ' + noMessage.status);
  const noContact = await post('/api/enquiries', { message: 'hello' }, noToken);
  check('an enquiry with no way to reply is refused', noContact.status === 400,
        'status ' + noContact.status);

  /* The rate limit is keyed on the address, and in this suite every request
     comes from the same one - so the SECOND enquiry is the check. */
  const second = await post('/api/enquiries',
    { contact: 'b@example.com', message: 'another one straight away' }, noToken);
  check('a second enquiry straight away is refused, politely',
        second.status === 400 && /time to reply/.test(second.body.error || ''),
        second.body.error || 'status ' + second.status);
  check('...and it did NOT reach the database',
        (await db.collection('enquiries').countDocuments({})) === 1, 'still 1 row');

  await db.collection('enquiries').deleteMany({});
  const bot = await post('/api/enquiries',
    { contact: 'bot@example.com', message: 'buy cheap things', website: 'http://spam.example' }, noToken);
  check('a bot that fills the honeypot is told nothing is wrong',
        bot.status === 200 && bot.body.ok === true, 'status ' + bot.status);
  check('...and nothing of its is stored',
        (await db.collection('enquiries').countDocuments({})) === 0, '0 rows');

  await db.collection('enquiries').deleteMany({});
  const huge = await post('/api/enquiries',
    { name: 'x'.repeat(500), contact: 'c@example.com', message: 'y'.repeat(9000) }, noToken);
  const big = await db.collection('enquiries').findOne({});
  check('an oversized enquiry is cut to the stored limits, not refused',
        huge.status === 200 && big.name.length === 120 && big.message.length === 2000,
        'name ' + big.name.length + ', message ' + big.message.length);

  /* ================================================ 3. Add New for products */
  console.log('\n=== Adding a product ===\n');
  await db.collection(COLLECTIONS.products).deleteMany({});
  await db.collection(COLLECTIONS.products).insertMany([
    { id: 1, sku: 'TEST-OLD', title: { zh: '舊產品' }, price: '100.00', stock: 4, pos: 0 }
  ]);

  const made = await post('/api/products',
    { sku: 'TEST-NEW', title: { zh: '新產品' }, price: '250.00', openingStock: '7' });
  check('a product can be created from the admin', made.status === 200 && made.body.success,
        'status ' + made.status);
  const fresh = await db.collection(COLLECTIONS.products).findOne({ sku: 'TEST-NEW' });
  check('...and it is really in the database, by SKU',
        !!fresh && fresh.title.zh === '新產品', fresh ? fresh.sku : 'missing');
  check('...with an id that does not collide with one in use',
        fresh.id === 2, 'id ' + fresh.id);
  check('its opening stock is recorded as a stock MOVEMENT, not a bare number',
        fresh.stock === 7 &&
        (await db.collection(COLLECTIONS.movements).countDocuments({ sku: 'TEST-NEW' })) === 1,
        'stock ' + fresh.stock);
  check('the existing product was NOT touched',
        (await db.collection(COLLECTIONS.products).findOne({ sku: 'TEST-OLD' })).stock === 4,
        'TEST-OLD still has 4');

  check('a new product is NOT on the website yet', fresh.listed === false, 'listed: false');
  const sneaky = await post('/api/products',
    { sku: 'TEST-SNEAKY', title: { zh: '偷偷上線' }, listed: true });
  check('CONTROL: it cannot ask to be published in the same breath',
        sneaky.status === 200 &&
        (await db.collection(COLLECTIONS.products).findOne({ sku: 'TEST-SNEAKY' })).listed === false,
        'forced to false');

  const dup = await post('/api/products', { sku: 'test-new', title: { zh: '重複' } });
  check('a duplicate SKU is refused, whatever its case', dup.status === 409,
        'status ' + dup.status + ': ' + (dup.body.error || ''));
  const blank = await post('/api/products', { sku: '', title: { zh: '無編號' } });
  check('a product with no SKU is refused', blank.status === 400, 'status ' + blank.status);
  const spacey = await post('/api/products', { sku: 'WH 001', title: { zh: '有空格' } });
  check('a SKU with a space in it is refused', spacey.status === 400, 'status ' + spacey.status);
  const unnamed = await post('/api/products', { sku: 'TEST-NONAME', title: { en: 'English only' } });
  check('a product with no Chinese name is refused', unnamed.status === 400, 'status ' + unnamed.status);

  TOKEN = null;
  const stranger = await post('/api/products', { sku: 'TEST-STRANGER', title: { zh: '陌生人' } });
  check('CONTROL: a stranger cannot create a product',
        stranger.status === 401 || stranger.status === 403, 'status ' + stranger.status);
  TOKEN = boot.body.token;

  /* ================================ 4. an unlisted product stays off the site */
  console.log('\n=== What the public sees ===\n');
  const rows = await db.collection(COLLECTIONS.products).find({}).toArray();
  const published = publishedList('products', rows);
  check('an unlisted product is not published',
        !published.some(p => p.sku === 'TEST-NEW'), published.map(p => p.sku).join(', ') || 'none');
  check('...while the ones that were there before still are',
        published.some(p => p.sku === 'TEST-OLD'), 'TEST-OLD published');
  check('CONTROL: tick the box and it publishes',
        publishedList('products', rows.map(r =>
          r.sku === 'TEST-NEW' ? Object.assign({}, r, { listed: true }) : r))
          .some(p => p.sku === 'TEST-NEW'), 'listed: true publishes it');
  check('a product that pre-dates the field is published (no `listed` at all)',
        publishedList('products', [{ sku: 'TEST-LEGACY', title: { zh: '舊' } }]).length === 1,
        'absent means listed');
  check('`listed` and the stock fields never reach a published page',
        !('listed' in productForSite({ sku: 'X', listed: true, stock: 3, reorder: 1 })) &&
        !('stock' in productForSite({ sku: 'X', listed: true, stock: 3, reorder: 1 })),
        'stripped');

  /* ======================================= 5. the stock movement, both ways */
  console.log('\n=== Stock goes the way the button says ===\n');
  const adj = (sku, type, qty) => post('/api/stock/' + sku + '/adjust', { type, qty });

  const before = (await db.collection(COLLECTIONS.products).findOne({ sku: 'TEST-OLD' })).stock;
  const inward = await adj('TEST-OLD', 'receive', 5);
  check('"+ in" ADDS to the count', inward.body.after === before + 5,
        before + ' + 5 = ' + inward.body.after);
  const outward = await adj('TEST-OLD', 'sale', 2);
  check('"- out" takes away from it', outward.body.after === before + 5 - 2,
        (before + 5) + ' - 2 = ' + outward.body.after);
  const recount = await adj('TEST-OLD', 'correction', 3);
  check('a recount SETS it', recount.body.after === 3, 'now ' + recount.body.after);

  /* THE BUG ITSELF. 'restock' was the word the admin sent and nothing
     understood; the engine's `else` took the stock out. It is a known word
     now, meaning what the button says. */
  const restock = await adj('TEST-OLD', 'restock', 4);
  check('"restock" means stock came IN, not out', restock.body.after === 7,
        '3 + 4 = ' + restock.body.after);
  const nonsense = await adj('TEST-OLD', 'wibble', 99);
  check('CONTROL: a movement nobody defined is REFUSED, not guessed at',
        nonsense.status === 400, 'status ' + nonsense.status + ': ' + (nonsense.body.error || ''));
  check('...and it did not change the count',
        (await db.collection(COLLECTIONS.products).findOne({ sku: 'TEST-OLD' })).stock === 7,
        'still 7');

  check('a stock change reports what it did to the website cache',
        typeof inward.body.cache === 'string', inward.body.cache);
  const hiddenMove = await adj('TEST-NEW', 'receive', 1);
  check('...and says plainly when nothing public changed',
        hiddenMove.body.cache === 'not on the website', hiddenMove.body.cache);

  /* ============================= 6. the form, driven in a real browser =====
   *
   * Everything above this point proves the markup is right and the endpoint
   * behaves. Neither proves a VISITOR can send an enquiry - that needs the
   * script to run, the click to be handled, and the answer to come back and
   * be shown. "The HTML contains a form" is the 產品介紹 mistake: it passed
   * SEO, fidelity and the visual diff with every control dead (finding 23).
   *
   * Served by the same Express instance this suite already started, so the
   * page is rendered on demand from the test database exactly as production
   * renders it. */
  console.log('\n=== a visitor can actually send one ===\n');
  const { chromium } = require('playwright');
  const { PAGE_COLLECTIONS, ensurePageIndexes } = require('../server/db');
  await ensurePageIndexes(db);
  await db.collection(PAGE_COLLECTIONS.pages).deleteMany({});
  await db.collection(PAGE_COLLECTIONS.pages).insertOne({
    slug: 'enq-fixture', path: 'enq-fixture.html',
    title: { zh: '測試' }, description: { zh: '測試' },
    assets: { stylesheets: ['assets/page-contact.css', 'assets/chrome.css'] },
    sections: [Object.assign({}, FORM_SECTION, {
      fields: Object.assign({}, FORM_SECTION.fields,
        { requiredText: { zh: '請填寫聯絡方式和查詢內容。' } })
    })]
  });
  await db.collection('enquiries').deleteMany({});

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const posts = [];
  page.on('request', r => { if (r.url().indexOf('/api/enquiries') !== -1) posts.push(r.postData()); });
  let alerted = false;
  page.on('dialog', d => { alerted = true; d.dismiss(); });
  await page.goto(BASE + '/enq-fixture.html', { waitUntil: 'networkidle' });

  check('the form is on the page a visitor gets',
        await page.locator('[data-enquiry-form]').isVisible(), 'visible');
  check('the scripts-off fallback is NOT shown to them',
        !(await page.locator('.enquiry-fallback').isVisible()), 'hidden');

  /* Geometry, not isVisible(): an off-screen element is still "visible" to
     Playwright, so asking the wrong question here passes while the trap sits
     in the middle of the page for everyone to fill in by mistake. */
  const trap = await page.locator('.enquiry-trap input').boundingBox();
  check('the honeypot is off the screen, where no person can reach it',
        !!trap && trap.x + trap.width < 0, trap ? 'x ' + trap.x : 'no box');

  /* A field of spaces satisfies `required`, so the browser lets it through
     and the behaviour has to refuse it. An EMPTY field never reaches the
     handler - that one the browser stops itself, which is checked below. */
  await page.fill('[name="contact"]', '   ');
  await page.fill('[name="message"]', '   ');
  await page.locator('.enquiry-submit').click();
  await page.waitForTimeout(400);
  const refusal = (await page.locator('.enquiry-status').innerText()).trim();
  check('a form of spaces is refused INLINE, in the words the tree holds',
        refusal === '請填寫聯絡方式和查詢內容。', JSON.stringify(refusal));
  check('...never with alert()', !alerted, 'no dialog');
  check('...and the fields at fault are marked',
        (await page.locator('[data-invalid]').count()) === 2, 'both marked');
  check('...and nothing was sent', posts.length === 0, posts.length + ' request(s)');

  await page.fill('[name="contact"]', '');
  await page.fill('[name="message"]', '');
  await page.locator('.enquiry-submit').click();
  await page.waitForTimeout(300);
  check('an EMPTY form is stopped by the browser before any of that',
        await page.locator('[name="contact"]').evaluate(e => e.validity.valueMissing),
        'required holds');

  await page.fill('[name="name"]', '測試訪客');
  await page.fill('[name="contact"]', 'visitor@example.com');
  await page.fill('[name="message"]', '請問門市幾點開門？');
  await page.locator('.enquiry-submit').click();
  await page.waitForFunction(
    () => document.querySelector('.enquiry-status').getAttribute('data-state') !== 'busy',
    null, { timeout: 8000 });

  check('a real enquiry is sent once', posts.length === 1, posts.length + ' request(s)');
  check('...and the visitor is told it arrived',
        (await page.locator('.enquiry-status').getAttribute('data-state')) === 'ok' &&
        (await page.locator('.enquiry-status').innerText()).indexOf('多謝') !== -1,
        JSON.stringify((await page.locator('.enquiry-status').innerText()).trim()));
  check('...and the form is cleared, ready for the next one',
        (await page.inputValue('[name="message"]')) === '', 'empty');

  /* THE WHOLE POINT: it is in the database, and it is what they typed. */
  const arrived = await db.collection('enquiries').findOne({});
  check('...and it is IN THE DATABASE, word for word',
        !!arrived && arrived.message === '請問門市幾點開門？' && arrived.name === '測試訪客',
        arrived ? JSON.stringify(arrived.message) : 'nothing arrived');

  /* NEGATIVE CONTROL: with the behaviour file gone, every check above fails.
     The server answers 404 for it, so the page loads and the form is still
     drawn - which is exactly the state that must not pass. */
  await page.route('**/assets/behaviour/enquiry-form.js', r => r.fulfill({ status: 404, body: '' }));
  await db.collection('enquiries').deleteMany({});
  const dead = [];
  page.on('request', r => { if (r.url().indexOf('/api/enquiries') !== -1) dead.push(r); });
  await page.goto(BASE + '/enq-fixture.html', { waitUntil: 'networkidle' });
  await page.fill('[name="contact"]', 'visitor@example.com');
  await page.fill('[name="message"]', 'this must not arrive');
  await page.locator('.enquiry-submit').click();
  await page.waitForTimeout(900);
  check('CONTROL: without its behaviour file nothing is sent and nothing is stored',
        dead.length === 0 && (await db.collection('enquiries').countDocuments({})) === 0,
        dead.length + ' request(s), ' + (await db.collection('enquiries').countDocuments({})) + ' row(s)');

  await browser.close();
  await db.collection(PAGE_COLLECTIONS.pages).deleteMany({});

  server.close();
  await wipe();
  await close();

  console.log('');
  console.log(fail === 0 ? '=== ALL CHECKS PASSED ===' : '=== ' + fail + ' CHECK(S) FAILED ===');
  process.exit(fail ? 1 : 0);
})().catch(err => {
  console.error('\nTest run failed:', err);
  process.exit(1);
});
