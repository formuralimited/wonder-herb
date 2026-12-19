/* Integration test: real Express server, real MongoDB, no stubs.
 *
 * Runs against a throwaway database (wonderherb_test) so your working data is
 * never touched. Start it with: npm run test:api
 */
/* THE TEST DATABASE IS LOCAL, ALWAYS. Pinned here rather than left to the
   absence of a --env-file flag: once MONGO_URL points at Atlas (P11-T1), an
   exported MONGO_URL in a shell would aim ~1,800 destructive checks - every
   suite begins with deleteMany({}) - at the production cluster. Set
   MONGO_URL_TEST only to run against a different TEST server. */
process.env.MONGO_URL = process.env.MONGO_URL_TEST || 'mongodb://127.0.0.1:27017';
process.env.MONGO_DB = process.env.MONGO_DB_TEST || 'wonderherb_test';
process.env.PORT = process.env.PORT_TEST || '4111';

const app = require('../server/index');
const { connect, close, COLLECTIONS, AUTH_COLLECTIONS } = require('../server/db');

const BASE = 'http://localhost:' + process.env.PORT;
let fail = 0;
const check = (label, cond, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + label + (extra ? '   -> ' + extra : ''));
  if (!cond) fail++;
};

/* Writing now needs a signed-in account with the right privilege, so the suite
   signs in as an administrator first and every write carries that token. */
let TOKEN = null;
const headers = () => Object.assign({ 'Content-Type': 'application/json' },
  TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {});

const get = (p) => fetch(BASE + p).then(r => r.json());
const post = (p, body) => fetch(BASE + p, {
  method: 'POST',
  headers: headers(),
  body: JSON.stringify(body)
}).then(async r => ({ status: r.status, body: await r.json() }));

(async () => {
  const db = await connect();
  for (const c of Object.values(COLLECTIONS)) await db.collection(c).deleteMany({});
  await db.collection('homepage').deleteMany({});
  await db.collection(AUTH_COLLECTIONS.users).deleteMany({});
  await db.collection(AUTH_COLLECTIONS.sessions).deleteMany({});

  const server = app.listen(Number(process.env.PORT));
  await new Promise(r => server.once('listening', r));

  const boot = await post('/api/auth/signup',
    { name: 'Test Admin', email: 'api-test@example.com', password: 'suite-password-1', asAdmin: true });
  TOKEN = boot.body.token;

  console.log('\n=== Server + MongoDB ===\n');
  const health = await get('/api/health');
  check('the API answers /api/health', health.ok === true);
  check('it reports the database it is using', health.db === process.env.MONGO_DB, health.db);

  console.log('\n=== Modules round-trip through MongoDB ===\n');
  const products = [
    { id: 1, sku: 'WH-A', title: 'Alpha, with comma', price: '100.00', status: 'In Stock',
      desc: 'first', images: [{ url: 'https://e/1.png', alt: 'front' }] },
    { id: 2, sku: 'WH-B', title: 'Beta', price: '250.00', status: 'Pre-order', desc: 'second' }
  ];
  let r = await post('/api/cms?type=products', products);
  check('products save', r.body.success === true && r.body.count === 2);

  const back = await get('/api/cms?type=products');
  check('products read back in the same order',
    back.length === 2 && back[0].sku === 'WH-A' && back[1].sku === 'WH-B');
  check('nested fields survive the round trip',
    back[0].images && back[0].images[0].alt === 'front');
  check('internal mongo fields are not leaked to the browser',
    !('_id' in back[0]) && !('pos' in back[0]));

  await post('/api/cms?type=cases', [{ zh: { title: '麥女士（77歲）' }, en: { title: 'Ms. Mak' } }]);
  const cases = await get('/api/cms?type=cases');
  check('Chinese case text survives MongoDB', cases[0].zh.title === '麥女士（77歲）');

  await post('/api/cms?type=faq', [{ id: 1, cat: 'General', q: 'Q?', a: 'A.' }]);
  check('faq saves', (await get('/api/cms?type=faq')).length === 1);

  await post('/api/cms?type=homepage', { hero_title: 'Hello', contact_email: 'a@b.c' });
  const hp = await get('/api/cms?type=homepage');
  check('homepage is stored as a single document', hp.hero_title === 'Hello');
  check('homepage has no mongo id either', !('_id' in hp));

  const bad = await post('/api/cms?type=nonsense', []);
  check('an unknown module is rejected, not silently stored', bad.status === 404);
  const notArray = await post('/api/cms?type=products', { nope: true });
  check('a non-array list payload is rejected', notArray.status === 400);

  console.log('\n=== Stock movements are atomic ===\n');
  await post('/api/cms?type=products', products);

  r = await post('/api/stock/WH-A/adjust', { type: 'receive', qty: 100, note: 'Invoice 1' });
  check('receiving raises stock', r.body.after === 100, String(r.body.after));
  check('and marks it In Stock', r.body.status === 'In Stock');

  r = await post('/api/stock/WH-A/adjust', { type: 'sale', qty: 30 });
  check('selling lowers stock', r.body.after === 70);

  r = await post('/api/stock/WH-A/adjust', { type: 'sale', qty: 9999 });
  check('stock cannot go negative', r.body.after === 0);
  check('running out marks it Out of Stock', r.body.status === 'Out of Stock');

  r = await post('/api/stock/WH-A/adjust', { type: 'correction', qty: 12 });
  check('a correction sets the exact figure', r.body.after === 12);

  r = await post('/api/stock/WH-B/adjust', { type: 'correction', qty: 0 });
  check('a Pre-order product keeps that status at zero stock',
    r.body.status === 'Pre-order', r.body.status);

  r = await post('/api/stock/WH-NOPE/adjust', { type: 'receive', qty: 1 });
  check('an unknown SKU is a clean 404', r.status === 404);

  // 20 concurrent sales must land exactly, which a read-modify-write would not
  await post('/api/stock/WH-A/adjust', { type: 'correction', qty: 100 });
  await Promise.all(Array.from({ length: 20 }, () =>
    post('/api/stock/WH-A/adjust', { type: 'sale', qty: 1 })));
  const after = (await get('/api/cms?type=products')).find(p => p.sku === 'WH-A');
  check('20 simultaneous sales all land (100 -> 80)', after.stock === 80, String(after.stock));

  const moves = await get('/api/cms?type=movements');
  check('every movement is recorded', moves.length === 26, moves.length + ' movements');
  check('movements carry note, delta and resulting count',
    moves.some(m => m.note === 'Invoice 1' && m.delta === 100 && m.after === 100));

  console.log('\n=== Everything is stored, in the right types ===\n');
  const rawProduct = await db.collection(COLLECTIONS.products).findOne({ sku: 'WH-A' });
  check('numbers are stored as numbers, not strings',
    typeof rawProduct.stock === 'number' && typeof rawProduct.id === 'number',
    typeof rawProduct.stock + '/' + typeof rawProduct.id);
  check('price keeps the "0.00" string the site renders',
    typeof rawProduct.price === 'string', rawProduct.price);
  check('every document is timestamped', rawProduct.updatedAt instanceof Date);
  check('ordering is stored explicitly', typeof rawProduct.pos === 'number');
  check('indexes exist for the fields we query',
    (await db.collection(COLLECTIONS.products).indexes()).some(i => i.key && i.key.sku === 1));

  const cols = (await db.listCollections().toArray()).map(c => c.name).sort();
  check('all six data sets have a collection',
    ['activity', 'cases', 'faq', 'homepage', 'movements', 'products'].every(c => cols.includes(c)),
    cols.join(', '));

  await post('/api/activity', { module: 'products', text: 'Edited product: Alpha' });
  await post('/api/activity', { module: 'inventory', text: 'Received 10' });
  const acts = await get('/api/cms?type=activity');
  check('the activity trail is stored in MongoDB', acts.length === 2, acts.length + ' entries');
  check('newest activity first', acts[0].text === 'Received 10', acts[0].text);
  const emptyAct = await post('/api/activity', { module: 'products', text: '' });
  check('an empty activity entry is rejected', emptyAct.status === 400);

  console.log('\n=== A failed save must not destroy the collection ===\n');
  const kept = await get('/api/cms?type=products');
  // Two documents sharing an _id: a duplicate-key error part-way through the
  // insert, which is exactly the case that used to leave the collection empty.
  const failed = await fetch(BASE + '/api/cms?type=products', {
    method: 'POST', headers: headers(),
    body: JSON.stringify([{ _id: 'dup', sku: 'WH-X' }, { _id: 'dup', sku: 'WH-Y' }])
  });
  check('the failing write is reported as an error, not a success', failed.status === 500,
    String(failed.status));
  const survived = await get('/api/cms?type=products');
  check('the existing products are untouched',
    survived.length === kept.length && survived[0].sku === kept[0].sku,
    survived.length + ' vs ' + kept.length + ' before');
  check('no half-written temp collection is left behind',
    !(await db.listCollections().toArray()).map(c => c.name).some(n => /_writing$/.test(n)));

  console.log('\n=== The Excel inventory report ===\n');
  const xres = await fetch(BASE + '/api/reports/inventory.xlsx', { headers: headers() });
  check('the report downloads', xres.status === 200, String(xres.status));
  check('as a real .xlsx file',
    /spreadsheetml\.sheet/.test(xres.headers.get('content-type') || ''), xres.headers.get('content-type'));
  check('named with the date',
    /Inventory report \d{4}-\d{2}-\d{2}\.xlsx/.test(xres.headers.get('content-disposition') || ''),
    xres.headers.get('content-disposition'));
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await xres.arrayBuffer()));
  const ws = wb.getWorksheet('Inventory');
  check('it has an Inventory sheet', !!ws);
  const headRow = ws.getRow(2).values.slice(1);
  check('with the client\'s header row on row 2',
    JSON.stringify(headRow) === JSON.stringify(['', 'SKU', 'Product Name', 'Retail Price (HK$)', 'Inventory (bottle)']),
    JSON.stringify(headRow));
  check('the header is bold on a grey fill',
    ws.getRow(2).getCell(2).font.bold === true && ws.getRow(2).getCell(2).fill.fgColor.argb === 'FFD9D9D9');
  const first = ws.getRow(3).values.slice(1);
  check('rows are numbered from 1', first[0] === 1);
  check('and carry sku, name, price and bottles',
    first[1] === 'WH-A' && first[2] === 'Alpha, with comma' && first[3] === 100 && first[4] === 80,
    JSON.stringify(first));
  check('price and stock are numbers, not text',
    typeof first[3] === 'number' && typeof first[4] === 'number');
  check('every cell is bordered', ws.getRow(3).getCell(3).border.top.style === 'thin');
  check('a sold-out product shows 0, not blank', ws.getRow(4).getCell(5).value === 0,
    String(ws.getRow(4).getCell(5).value));
  // untracked stock is a blank cell: 0 would read as sold out
  const untracked = await require('../server/reports').inventoryWorkbook(
    [{ sku: 'WH-U', title: 'Untracked', price: '50.00' }]);
  const ucell = untracked.getWorksheet('Inventory').getRow(3).getCell(5).value;
  check('a product whose stock is not tracked has an empty cell, not 0',
    ucell === null || ucell === undefined, String(ucell));
  const nobody = await fetch(BASE + '/api/reports/inventory.xlsx');
  check('the report needs a sign-in', nobody.status === 401, String(nobody.status));

  console.log('\n=== The CSV the site reads ===\n');
  // read raw bytes: fetch().text() strips a leading BOM, so check the wire form
  const csvBytes = new Uint8Array(await fetch(BASE + '/api/inventory.csv').then(r => r.arrayBuffer()));
  const csv = Buffer.from(csvBytes).toString('utf8');
  console.log(csv.split('\r\n').slice(0, 3).map(l => '    ' + l).join('\n') + '\n');
  check('served as CSV with a BOM for Excel',
    csvBytes[0] === 0xEF && csvBytes[1] === 0xBB && csvBytes[2] === 0xBF);
  check('same header as data/inventory.csv',
    csv.split('\r\n')[0].replace(/^﻿/, '').replace(/"/g, '') ===
    'SKU,Product,Price (HKD),On hand,Reorder at,Status,Stock value (HKD),Last updated');
  check('live stock appears in it', /"WH-A".*"80"/.test(csv.split('\r\n')[1]));
  check('a comma in a product name is quoted, not split',
    csv.split('\r\n')[1].includes('"Alpha, with comma"'));


  /* ------------------------------------------------------------------------
     P12-T5 item 1 - two writers on one page tree.

     The scenario is the one from the plan, not an abstraction of it:
     A opens a page, B edits and saves it, A then saves from the tree it
     loaded. Before this guard existed A's save won silently and B's work was
     gone, with no error and no trace, and the next publish shipped the
     reversal.

     The last check here is the NEGATIVE CONTROL and it is the point of the
     block: it performs the OLD write - an unconditional replaceOne with
     upsert, exactly what the route used to do - and asserts that it DOES
     destroy B's content. Without it, every assertion above could pass against
     a route that simply refused all writes, or against a scenario too weak to
     lose data in the first place. */
  console.log('\n=== page trees: two writers, and the stale one must lose ===\n');

  const putPage = (slug, tree, ifMatch) => fetch(BASE + '/api/pages/' + encodeURIComponent(slug), {
    method: 'PUT',
    headers: Object.assign(headers(), ifMatch ? { 'If-Match': '"' + ifMatch + '"' } : {}),
    body: JSON.stringify(tree)
  }).then(async r => ({ status: r.status, etag: r.headers.get('etag'), body: await r.json() }));

  const getPage = slug => fetch(BASE + '/api/pages/' + encodeURIComponent(slug), { headers: headers() })
    .then(async r => ({ status: r.status, etag: r.headers.get('etag'), body: await r.json() }));

  const treeWith = text => ({
    slug: 'concurrency-probe', path: '/concurrency-probe.html',
    title: { zh: '並發測試' },
    sections: [{ type: 'text-block', fields: { body: { zh: text } } }]
  });

  let rc = await putPage('concurrency-probe', treeWith('version one'));
  check('a page that does not exist is created without a precondition',
        rc.status === 200 && rc.body.created === true, 'status ' + rc.status);

  const loadedByA = await getPage('concurrency-probe');
  check('GET hands the tree out with its version, as an ETag and in the body',
        loadedByA.status === 200 && !!loadedByA.etag && !!loadedByA.body.updatedAt,
        'etag ' + loadedByA.etag);

  const versionA = new Date(loadedByA.body.updatedAt).toISOString();

  /* B loads the same version and saves first. */
  rc = await putPage('concurrency-probe', treeWith('B wrote this'), versionA);
  check('B saves against the version it loaded, and is accepted', rc.status === 200,
        'status ' + rc.status);

  /* A now saves from the tree it loaded BEFORE B's write. */
  const stale = await putPage('concurrency-probe', treeWith('A would have clobbered B'), versionA);
  check('A saving from a stale read is REFUSED with 409',
        stale.status === 409 && stale.body.conflict === 'stale',
        'status ' + stale.status + ' ' + (stale.body.conflict || ''));
  check('and the refusal names who changed it, so the editor can say so',
        !!stale.body.changedBy && !!stale.body.currentUpdatedAt,
        String(stale.body.changedBy));

  let now = await getPage('concurrency-probe');
  check("B's content survived A's stale save",
        now.body.sections[0].fields.body.zh === 'B wrote this',
        now.body.sections[0].fields.body.zh);

  /* A client that sends no precondition has not read the current version, so
     it cannot know what it is about to destroy. */
  const naked = await putPage('concurrency-probe', treeWith('no precondition'));
  check('a save on an EXISTING page with no If-Match is refused with 428',
        naked.status === 428 && naked.body.conflict === 'precondition-required',
        'status ' + naked.status);

  now = await getPage('concurrency-probe');
  check('and that refusal changed nothing either',
        now.body.sections[0].fields.body.zh === 'B wrote this',
        now.body.sections[0].fields.body.zh);

  /* A reload gives A the current version, and the save then goes through. */
  const afterReload = new Date(now.body.updatedAt).toISOString();
  rc = await putPage('concurrency-probe', treeWith('A, after reloading'), afterReload);
  check('after reloading, A saves successfully', rc.status === 200, 'status ' + rc.status);
  now = await getPage('concurrency-probe');
  check('and the reloaded save is what is stored',
        now.body.sections[0].fields.body.zh === 'A, after reloading',
        now.body.sections[0].fields.body.zh);

  /* ---- THE NEGATIVE CONTROL ---------------------------------------------
     The vulnerable write, performed directly against the collection: the
     filter has no version in it and upsert is on. If this does NOT destroy
     the other writer's content then the scenario above proves nothing. */
  const pagesCol = db.collection('pages');
  const beforeClobber = await pagesCol.findOne({ slug: 'concurrency-probe' });
  await pagesCol.replaceOne(
    { slug: 'concurrency-probe' },
    Object.assign(treeWith('the OLD write, with no precondition'),
                  { slug: 'concurrency-probe', updatedAt: new Date(), updatedBy: 'stale-writer' }),
    { upsert: true });
  const afterClobber = await pagesCol.findOne({ slug: 'concurrency-probe' });
  check('CONTROL: the old unconditional write DOES destroy the other edit',
        beforeClobber.sections[0].fields.body.zh === 'A, after reloading' &&
        afterClobber.sections[0].fields.body.zh === 'the OLD write, with no precondition',
        'so the 409 above is preventing real data loss, not refusing a write that was never dangerous');

  await pagesCol.deleteMany({ slug: 'concurrency-probe' });


  /* ----------------------------------------------------- the save gate -- */
  /* On-demand rendering removed the build that test:seo and test:data used to
     run in, so those checks moved to the WRITE. The assertion that matters is
     not that the route answers 422 - it is that NOTHING WAS WRITTEN, because a
     gate that refuses and saves anyway is worse than none. */
  console.log('\n=== a page that fails its checks cannot be saved ===\n');

  const good = { slug: 'gate-probe', path: 'gate-probe.html',
                 title: { zh: '測試' },
                 seo: { title: { zh: '標題' }, description: { zh: '描述' } },
                 sections: [{ type: 'text-block', fields: { body: { zh: 'ok' } } }] };

  let gp = await putPage('gate-probe', good);
  check('a sound page saves', gp.status === 200, 'status ' + gp.status);
  const version = new Date((await getPage('gate-probe')).body.updatedAt).toISOString();

  const rated = JSON.parse(JSON.stringify(good));
  rated.sections[0].fields.ratingValue = '4.8';
  rated.sections[0].fields.reviewCount = 37;
  gp = await putPage('gate-probe', rated, version);
  check('a page carrying INVENTED RATINGS is refused',
        gp.status === 422 && gp.body.conflict === 'rejected-by-check',
        'status ' + gp.status);
  check('and the refusal says the live site is unaffected',
        /live site has not changed/i.test(gp.body.reassure || ''), gp.body.reassure || '');

  let probe = await getPage('gate-probe');
  check('NOTHING WAS WRITTEN - the stored page still has no rating',
        !JSON.stringify(probe.body).includes('ratingValue'),
        'the refusal did not half-save');

  const leaky = JSON.parse(JSON.stringify(good));
  leaky.sections[0].fields.body = { zh: 'contact someone.private@example.com' };
  gp = await putPage('gate-probe', leaky, version);
  check('a page carrying a personal email address is refused',
        gp.status === 422, 'status ' + gp.status);
  probe = await getPage('gate-probe');
  check('and that was not written either',
        !JSON.stringify(probe.body).includes('someone.private@'), 'clean');

  /* CONTROL: the gate must not simply refuse everything. */
  const edited = JSON.parse(JSON.stringify(good));
  edited.sections[0].fields.body = { zh: 'an ordinary edit' };
  gp = await putPage('gate-probe', edited, version);
  check('CONTROL: an ordinary edit still saves',
        gp.status === 200, 'status ' + gp.status);

  await db.collection('pages').deleteMany({ slug: 'gate-probe' });

  /* ------------------------------------------------------------------------
     P12-T5 - Publish is gated on the PERMISSION, not on being signed in.

     The negative control here is a real staff account that may edit products:
     signed in, legitimate, trusted with content - and still refused. Without
     it, "the admin can publish" would pass against a route that let anyone
     with a session push the site live, which is the thing the permission
     exists to prevent. */
  console.log('\n=== publish: who may, who may not ===\n');

  const asStaff = (path, method, body, tok) => fetch(BASE + path, {
    method: method || 'GET',
    headers: Object.assign({ 'Content-Type': 'application/json' },
                           tok ? { Authorization: 'Bearer ' + tok } : {}),
    body: body === undefined ? undefined : JSON.stringify(body)
  }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  /* A staff member who may edit products and nothing else. */
  const made = await post('/api/auth/users', {
    name: 'Content Editor', email: 'editor-publish-test@example.com',
    password: 'suite-password-2', role: 'staff',
    permissions: { products: 'edit', cases: 'edit' }
  });
  const staffLogin = await post('/api/auth/login',
    { email: 'editor-publish-test@example.com', password: 'suite-password-2' });
  const staffToken = staffLogin.body.token;
  check('a staff account with content permissions can sign in',
        !!staffToken && made.status === 201, 'status ' + made.status + ' (201 Created)');

  let r2 = await asStaff('/api/publish', 'POST', {}, staffToken);
  check('that staff account is REFUSED the publish route',
        r2.status === 403, 'status ' + r2.status);

  r2 = await asStaff('/api/publish/state', 'GET', undefined, staffToken);
  check('and cannot even read the publish state without `publish` view',
        r2.status === 403, 'status ' + r2.status);

  r2 = await asStaff('/api/cms?type=products', 'GET', undefined, staffToken);
  check('CONTROL: the same account IS allowed what it has rights to',
        r2.status === 200,
        'so the 403s above are the publish permission, not a broken token');

  r2 = await asStaff('/api/publish', 'POST', {}, null);
  check('a stranger with no token is refused too', r2.status === 401 || r2.status === 403,
        'status ' + r2.status);

  /* The administrator may, because an admin holds every module by role. */
  r2 = await asStaff('/api/publish/state', 'GET', undefined, TOKEN);
  check('an administrator can read the publish state', r2.status === 200,
        'status ' + r2.status);
  check('the state says whether publishing is switched on at all',
        r2.body && typeof r2.body.configured === 'boolean',
        'configured=' + (r2.body || {}).configured);
  check('and counts what is waiting to go live',
        r2.body && typeof r2.body.unpublishedChanges === 'number',
        r2.body.unpublishedChanges + ' change(s) waiting');

  /* Unconfigured must FAIL CLOSED and say so, not pretend to publish. The
     suite runs with no GITHUB_TOKEN, so this is the real path. */
  r2 = await asStaff('/api/publish', 'POST', {}, TOKEN);
  check('with no GitHub credentials the publish REFUSES rather than lying',
        r2.status === 503 && /not switched on/i.test(r2.body.error || ''),
        'status ' + r2.status + ' "' + (r2.body.error || '') + '"');

  const logged = await db.collection('publishes').find({}).toArray();
  check('and the attempt is still recorded, so a silent failure is impossible',
        logged.length > 0 && logged[logged.length - 1].status === 'not-configured',
        logged.length + ' entr(ies), last status ' +
        (logged.length ? logged[logged.length - 1].status : 'none'));

  /* The activity trail, read. */
  r2 = await asStaff('/api/activity', 'GET', undefined, TOKEN);
  check('an administrator can read the activity trail', r2.status === 200,
        Array.isArray(r2.body) ? r2.body.length + ' entr(ies)' : 'not an array');
  r2 = await asStaff('/api/activity', 'GET', undefined, null);
  check('CONTROL: a stranger cannot', r2.status === 403, 'status ' + r2.status);

  await db.collection('publishes').deleteMany({});
  await db.collection(AUTH_COLLECTIONS.users)
    .deleteMany({ email: 'editor-publish-test@example.com' });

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
