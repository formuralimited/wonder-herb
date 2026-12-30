/* Wonder Herb local CMS API
 *
 * The public site is static and stays that way. This server exists so the
 * admin and the site can share one database while you work: MongoDB is the
 * editing surface, and `npm run export` writes it back into data/ for
 * committing. If this server is not running, both the admin and the site
 * fall back to the committed files exactly as before.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const { ObjectId } = require('mongodb');
const cors = require('cors');
const { connect, COLLECTIONS, AUTH_COLLECTIONS, normalise, ensureIndexes,
        ensureAuthIndexes, ensureSalesIndexes, PAGE_COLLECTIONS,
        ensurePageIndexes, URL, DB_NAME } = require('./db');
const auth = require('./auth');
const reports = require('./reports');
const sales = require('./sales');
const stock = require('./stock');
const chat = require('./chat');
const publish = require('./publish');
const adminData = require('./admin');
const liveSite = require('./live');
const gate = require('./gate');
const purge = require('./purge');

const PORT = process.env.PORT || 4000;

/* The connection string WITHOUT its credentials, for anything that prints or
   returns it. Defined once because it was defined twice and only one of them
   did it: /api/health stripped the password, the startup banner did not, and
   the banner is the one that ends up in a log store.

   Harmless while MongoDB was 127.0.0.1 with no password. At P11-T1 the URL
   became an Atlas string with the database password in it, and `npm run dev`
   printed it to stdout - which on Vercel is the function log, where a
   credential then sits in plaintext for anyone with log access. */
const SAFE_URL = String(URL).replace(/\/\/[^/@]*@/, '//');
const app = express();

app.use(cors());
app.use(express.json({ limit: '20mb' }));

/* A module is either a list (cases/products/faq/movements) or the single
   homepage settings document. */
const LIST_MODULES = Object.keys(COLLECTIONS);
const isList = m => LIST_MODULES.indexOf(m) !== -1;

/* Housekeeping fields stay in the database and out of the browser's copy. */
function stripId(doc) {
  if (!doc) return doc;
  const { _id, pos, updatedAt, ...rest } = doc;
  return rest;
}

async function readList(db, name) {
  const rows = await db.collection(COLLECTIONS[name]).find({}).sort({ pos: 1 }).toArray();
  return rows.map(stripId);
}

/* Replace a whole list, preserving the order the editor sees.
 *
 * Written into a temporary collection and renamed over the real one, so a
 * failure part-way through leaves the existing data untouched. A plain
 * deleteMany + insertMany would empty the collection if the insert threw.
 */
async function writeList(db, name, items) {
  const target = COLLECTIONS[name];
  const list = Array.isArray(items) ? items : [];
  const stamp = new Date();

  if (!list.length) {
    await db.collection(target).deleteMany({});
    return 0;
  }

  const tmp = target + '_writing';
  await db.collection(tmp).drop().catch(() => {});
  try {
    await db.collection(tmp).insertMany(list.map((item, i) =>
      Object.assign(normalise(name, item), { pos: i, updatedAt: stamp })));
    await db.collection(tmp).rename(target, { dropTarget: true });
  } catch (err) {
    await db.collection(tmp).drop().catch(() => {});
    throw err;
  }
  await ensureIndexes(db);
  return list.length;
}

async function readHomepage(db) {
  const doc = await db.collection('homepage').findOne({ _id: 'homepage' });
  return doc ? stripId(doc) : {};
}

async function writeHomepage(db, values) {
  await db.collection('homepage').replaceOne(
    { _id: 'homepage' },
    Object.assign({ _id: 'homepage' }, values || {}, { updatedAt: new Date() }),
    { upsert: true }
  );
  return 1;
}

/* ===========================================================================
   NEVER SILENTLY DROP LANGUAGES YOU WERE NOT SHOWN.
   docs/FINDINGS.md finding 20. HIGH.

   Product titles and descriptions became per-language objects at P9-T1
   ({ zh: '…', en: '…', … }), recovered from seven translations the live site
   already shipped. But admin/index.html edits a title in an <input>, and an
   input holds a STRING. So an ordinary product edit - fixing a typo, changing
   a price - would POST `title: "…"` over the language map and delete six
   languages of the client's paid-for copy. No error, no warning; the admin
   would look like it had worked.

   This is the guard, and it lives HERE rather than in the form on purpose: the
   API is the only way into the database, so the invariant holds for every
   caller - the admin today, the Puck editor, a script, whatever is written
   next. Fixing the form protects the form, and only until someone writes
   another one.

   The rule: a plain string arriving where a language map is stored is treated
   as an edit to the PRIMARY language, not as a replacement of the whole map.
   The merge is reported back to the caller, so it is visible rather than
   magic.

   The real fix for the UX - an admin form that knows about languages - is
   registered as its own task (BUILD_TASKS P12-T3). Until it lands, staff can
   edit zh safely and simply cannot reach the other six.
   =========================================================================== */
const LANG_CODES = ['zh', 'en', 'de', 'es', 'fr', 'ja', 'ru'];
const PRIMARY_LANG = 'zh';

function isLangMap(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  return keys.length > 0 && keys.every(k => LANG_CODES.indexOf(k) !== -1);
}

/* Identity for matching an incoming item to the one already stored. SKU first
   because product ids are not stable across sources (see P9-T1). */
const identityOf = item => (item && (item.sku || (item.id !== undefined ? 'id:' + item.id : null))) || null;

function protectLangMaps(existing, incoming) {
  const byKey = new Map();
  existing.forEach(doc => { const k = identityOf(doc); if (k) byKey.set(k, doc); });

  const merges = [];
  const items = incoming.map(item => {
    const before = byKey.get(identityOf(item));
    if (!before || !item || typeof item !== 'object') return item;

    const out = Object.assign({}, item);
    Object.keys(out).forEach(field => {
      if (isLangMap(before[field]) && typeof out[field] === 'string') {
        const kept = Object.keys(before[field]).filter(l => l !== PRIMARY_LANG);
        out[field] = Object.assign({}, before[field], { [PRIMARY_LANG]: out[field] });
        merges.push({ item: identityOf(item), field: field, keptLanguages: kept });
      }
    });
    return out;
  });

  return { items, merges };
}

/* `err.status` is honoured, so a route can refuse bad input from deep inside
   a helper without that helper having to know about Express. Without it every
   refusal arrived as a 500 - "something broke here", when the truth was
   "that is not a thing you can ask for", and the admin showed the wrong one
   to the person who could have fixed it. */
/* WHO SENT THIS REQUEST, when the request did not come to us directly.
 *
 * `req.ip` is the address of whatever opened the TCP connection. Hosted on
 * Vercel that is always Vercel: every visitor in the world arrives from the
 * same handful of edge addresses. Two things rode on that and both were
 * wrong:
 *
 *   the login throttle (P11-T3) locks by address as well as by account, so
 *   one person failing five logins would have locked EVERY person out of the
 *   admin - and anyone could do it deliberately, from anywhere, without
 *   knowing a single email address;
 *
 *   the enquiry form's rate limit would have refused every visitor after the
 *   first one of the day.
 *
 * `x-vercel-forwarded-for` is set by the platform from the real connection
 * and is NOT the client-supplied `x-forwarded-for`, which anybody can put
 * anything in - which is also why `app.set('trust proxy', true)` is the wrong
 * fix here: it would believe the spoofable one and hand an attacker a
 * different "address" per request, defeating both limits silently.
 *
 * Returns '' when there is nothing trustworthy, and both callers treat '' as
 * "no address" rather than as a key, so an unknown origin is never grouped
 * together with other unknown origins. */
function clientIp(req) {
  const vercel = String(req.headers['x-vercel-forwarded-for'] || '').split(',')[0].trim();
  if (vercel) return vercel;
  /* Not hosted: the connection really is the visitor's. */
  const direct = String(req.ip || req.connection && req.connection.remoteAddress || '').trim();
  return direct;
}

const asyncRoute = fn => (req, res) => fn(req, res).catch(err => {
  const status = Number(err && err.status) || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message });
});

/* ---------------------------------------------------------------- health */

/* ------------------------------------------------- the site, on demand
   A page is rendered WHEN A VISITOR ASKS FOR IT, from MongoDB, instead of
   being built ahead of time into a file. That is what makes an edit appear
   immediately: there is nothing to rebuild, only a cache to clear.

   Proven byte-identical to the static build - the same renderPage(), the same
   content through the same projections - so this changes when a page is made,
   not what it contains.

   Unauthenticated BY DESIGN: it is the public website. It reads only what
   server/projections.js marks publishable, so no stock figure, no editor's
   email address and no audit trail can reach it, whoever asks. */
/* THE REAL URLs, not a /live/ prefix.
 *
 * The first version served these at /live/:slug and the page arrived with no
 * styling at all. The HTML was right - byte-identical to the static build -
 * but every page links its CSS RELATIVELY ("assets/page-index.css"), so from
 * /live/index the browser resolved that to /live/assets/... and got a 404.
 *
 * Serving at the page's own path is both the fix and what production needs:
 * / and /index.html and /產品介紹.html, exactly where the static files sit, so
 * every relative link in the markup resolves the way it always has. Registered
 * BEFORE express.static, so the live render wins over the committed file. */
async function liveHandler(req, res, next) {
  let pathname;
  try { pathname = decodeURIComponent(req.path); } catch (e) { return next(); }

  const db = await connect();
  const found = await liveSite.treeForPath(db, pathname);
  if (!found) return next();                /* not a page - let static serve it */
  const tree = found.tree;

  let renderer;
  try { renderer = require('../renderer/render'); }
  catch (err) { return next(); }            /* no bundle: fall back to the file */

  /* The path decides the language, because the path is what the page's own
     hreflang advertises (see treeForPath). ?lang= still overrides, for a
     preview of a language that has no URL of its own yet - but it is the
     exception now, not the mechanism. */
  const lang = String(req.query.lang || found.lang);
  const data = await liveSite.liveData(db);
  const assets = tree.assets || {};
  const html = renderer.renderPage(tree, lang, data, {
    styles: renderer.loadStyles(assets.stylesFrom),
    chrome: renderer.loadChrome(assets, lang)
  });

  res.set('Cache-Control', liveSite.CACHE_HEADER);
  /* What a save will purge. Without these the page is cached for a year and
     an edit changes nothing until it expires - see server/purge.js.
     THE HEADER NAME IS `Vercel-Cache-Tag`, NOT `Cache-Tag`. We shipped
     `Cache-Tag` first; it is the Fastly/Cloudflare spelling, Vercel ignores it,
     and so every tag went unregistered and every purge answered 200 having
     done nothing. Verified by effect: with `Cache-Tag` alone, invalidating
     `page-index` left `Age` climbing (174s -> 179s) on a HIT. Both are sent -
     the generic name costs nothing and is what another CDN would read. */
  const tags = purge.tagsFor(tree.slug).join(', ');
  res.set('Vercel-Cache-Tag', tags);
  res.set('Cache-Tag', tags);
  res.set('X-Rendered', 'on-demand');        /* so you can tell which served it */
  res.type('text/html; charset=utf-8').send(html);
}

/* Only when switched on. Off, the committed files are served exactly as before,
   so this cannot change what the site does until someone asks for it. */
if (process.env.LIVE_PAGES === '1') {
  /* NOT asyncRoute: it is `fn => (req, res) => ...` and drops `next`, so every
     asset request died with "next is not a function" and answered 500 instead
     of falling through to the file. Middleware needs all three arguments. */
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    liveHandler(req, res, next).catch(err => {
      /* THE STATIC FILE IS THE FALLBACK, and this is the line that keeps the
         old guarantee alive. If MongoDB is unreachable, or the renderer
         throws, the visitor still gets the committed page - stale by one
         publish, but a working site. On-demand rendering buys instant
         updates; it does not have to cost the resilience that made the
         static build worth having. */
      console.error('live render failed, serving the committed file:', err.message);
      next();
    });
  });
}

/* Which pages exist, for a cache purge and for the sitemap. */
app.get('/api/live/pages', asyncRoute(async (req, res) => {
  const db = await connect();
  res.json({ enabled: process.env.LIVE_PAGES === '1',
             pages: await liveSite.livePaths(db) });
}));

app.get('/api/health', asyncRoute(async (req, res) => {
  const db = await connect();
  const counts = {};
  for (const name of LIST_MODULES) {
    counts[name] = await db.collection(COLLECTIONS[name]).countDocuments();
  }
  counts.homepage = await db.collection('homepage').countDocuments();

  /* IS PUBLISHING ACTUALLY WIRED UP? Reported here because the answer was "no"
     in production for the whole first day of on-demand rendering and nothing
     said so: a save returns `cache: 'no CDN configured'`, which nobody reads
     until they are already wondering why the site has not changed (finding
     52). A health check that says the database is up while edits silently
     never reach visitors is answering the easy question.

     `live` is what the visitor gets; `cachePurge` is whether an edit can reach
     them. Both are booleans derived from configuration - no secret is
     disclosed by saying that a credential is present. */
  res.json({
    ok: true,
    db: DB_NAME,
    url: SAFE_URL,
    counts,
    live: process.env.LIVE_PAGES === '1',
    cachePurge: purge.configured() ? 'configured' : 'NOT CONFIGURED: edits will not reach the site'
  });
}));

/* ------------------------------------------------------------------ chat
   The public chat widget's answer service (server/chat.js), filling the
   boundary P13-T5 left in assets/behaviour/chat.js.

   THE ONLY UNAUTHENTICATED POST ROUTE ON THIS SERVER, and the only one a
   stranger can reach. It is metered (per-IP windows plus a daily ceiling in
   server/chat.js) because an OpenAI key sits behind it; it touches no
   collection and stores nothing. Mounted here rather than inside the auth
   block so that it is obvious it is outside it. */
app.post('/api/chat', asyncRoute(async (req, res) => chat.handle(req, res)));

/* ---------------------------------------------------------------- modules
   Kept on the same /api/cms?type=… shape the admin already speaks, so the
   editor's existing save calls did not have to be rewritten. */
app.get('/api/cms', asyncRoute(async (req, res) => {
  const db = await connect();
  const type = req.query.type;
  if (!type) {
    const all = {};
    for (const name of LIST_MODULES) all[name] = await readList(db, name);
    all.homepage = await readHomepage(db);
    return res.json(all);
  }
  if (type === 'homepage') return res.json(await readHomepage(db));
  if (!isList(type)) return res.status(404).json({ error: 'Unknown type: ' + type });
  res.json(await readList(db, type));
}));

app.post('/api/cms', asyncRoute(async (req, res) => {
  const db = await connect();
  const type = req.query.type;
  const module = MODULE_OF[type];
  if (!module) return res.status(404).json({ error: 'Unknown type: ' + type });
  const actor = await requireCan(req, res, module, 'edit');
  if (!actor) return;
  if (type === 'homepage') {
    await writeHomepage(db, req.body);
    return res.json({ success: true, type, count: 1 });
  }
  if (!isList(type)) return res.status(404).json({ error: 'Unknown type: ' + type });
  if (!Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Expected an array for ' + type });
  }
  /* see protectLangMaps above - a plain string must not flatten a stored
     language map, and the caller is told when that was prevented */
  const stored = await readList(db, type);
  const { items, merges } = protectLangMaps(stored, req.body);
  const count = await writeList(db, type, items);
  const body = { success: true, type, count };
  /* A content list can appear on any page, so this clears the whole site. */
  const purgedSite = await purge.purge(purge.tagsForWrite('content'));
  body.cache = purgedSite.ok ? (purgedSite.skipped || 'cleared')
                             : 'NOT CLEARED: ' + purgedSite.error;
  if (merges.length) {
    body.mergedIntoPrimary = merges;
    body.notice = merges.length + ' field(s) arrived as plain text where a ' +
      'translated value is stored. Each was saved as the ' + PRIMARY_LANG +
      ' text and the other languages were kept.';
  }
  res.json(body);
}));

/* One line in the trail the dashboard shows. There were two copies of this
   insert before a third route needed it; it is a function now so a later
   caller cannot write an entry in a shape the reader does not understand.
   Never throws: failing to log must not fail the thing being logged. */
async function recordActivity(db, by, module, text) {
  await db.collection(COLLECTIONS.activity).insertOne({
    at: new Date().toISOString(),
    module: String(module || 'other'),
    text: String(text || '').slice(0, 500),
    by: by,
    pos: -Date.now(),
    updatedAt: new Date()
  }).catch(() => {});
}

/* ---------------------------------------------------------------- activity
   The dashboard's "Recent changes" trail. Append-only and capped, so it is a
   history rather than something the editor can silently rewrite. */
app.post('/api/activity', asyncRoute(async (req, res) => {
  const found = await auth.currentUser(req);
  if (!found || !auth.hasConsoleAccess(found.user)) {
    return res.status(403).json({ error: 'Only console users write to the activity trail' });
  }
  const db = await connect();
  const entry = {
    at: req.body.at || new Date().toISOString(),
    module: String(req.body.module || 'other'),
    text: String(req.body.text || '').slice(0, 500),
    by: found.user.email,
    pos: -Date.now(),
    updatedAt: new Date()
  };
  if (!entry.text) return res.status(400).json({ error: 'An activity entry needs text' });
  await db.collection(COLLECTIONS.activity).insertOne(entry);

  // keep the most recent 200
  const extra = await db.collection(COLLECTIONS.activity)
    .find({}).sort({ pos: 1 }).skip(200).project({ _id: 1 }).toArray();
  if (extra.length) {
    await db.collection(COLLECTIONS.activity).deleteMany({ _id: { $in: extra.map(d => d._id) } });
  }
  res.json({ success: true });
}));

/* The trail, read. POST existed from the start; GET did not, so the dashboard
   screen the design specifies had no way to show the thing the API had been
   carefully recording all along. Console users only - it names who changed
   what, which is not a visitor's business. */
app.get('/api/activity', asyncRoute(async (req, res) => {
  const found = await auth.currentUser(req);
  if (!found || !auth.hasConsoleAccess(found.user)) {
    return res.status(403).json({ error: 'Only console users read the activity trail' });
  }
  const db = await connect();
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const rows = await db.collection(COLLECTIONS.activity)
    .find({}, { projection: { _id: 0, pos: 0, updatedAt: 0 } })
    .sort({ pos: 1 }).limit(limit).toArray();
  res.json(rows);
}));

/* ---------------------------------------------------------------- publish
   See the header of server/publish.js for why this requests a publish rather
   than performing one. */

app.get('/api/publish/state', asyncRoute(async (req, res) => {
  /* `view` is enough to SEE the state - the top bar shows "3 unpublished
     changes" to anyone who may look, and the button is only enabled for
     someone who may press it. */
  const actor = await requireCan(req, res, 'publish', 'view');
  if (!actor) return;
  const db = await connect();
  res.json(await publish.state(db));
}));

app.post('/api/publish', asyncRoute(async (req, res) => {
  /* Gated on the `publish` PERMISSION, never on merely being signed in. A
     staff account that may edit products must not be able to push the site
     live (P12-T5). */
  const actor = await requireCan(req, res, 'publish', 'edit');
  if (!actor) return;
  const db = await connect();
  const out = await publish.request(db, actor);
  res.status(out.code).json(out.body);
}));

/* ------------------------------------------------- the remaining screens
   Media library, missing translations, publish history, enquiries and site
   settings. Read-only or additive - none of them touches a page tree or the
   published HTML, which is why they ship ahead of the P12-T4 migration. */

app.get('/api/media', asyncRoute(async (req, res) => {
  const actor = await requireCan(req, res, 'pages', 'view');
  if (!actor) return;
  res.json(adminData.media());
}));

app.get('/api/translations', asyncRoute(async (req, res) => {
  const actor = await requireCan(req, res, 'pages', 'view');
  if (!actor) return;
  const db = await connect();
  res.json(await adminData.translations(db, req.query.lang));
}));

app.get('/api/publish/history', asyncRoute(async (req, res) => {
  const actor = await requireCan(req, res, 'publish', 'view');
  if (!actor) return;
  const db = await connect();
  res.json(await adminData.history(db, req.query.limit));
}));

app.get('/api/enquiries', asyncRoute(async (req, res) => {
  /* Names and messages from the public, so console access is not enough -
     this rides on `sales`, the same privilege that sees customers. */
  const actor = await requireCan(req, res, 'sales', 'view');
  if (!actor) return;
  const db = await connect();
  res.json(await adminData.enquiries(db, req.query.limit));
}));

/* The endpoint the public contact form posts to. Unauthenticated by necessity
   - a visitor has no account - so it stores a name, a contact and a message
   and nothing else, and is never exported.
   The IP goes in only so the limits in addEnquiry have something to space
   requests by; it is hashed there and the address itself is never stored. */
app.post('/api/enquiries', asyncRoute(async (req, res) => {
  const db = await connect();
  const out = await adminData.addEnquiry(db, req.body || {}, { ip: clientIp(req) });
  res.status(out.ok ? 200 : 400).json(out);
}));

app.get('/api/settings', asyncRoute(async (req, res) => {
  const actor = await requireAdmin(req, res);
  if (!actor) return;
  res.json(adminData.settings());
}));

app.put('/api/settings', asyncRoute(async (req, res) => {
  const actor = await requireAdmin(req, res);
  if (!actor) return;
  const out = adminData.saveSettings(req.body || {});
  res.status(out.ok ? 200 : 400).json(out);
}));


/* ------------------------------------------------------------ new product
 *
 * ONE INSERT, NOT A WHOLE-LIST SAVE. The admin's existing save path is
 * POST /api/cms?type=products, which writes the entire catalogue over the top
 * of itself (writeList above renames a temporary collection into place). That
 * is right for editing six rows in a table and wrong for ADDING one: two
 * people who each open the admin, add a product and save would each send a
 * list that does not contain the other's, and the second save would delete the
 * first person's product without either of them seeing anything go wrong.
 * Same reasoning as /api/stock/:sku/adjust above, same shape.
 *
 * A NEW PRODUCT IS NOT ON THE WEBSITE YET (`listed: false`). It has a SKU and
 * a name and usually nothing else - no photograph, no description, often no
 * price - and the product grid renders whatever the catalogue holds. With
 * on-demand rendering, publishing is not a step someone takes later; it is
 * the next visitor. So the switch starts off and the admin shows it as a
 * checkbox on the row. server/projections.js is where that is enforced, for
 * both publishers at once.
 */
app.post('/api/products', asyncRoute(async (req, res) => {
  const actor = await requireCan(req, res, 'products', 'edit');
  if (!actor) return;
  const db = await connect();
  const body = req.body || {};

  /* A product IS its SKU on this site (findings 19, 23): the cart, the stock
     ledger and the detail pages all bind to it, and nothing binds to the
     database id. So it is the one field that cannot be blank, and it cannot
     collide - compared case-insensitively, because "wh-psp-500" and
     "WH-PSP-500" are the same box on a shelf and only one of them would ever
     match the cart. */
  const sku = String(body.sku || '').trim();
  if (!sku) return res.status(400).json({ error: 'A product needs a SKU. It is what the cart, the stock ledger and the detail pages use to find it.' });
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(sku)) {
    return res.status(400).json({ error: 'A SKU may use letters, numbers, dots, dashes and underscores only — no spaces.' });
  }
  const clash = await db.collection(COLLECTIONS.products)
    .findOne({ sku: { $regex: '^' + sku.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', $options: 'i' } });
  if (clash) return res.status(409).json({ error: 'There is already a product with the SKU ' + clash.sku + '.' });

  /* The name arrives as a per-language object, like every other text field on
     this site (non-negotiable 6). A plain string is accepted and stored as the
     primary language rather than refused, which is the same rescue
     protectLangMaps performs on the list save. */
  const title = (body.title && typeof body.title === 'object')
    ? body.title : { [PRIMARY_LANG]: String(body.title || '').trim() };
  if (!String(title[PRIMARY_LANG] || '').trim()) {
    return res.status(400).json({ error: 'A product needs a name in ' + PRIMARY_LANG + '.' });
  }

  /* Highest id and highest pos, so the new row sorts last and its id does not
     collide with one already in use. */
  const [lastId] = await db.collection(COLLECTIONS.products)
    .find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray();
  const [lastPos] = await db.collection(COLLECTIONS.products)
    .find({}, { projection: { pos: 1 } }).sort({ pos: -1 }).limit(1).toArray();

  const doc = normalise('products', {
    id: (lastId && parseInt(lastId.id, 10) || 0) + 1,
    sku: sku,
    title: title,
    price: body.price === undefined || body.price === '' ? undefined : String(body.price),
    status: String(body.status || 'Out of Stock'),
    cat: body.cat ? String(body.cat) : undefined,
    image: body.image ? String(body.image) : undefined,
    link: body.link ? String(body.link) : undefined,
    desc: body.desc && typeof body.desc === 'object' ? body.desc : undefined,
    stock: body.stock,
    reorder: body.reorder,
    /* Always false on creation, whatever the caller sent. Letting a client
       ask for `listed: true` here would let the Add dialog publish a product
       in the same request that creates it - which is the thing this field
       exists to prevent. Ticking the box is a separate, deliberate save. */
    listed: false
  });
  Object.keys(doc).forEach(k => doc[k] === undefined && delete doc[k]);
  doc.pos = (lastPos && typeof lastPos.pos === 'number' ? lastPos.pos : -1) + 1;
  doc.updatedAt = new Date();

  await db.collection(COLLECTIONS.products).insertOne(doc);
  await ensureIndexes(db);

  /* An opening quantity is a stock MOVEMENT, not a field written straight
     into the product: it goes through the same ledger as every other change,
     so the first entry in a product's stock history is how it got there. */
  let opening = null;
  const qty = Math.max(0, parseInt(body.openingStock, 10) || 0);
  if (qty > 0) {
    opening = await stock.applyMovement(db, {
      sku: sku, type: 'receive', qty: qty,
      note: 'Opening stock', by: actor.user.email
    });
  }

  await recordActivity(db, actor.user.email, 'products',
    'Added product ' + sku + (qty ? ' with ' + qty + ' in stock' : ''));

  /* NO CACHE PURGE. The product is not listed, so no public page changed -
     purging would be a lie told to the CDN and would cost a re-render of
     every page for nothing. The save that ticks "Show on the website" goes
     through /api/cms, which purges. */
  const saved = await db.collection(COLLECTIONS.products).findOne({ sku: sku });
  res.json({ success: true, product: stripId(saved), opening: opening });
}));

/* ---------------------------------------------------------------- stock
   One atomic update per movement, so two people adjusting the same product
   at once cannot overwrite each other the way a whole-list save would. */
app.post('/api/stock/:sku/adjust', asyncRoute(async (req, res) => {
  const actor = await requireCan(req, res, 'inventory', 'edit');
  if (!actor) return;
  const db = await connect();
  const sku = req.params.sku;
  const type = String(req.body.type || 'correction');
  const qty = Math.max(0, parseInt(req.body.qty, 10) || 0);
  const note = String(req.body.note || '').trim();

  const result = await stock.applyMovement(db, {
    sku: sku, type: type, qty: qty, note: note, by: actor.user.email
  });
  if (!result) return res.status(404).json({ error: 'No product with SKU ' + sku });

  /* A STOCK CHANGE IS A PUBLIC CHANGE, and this route was not clearing the
     cache for it. applyMovement rewrites the product's `status` - In Stock,
     Out of Stock, Pre-order - and that status is rendered into every card and
     buy panel as data-status, which the cart reads to refuse a sale. Pages
     are cached at the edge for a year and purged on write, so without this
     the website would have gone on offering a sold-out product, and refusing
     one that had just arrived, until something unrelated happened to clear
     the page. It was invisible while the site was built from files, because
     then a publish rebuilt everything.

     Skipped for a product that is not on the website: nothing public changed,
     and purging the whole site to no purpose costs a re-render of every page.
     A failed purge is NOT a failed movement - the count is correct in the
     database - so it is reported rather than thrown, the same as everywhere
     else that writes. */
  const product = await db.collection(COLLECTIONS.products).findOne({ sku: sku });
  let cache = 'not on the website';
  if (!product || product.listed !== false) {
    const purged = await purge.purge(purge.tagsForWrite('content'));
    cache = purged.ok ? (purged.skipped || 'cleared') : 'NOT CLEARED: ' + purged.error;
  }

  res.json({ success: true, before: result.before, after: result.after,
             status: result.status, movement: result.movement, cache: cache });
}));

/* ---------------------------------------------------------------- accounts
   Signup / login / logout for the storefront and the admin console. The user
   record lives in MongoDB; what travels back to the browser is a session
   token, never the password and never its hash. */

async function adminCount(db) {
  return db.collection(AUTH_COLLECTIONS.users).countDocuments({ role: 'admin' });
}

/* Guards. Each answers 401/403 itself and returns null, so a route can simply
   bail out when it gets nothing back. */
/* `code: 'no_session'` marks the one case where the browser should forget the
   token it is holding. A 401 for a wrong password is not that case - it must
   not sign the person out of the session they are already in. */
const noSession = res => res.status(401).json({ error: 'Please sign in', code: 'no_session' });

async function requireUser(req, res) {
  const found = await auth.currentUser(req);
  if (!found) { noSession(res); return null; }
  return found;
}

async function requireAdmin(req, res) {
  const found = await auth.currentUser(req);
  if (!found) { noSession(res); return null; }
  if (found.user.role !== 'admin') {
    res.status(403).json({ error: 'Administrators only' });
    return null;
  }
  return found;
}

/* Editing rights are checked here, on the server, not by hiding a button:
   a view-only account calling the API directly is refused. */
async function requireCan(req, res, module, level) {
  const found = await auth.currentUser(req);
  if (!found) { noSession(res); return null; }
  if (!auth.can(found.user, module, level)) {
    res.status(403).json({
      error: level === 'edit'
        ? 'Your account cannot change ' + module
        : 'Your account cannot see ' + module
    });
    return null;
  }
  return found;
}

/* Which privilege a content module is governed by. Stock movements are part of
   inventory; the activity trail is a log any console user may append to. */
const MODULE_OF = {
  cases: 'cases', products: 'products', faq: 'faq',
  homepage: 'homepage', movements: 'inventory'
};

/* Enough for a login screen to know whether it should offer to create the
   first administrator. Deliberately says nothing about who those users are. */
app.get('/api/auth/status', asyncRoute(async (req, res) => {
  const db = await connect();
  res.json({
    ok: true,
    users: await db.collection(AUTH_COLLECTIONS.users).countDocuments(),
    adminExists: (await adminCount(db)) > 0,
    minPassword: auth.MIN_PASSWORD
  });
}));

app.post('/api/auth/signup', asyncRoute(async (req, res) => {
  const db = await connect();
  await ensureAuthIndexes(db);

  const email = auth.cleanEmail(req.body.email);
  const name = String(req.body.name || '').trim().slice(0, 120);
  const password = String(req.body.password || '');

  const problem = auth.emailProblem(email) || auth.passwordProblem(password);
  if (problem) return res.status(400).json({ error: problem });

  /* The very first account may claim the admin role, so a fresh install has a
     way in. After that an administrator can only be made from the command
     line (npm run admin:create), not by anyone filling in the signup form. */
  let role = 'customer';
  if (req.body.asAdmin) {
    if ((await adminCount(db)) > 0) {
      return res.status(403).json({ error: 'An administrator already exists' });
    }
    role = 'admin';
  }

  const doc = {
    name: name,
    email: email,
    passwordHash: auth.hashPassword(password),
    role: role,
    status: 'active',
    createdAt: new Date(),
    lastLoginAt: null
  };

  try {
    const result = await db.collection(AUTH_COLLECTIONS.users).insertOne(doc);
    doc._id = result.insertedId;
  } catch (err) {
    // the unique index is what actually prevents two accounts on one address,
    // so a duplicate is caught here rather than in a check that could race
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'That email address already has an account' });
    }
    throw err;
  }

  const token = await auth.createSession(db, doc, req.headers['user-agent']);
  res.status(201).json({ success: true, token: token, user: auth.publicUser(doc) });
}));

/* A password that is never going to match, hashed once at startup. It exists
   so that a login for an address with NO ACCOUNT still does the same scrypt
   work as one with an account.

   Without it the throttle is still a username oracle, just a quieter one: the
   message and the status code are already identical, but an unknown address
   answers in microseconds while a known one spends scrypt's deliberate ~100ms.
   Anyone can tell those apart over the network, and every administrator login
   name on this project has already been public once (finding 22). P11-T3 asks
   for "the same response and timing CLASS", and this is the timing half. */
const TIMING_DECOY_HASH = auth.hashPassword('not-a-real-password-' + Date.now());

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const db = await connect();
  await ensureAuthIndexes(db);

  const email = auth.cleanEmail(req.body.email);
  const password = String(req.body.password || '');
  const ip = clientIp(req);

  /* Read-only: a blocked attempt must not extend its own lock, or a bot could
     hold an account out indefinitely without ever sending a password. */
  const locked = await auth.throttleCheck(db, email, ip);
  if (locked) {
    return res.status(429).json({
      error: 'Too many attempts. Try again in ' + locked.minutes + ' minute(s).'
    });
  }

  const user = await db.collection(AUTH_COLLECTIONS.users).findOne({ email: email });

  /* One message and one timing class for both halves, so neither can be used
     to find out which addresses have accounts. */
  const ok = user
    ? auth.verifyPassword(password, user.passwordHash)
    : (auth.verifyPassword(password, TIMING_DECOY_HASH), false);

  if (!ok) {
    const hit = await auth.throttleFail(db, email, ip);
    /* A lockout is a security event and belongs in the trail the console
       shows. Written straight to the collection rather than through
       POST /api/activity, which requires a signed-in console user - and by
       definition nobody signed in here. The email is already stored in the
       counter document; this adds no new exposure, and the trail is never
       exported to data/. */
    if (hit.locked) {
      await db.collection(COLLECTIONS.activity).insertOne({
        at: new Date().toISOString(),
        module: 'security',
        text: 'Sign-in locked for ' + hit.minutes + ' minute(s) after ' +
              hit.count + ' failed attempts (' + hit.scope + ')',
        by: email,
        pos: -Date.now(),
        updatedAt: new Date()
      }).catch(() => {});
    }
    return res.status(401).json({ error: 'Wrong email or password' });
  }

  if (user.status === 'disabled') {
    return res.status(403).json({ error: 'This account has been disabled' });
  }

  await auth.throttleClear(db, email);
  const now = new Date();
  await db.collection(AUTH_COLLECTIONS.users)
    .updateOne({ _id: user._id }, { $set: { lastLoginAt: now } });
  user.lastLoginAt = now;

  const token = await auth.createSession(db, user, req.headers['user-agent']);
  res.json({ success: true, token: token, user: auth.publicUser(user) });
}));

/* Logging out removes the session server-side, so the token in the browser is
   worthless even if it was copied. Always a 200: signing out twice is not an
   error worth showing anyone. */
app.post('/api/auth/logout', asyncRoute(async (req, res) => {
  const db = await connect();
  const token = auth.bearer(req);
  if (token) {
    await db.collection(AUTH_COLLECTIONS.sessions).deleteOne({ _id: auth.tokenHash(token) });
  }
  res.json({ success: true });
}));

app.get('/api/auth/me', asyncRoute(async (req, res) => {
  const found = await requireUser(req, res);
  if (!found) return;
  res.json({ ok: true, user: auth.publicUser(found.user) });
}));

app.post('/api/auth/password', asyncRoute(async (req, res) => {
  const found = await requireUser(req, res);
  if (!found) return;
  const db = await connect();

  const current = String(req.body.currentPassword || '');
  const next = String(req.body.newPassword || '');
  if (!auth.verifyPassword(current, found.user.passwordHash)) {
    return res.status(401).json({ error: 'Your current password is not right' });
  }
  const problem = auth.passwordProblem(next);
  if (problem) return res.status(400).json({ error: problem });

  await db.collection(AUTH_COLLECTIONS.users).updateOne(
    { _id: found.user._id },
    { $set: { passwordHash: auth.hashPassword(next), passwordChangedAt: new Date() } });

  // every other device is signed out; this one stays signed in
  await db.collection(AUTH_COLLECTIONS.sessions).deleteMany({
    userId: found.user._id, _id: { $ne: found.session._id } });

  res.json({ success: true });
}));

/* The account list behind the admin's Users screen. Password hashes are not
   part of publicUser(), so they cannot leak through here. */
app.get('/api/auth/users', asyncRoute(async (req, res) => {
  const found = await requireAdmin(req, res);
  if (!found) return;
  const db = await connect();
  const rows = await db.collection(AUTH_COLLECTIONS.users)
    .find({}).sort({ createdAt: -1 }).limit(500).toArray();
  res.json(rows.map(auth.publicUser));
}));

/* ---------------------------------------------------------- managing users
   Only an administrator gets here, and the rules below exist so that no
   sequence of clicks can leave the site with nobody able to administer it. */

function userId(value) {
  try { return new ObjectId(String(value)); } catch (e) { return null; }
}

async function activeAdmins(db, exceptId) {
  const query = { role: 'admin', status: { $ne: 'disabled' } };
  if (exceptId) query._id = { $ne: exceptId };
  return db.collection(AUTH_COLLECTIONS.users).countDocuments(query);
}

/* Every session of a user whose access just changed, so a disabled account or
   a reset password cannot keep working from a tab that is already open. */
async function endSessionsFor(db, id) {
  await db.collection(AUTH_COLLECTIONS.sessions).deleteMany({ userId: id });
}

/* The super admin from .env always exists and is always an administrator.
   An existing password is never touched here - only a missing account is
   created - so changing it from the console sticks. */
async function ensureSuperAdmin(db) {
  const email = auth.SUPER_ADMIN_EMAIL;
  if (!email) return;
  const users = db.collection(AUTH_COLLECTIONS.users);
  const existing = await users.findOne({ email: email });
  if (existing) {
    if (existing.role !== 'admin' || existing.status === 'disabled') {
      await users.updateOne({ _id: existing._id },
        { $set: { role: 'admin', status: 'active', permissions: auth.emptyPermissions() } });
      console.log('Super admin ' + email + ' restored to administrator.');
    }
    return;
  }
  const password = String(process.env.SUPER_ADMIN_PASSWORD || '');
  if (!password) {
    console.log('SUPER_ADMIN_EMAIL is set but the account does not exist and no ' +
      'SUPER_ADMIN_PASSWORD was given, so it was not created.');
    return;
  }
  if (auth.passwordProblem(password)) {
    console.log('Warning: the super admin password is weaker than the site allows ' +
      'for anyone else (' + auth.passwordProblem(password) + '). Change it before going anywhere public.');
  }
  await users.insertOne({
    name: String(process.env.SUPER_ADMIN_NAME || 'Super admin'),
    email: email,
    passwordHash: auth.hashPassword(password),
    role: 'admin',
    permissions: auth.emptyPermissions(),
    status: 'active',
    createdAt: new Date(),
    createdBy: 'startup',
    lastLoginAt: null
  });
  console.log('Super admin ' + email + ' created.');
}

app.post('/api/auth/users', asyncRoute(async (req, res) => {
  const actor = await requireAdmin(req, res);
  if (!actor) return;
  const db = await connect();
  await ensureAuthIndexes(db);

  const email = auth.cleanEmail(req.body.email);
  const password = String(req.body.password || '');
  const problem = auth.emailProblem(email) || auth.passwordProblem(password);
  if (problem) return res.status(400).json({ error: problem });

  const role = auth.cleanRole(req.body.role);
  const doc = {
    name: String(req.body.name || '').trim().slice(0, 120),
    email: email,
    passwordHash: auth.hashPassword(password),
    role: role,
    permissions: role === 'staff' ? auth.cleanPermissions(req.body.permissions) : auth.emptyPermissions(),
    status: 'active',
    createdAt: new Date(),
    createdBy: actor.user.email,
    lastLoginAt: null
  };

  try {
    const result = await db.collection(AUTH_COLLECTIONS.users).insertOne(doc);
    doc._id = result.insertedId;
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'That email address already has an account' });
    }
    throw err;
  }
  res.status(201).json({ success: true, user: auth.publicUser(doc) });
}));

app.patch('/api/auth/users/:id', asyncRoute(async (req, res) => {
  const actor = await requireAdmin(req, res);
  if (!actor) return;
  const db = await connect();
  const id = userId(req.params.id);
  if (!id) return res.status(404).json({ error: 'No such account' });

  const users = db.collection(AUTH_COLLECTIONS.users);
  const target = await users.findOne({ _id: id });
  if (!target) return res.status(404).json({ error: 'No such account' });

  const isSelf = String(target._id) === String(actor.user._id);
  if (auth.isSuperAdmin(target) && !isSelf) {
    if (req.body.role !== undefined || req.body.status !== undefined) {
      return res.status(400).json({ error: 'The super admin cannot be changed by another account' });
    }
  }
  const update = {};

  if (req.body.name !== undefined) update.name = String(req.body.name).trim().slice(0, 120);

  if (req.body.role !== undefined) {
    const role = auth.cleanRole(req.body.role);
    if (isSelf && role !== target.role) {
      return res.status(400).json({ error: 'You cannot change your own account type' });
    }
    if (target.role === 'admin' && role !== 'admin' && await activeAdmins(db, target._id) === 0) {
      return res.status(400).json({ error: 'This is the last administrator' });
    }
    update.role = role;
    // a demoted administrator keeps no leftover rights, and a promoted one
    // needs no tick list at all
    if (role !== 'staff') update.permissions = auth.emptyPermissions();
  }

  if (req.body.permissions !== undefined) {
    update.permissions = auth.cleanPermissions(req.body.permissions);
  }

  if (req.body.status !== undefined) {
    const status = String(req.body.status) === 'disabled' ? 'disabled' : 'active';
    if (isSelf && status === 'disabled') {
      return res.status(400).json({ error: 'You cannot disable your own account' });
    }
    if (status === 'disabled' && target.role === 'admin' && await activeAdmins(db, target._id) === 0) {
      return res.status(400).json({ error: 'This is the last administrator' });
    }
    update.status = status;
  }

  if (!Object.keys(update).length) return res.status(400).json({ error: 'Nothing to change' });
  update.updatedBy = actor.user.email;
  await users.updateOne({ _id: id }, { $set: update });

  // losing access should not wait for a page refresh
  if (update.status === 'disabled') await endSessionsFor(db, id);

  res.json({ success: true, user: auth.publicUser(await users.findOne({ _id: id })) });
}));

app.post('/api/auth/users/:id/password', asyncRoute(async (req, res) => {
  const actor = await requireAdmin(req, res);
  if (!actor) return;
  const db = await connect();
  const id = userId(req.params.id);
  if (!id) return res.status(404).json({ error: 'No such account' });

  const target = await db.collection(AUTH_COLLECTIONS.users).findOne({ _id: id });
  if (!target) return res.status(404).json({ error: 'No such account' });
  if (auth.isSuperAdmin(target) && String(target._id) !== String(actor.user._id)) {
    return res.status(400).json({ error: 'Only the super admin can change their own password' });
  }

  const password = String(req.body.password || '');
  const problem = auth.passwordProblem(password);
  if (problem) return res.status(400).json({ error: problem });

  const result = await db.collection(AUTH_COLLECTIONS.users).updateOne({ _id: id }, {
    $set: {
      passwordHash: auth.hashPassword(password),
      passwordChangedAt: new Date(),
      passwordSetBy: actor.user.email
    }
  });
  if (!result.matchedCount) return res.status(404).json({ error: 'No such account' });

  // whoever was signed in with the old password is signed out
  await endSessionsFor(db, id);
  res.json({ success: true });
}));

app.delete('/api/auth/users/:id', asyncRoute(async (req, res) => {
  const actor = await requireAdmin(req, res);
  if (!actor) return;
  const db = await connect();
  const id = userId(req.params.id);
  if (!id) return res.status(404).json({ error: 'No such account' });

  const users = db.collection(AUTH_COLLECTIONS.users);
  const target = await users.findOne({ _id: id });
  if (!target) return res.status(404).json({ error: 'No such account' });
  if (String(target._id) === String(actor.user._id)) {
    return res.status(400).json({ error: 'You cannot delete your own account' });
  }
  if (auth.isSuperAdmin(target)) {
    return res.status(400).json({ error: 'The super admin cannot be deleted' });
  }
  if (target.role === 'admin' && await activeAdmins(db, target._id) === 0) {
    return res.status(400).json({ error: 'This is the last administrator' });
  }

  await users.deleteOne({ _id: id });
  await endSessionsFor(db, id);
  res.json({ success: true });
}));

/* ------------------------------------------------------------------ pages
   Page layouts as data: one tree per page, addressed by slug. The renderer
   turns these into pre-rendered static HTML at publish time.

   Reads are open, like the rest of the content API - a page tree is public
   content and is what the site gets built from. Writes are administrators
   only, via the same requireAdmin guard the account routes use. Phase 12
   replaces that with a finer permission. */
const cleanSlug = v => String(v === undefined || v === null ? '' : v).trim().toLowerCase();
const SLUG_OK = /^[a-z0-9][a-z0-9_-]*$/;

/* ------------------------------------------------- page trees: concurrency
   A page tree is handed out WITH its `updatedAt`, and a write must say which
   version it is replacing. P12-T5, item 1 of the priority order, and the plan
   calls it what it is: a live data-loss bug, worth fixing even if the Publish
   button is never built.

   What it was. `replaceOne({ slug }, doc, { upsert: true })` - an
   unconditional whole-document replace. `updatedAt` was written and never read
   back as a precondition. So:

       10:00  A opens 典型病例 in the editor
       10:05  B edits the same page and saves
       10:10  A saves, from the tree loaded at 10:00

   B's work is gone. No error, no warning, no trace, and the next publish ships
   the reversal. This is finding 25's shape on the page-tree path - "no write
   path may delete a field its caller was not shown" - except here the write
   deletes an entire other person's edit.

   What it is now. GET sends `ETag: "<updatedAt ISO>"`. PUT requires
   `If-Match` and replaces with that value in the FILTER, without upsert, so
   the compare and the swap are one atomic operation in the database rather
   than a read followed by a hopeful write. A stale writer matches nothing and
   gets 409 naming who holds the page and since when, which is what lets the
   editor say "someone else changed this page" and offer to reload.

   Why a missing If-Match on an existing page is 428 and not an overwrite: a
   client that does not send one has not read the current version, so it cannot
   know what it is about to destroy. Refusing is the only honest answer.
   Creating a page that does not exist yet needs no If-Match - there is nothing
   to lose. */

const etagOf = doc => '"' + new Date(doc.updatedAt || 0).toISOString() + '"';

/* `If-Match: "2026-11-28T…Z"` -> a Date, or null if absent/unusable. Quotes are
   part of the HTTP syntax, not the value. */
function ifMatchDate(req) {
  const raw = String(req.get('If-Match') || '').trim().replace(/^"|"$/g, '');
  if (!raw) return null;
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}

app.get('/api/pages', asyncRoute(async (req, res) => {
  const db = await connect();
  res.json(await db.collection(PAGE_COLLECTIONS.pages)
    .find({}, { projection: { _id: 0 } }).sort({ slug: 1 }).toArray());
}));

app.get('/api/pages/:slug', asyncRoute(async (req, res) => {
  const db = await connect();
  const doc = await db.collection(PAGE_COLLECTIONS.pages)
    .findOne({ slug: cleanSlug(req.params.slug) }, { projection: { _id: 0 } });
  if (!doc) return res.status(404).json({ error: 'No such page: ' + req.params.slug });
  /* The version the caller must hand back to write. Also in the body as
     `updatedAt`, because a browser cannot read ETag off a cross-origin
     response without the header being exposed, and the editor needs it. */
  res.set('ETag', etagOf(doc));
  res.json(doc);
}));

app.put('/api/pages/:slug', asyncRoute(async (req, res) => {
  const actor = await requireAdmin(req, res);
  if (!actor) return;
  const slug = cleanSlug(req.params.slug);
  if (!SLUG_OK.test(slug)) {
    return res.status(400).json({ error: 'Bad slug: ' + req.params.slug });
  }
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Expected a page tree object' });
  }
  if (!Array.isArray(body.sections)) {
    return res.status(400).json({ error: 'A page tree needs a sections array' });
  }
  /* THE GATE, AT THE WRITE. With on-demand rendering there is no build left
     to hang test:seo and test:data on, so a page is checked here and the save
     is REFUSED - which is also earlier and kinder, because the editor finds
     out while the change is still in front of them. See server/gate.js. */
  const existingForGate = await (await connect())
    .collection(PAGE_COLLECTIONS.pages).findOne({ slug: cleanSlug(req.params.slug) });
  const problems = gate.checkTree(body, existingForGate);
  if (problems.length) {
    return res.status(422).json({
      error: problems[0],
      problems: problems,
      conflict: 'rejected-by-check',
      reassure: 'Nothing was saved and your live site has not changed.'
    });
  }

  const db = await connect();
  const pages = db.collection(PAGE_COLLECTIONS.pages);

  const { _id, ...rest } = body;          // the slug in the URL wins
  const doc = Object.assign({}, rest, {
    slug: slug, updatedAt: new Date(), updatedBy: actor.user.email
  });

  const existing = await pages.findOne({ slug: slug }, { projection: { _id: 0, updatedAt: 1, updatedBy: 1 } });

  /* A page that does not exist yet: nothing to overwrite, so no precondition
     is needed. Created with insertOne, NOT upsert - between the findOne above
     and this line someone else may have created it, and insertOne's duplicate
     key is how we find out instead of silently replacing their new page. */
  if (!existing) {
    try {
      await pages.insertOne(doc);
    } catch (e) {
      if (e && e.code === 11000) {
        return res.status(409).json({
          error: 'Someone else created this page a moment ago.',
          slug: slug, conflict: 'created'
        });
      }
      throw e;
    }
    res.set('ETag', etagOf(doc));
    return res.json({ success: true, slug: slug, sections: doc.sections.length, created: true,
                      updatedAt: doc.updatedAt });
  }

  const expected = ifMatchDate(req);
  if (!expected) {
    return res.status(428).json({
      error: 'This page already exists, so a save must say which version it is replacing. ' +
             'Send If-Match with the updatedAt you loaded.',
      slug: slug,
      currentUpdatedAt: existing.updatedAt,
      conflict: 'precondition-required'
    });
  }

  /* THE ATOMIC COMPARE-AND-SWAP. `updatedAt` is in the FILTER, and there is no
     upsert: if the stored version is not the one the caller read, this matches
     nothing and writes nothing. Two writers cannot both win. */
  const r = await pages.replaceOne({ slug: slug, updatedAt: expected }, doc);
  if (r.matchedCount === 0) {
    return res.status(409).json({
      error: 'Someone else changed this page since you opened it. ' +
             'Reload it to see their version - your save was not applied.',
      slug: slug,
      conflict: 'stale',
      yourVersion: expected,
      currentUpdatedAt: existing.updatedAt,
      changedBy: existing.updatedBy || null
    });
  }

  res.set('ETag', etagOf(doc));
  /* The edit is saved; now throw away the cached copy of that page. A failed
     purge is NOT a failed save - the content is correct in the database and
     the site shows the previous version until the next purge - so it is
     reported rather than thrown. */
  const purged = await purge.purge(purge.tagsForWrite('page', slug));
  res.json({ success: true, slug: slug, sections: doc.sections.length,
             updatedAt: doc.updatedAt,
             cache: purged.ok ? (purged.skipped || 'cleared') : 'NOT CLEARED: ' + purged.error });
}));

/* ---------------------------------------------------------------- preview
   Render a DRAFT tree through the real renderer and hand back the HTML.
   P8-T2, BUILD_TASKS step 4.

   WHY THIS IS A SERVER ROUTE AND NOT A BROWSER RENDER. Puck's canvas already
   uses the same section components as the renderer (P8-T1 asserts that by
   object identity), so section markup matches. But a published page is more
   than its sections: the <head> from renderer/head.js, the document shell and
   the load-bearing scroll-reveal script from renderer/template.js, the page
   CSS and the chrome. Rebuilding any of that in the browser would create a
   second implementation, and "the preview and the published page disagree" is
   precisely the Puck fidelity gap this project is built to avoid (CLAUDE.md,
   Conventions). So the preview calls renderPage - the same function
   `npm run render` calls, in the same process family - and what the client sees
   is what publishes.

   Admin-only, via the existing requireAdmin. No new auth path.

   SECURITY: a tree names the page its CSS and chrome come from
   (`assets.stylesFrom` / `chromeFrom`), and the renderer reads that file off
   disk. This route accepts a tree from the network, so those two values are
   restricted to the actual page files in the repo root - otherwise a posted
   tree could ask for `../.env` and have it inlined into the response. */
/* Still a bare page NAME only (no directories), so a posted tree cannot reach
   outside the pages. It resolves through renderer/source-page.js: a retired
   page's original lives in legacy/, and that is what the preview must read. */
const { originalPagePath } = require('../renderer/source-page');
function safeSourcePage(value) {
  const name = String(value === undefined || value === null ? '' : value).trim();
  if (!name) return '';
  return originalPagePath(name) ? name : '';
}

app.post('/api/preview', asyncRoute(async (req, res) => {
  const actor = await requireAdmin(req, res);
  if (!actor) return;

  const body = req.body || {};
  const tree = body.tree;
  if (!tree || typeof tree !== 'object' || !Array.isArray(tree.sections)) {
    return res.status(400).json({ error: 'Expected a page tree with a sections array' });
  }

  let renderer;
  try {
    renderer = require('../renderer/render');
  } catch (err) {
    return res.status(500).json({
      error: 'Renderer not built. Run `npm run sections:build` first. (' + err.message + ')'
    });
  }

  const assets = tree.assets || {};
  const safe = Object.assign({}, tree, {
    assets: Object.assign({}, assets, {
      stylesFrom: safeSourcePage(assets.stylesFrom),
      chromeFrom: safeSourcePage(assets.chromeFrom)
    })
  });

  try {
    const data = renderer.loadData();
    const html = renderer.renderPage(safe, body.lang || renderer.PRIMARY, data, {
      styles: renderer.loadStyles(safe.assets.stylesFrom),
      /* The WHOLE assets object, and the language. Passing only chromeFrom
         goes through loadChrome's string shim, which has no `navActive` and no
         `svgFilters` - so the preview highlighted the wrong nav item and
         dropped the SVG filter block the published page carries. The preview
         disagreeing with the published page is the one thing this route exists
         to prevent (see its header), and it had been doing exactly that.
         Found while proving the on-demand renderer byte-identical. */
      chrome: renderer.loadChrome(safe.assets, body.lang || renderer.PRIMARY)
    });
    res.json({ html: html, lang: body.lang || renderer.PRIMARY, bytes: html.length });
  } catch (err) {
    // an unknown section type or a broken tree is a 400, not a server fault
    res.status(400).json({ error: 'Could not render this draft: ' + err.message });
  }
}));

/* ------------------------------------------------------------------ sales
   Invoices, customers and the yearly sales workbook. */
sales.mount(app, { connect: connect, requireCan: requireCan, asyncRoute: asyncRoute });

/* ---------------------------------------------------------------- reports
   The inventory spreadsheet, in the layout the client keeps by hand. Built
   from the database on request; anyone who may see inventory may download. */
app.get('/api/reports/inventory.xlsx', asyncRoute(async (req, res) => {
  const actor = await requireCan(req, res, 'inventory', 'view');
  if (!actor) return;
  const db = await connect();
  const products = await readList(db, 'products');
  const now = new Date();
  const wb = await reports.inventoryWorkbook(products, now);
  res.setHeader('Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition',
    'attachment; filename="' + reports.inventoryFilename(now) + '"');
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
}));

/* ---------------------------------------------------------------- CSV
   Same columns as data/inventory.csv, so the site's existing reader works
   against the live database with no change to how it parses. */
const CSV_HEAD = ['SKU', 'Product', 'Price (HKD)', 'On hand', 'Reorder at',
                  'Status', 'Stock value (HKD)', 'Last updated'];

const csvCell = v => '"' + String(v === undefined || v === null ? '' : v).replace(/"/g, '""') + '"';

app.get('/api/inventory.csv', asyncRoute(async (req, res) => {
  const db = await connect();
  const rows = await readList(db, 'products');
  const lines = [CSV_HEAD.map(csvCell).join(',')];
  rows.forEach(p => {
    const tracked = p.stock !== undefined && p.stock !== null && p.stock !== '';
    const n = tracked ? (parseInt(p.stock, 10) || 0) : null;
    const price = parseFloat(p.price) || 0;
    lines.push([
      p.sku || '', p.title || '', price.toFixed(2),
      n === null ? '' : n,
      tracked ? (p.reorder === undefined ? 10 : p.reorder) : '',
      p.status || '',
      n === null ? '' : (n * price).toFixed(2),
      p.stockUpdated || ''
    ].map(csvCell).join(','));
  });
  res.type('text/csv; charset=utf-8').send('﻿' + lines.join('\r\n') + '\r\n');
}));

/* ---------------------------------------------------------------- the site
   The same process also serves the pages, so working locally is one command
   rather than two. This is a convenience for development only: in production
   the files are served by GitHub Pages / Vercel and this server does not exist.

   Registered last, so every /api route above still wins. */
const SITE_ROOT = path.join(__dirname, '..');
const PRIVATE = /^\/(server|scripts|node_modules|data\/[^\/]*\.log)(\/|$)/i;

app.use((req, res, next) => {
  // the source of the server itself is not part of the site
  if (PRIVATE.test(decodeURIComponent(req.path))) return res.status(404).send('Not found');
  next();
});

/* DEV ONLY, and now enforced rather than described. The comment above has
   always said "in production the files are served by GitHub Pages / Vercel and
   this server does not exist" - true until P11-T1, when this app started being
   imported BY Vercel as a serverless function. There it would happily serve
   whatever the deploy happens to contain, which is a static file server nobody
   asked for sitting on the API's origin. The allow-list in .vercelignore keeps
   that set small, but "small" is not the same as "intended".

   Mounted only when this file is the process being run, which is exactly when
   it is wanted: `npm run dev`, one command for the site and the API. */
if (require.main === module) {
  app.use(express.static(SITE_ROOT, {
    dotfiles: 'ignore',
    extensions: ['html'],
    setHeaders(res, filePath) {
      // editing a page and refreshing should show the edit
      if (/\.(html|json|csv)$/i.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
    }
  }));
}

if (require.main === module) {
  connect()
    .then(db => ensureAuthIndexes(db).then(() => ensureSalesIndexes(db))
                  .then(() => ensurePageIndexes(db)).then(() => ensureSuperAdmin(db)))
    .then(() => app.listen(PORT, () => {
      console.log('Site                 ->  http://localhost:' + PORT + '/');
      /* No admin line: admin/index.html was deleted on 13 Nov 2026 (owner).
         The API is still the only way into the database and every guard in
         this file still applies to every caller - the Puck editor, a script,
         and the new admin when P11-T2 builds it. Until then there is no admin
         UI at all, by decision. */
      console.log('API                  ->  http://localhost:' + PORT + '/api/health');
      console.log('MongoDB              ->  ' + SAFE_URL + '  db ' + DB_NAME);
    }))
    .catch(err => {
      console.error('Cannot reach MongoDB at ' + SAFE_URL);
      console.error(err.message);
      process.exit(1);
    });
}

module.exports = app;
module.exports.ensureSuperAdmin = ensureSuperAdmin;
