/* ON-DEMAND RENDERING: the response headers that make publishing instant.
 *
 * Runs the real server with LIVE_PAGES=1 against a throwaway database and
 * asks for a real page tree over HTTP, so this tests what a visitor gets.
 *
 * WHY THIS SUITE EXISTS. The page is cached at the CDN for a year, and a save
 * clears it by tag. We shipped the tag on a header called `Cache-Tag` - the
 * Fastly/Cloudflare spelling. Vercel reads `Vercel-Cache-Tag` and nothing
 * else, so the tags were never registered and every purge returned 200 having
 * purged nothing. Nothing failed. The API was healthy, all fifteen pages
 * rendered byte-identically, and an edit would simply never have reached the
 * public site - for a year, with no error anywhere to say why.
 *
 * It was caught by asking the live CDN whether the page had actually changed,
 * which no gate did. This is that gate. Assertion 2 fails on the exact bug.
 *
 * The suite seeds a REAL tree from data/pages/, never an invented shape: a
 * fixture built to match the code agrees with the code instead of the
 * database, which is how two save-path bugs passed their tests before.
 */
process.env.MONGO_URL = process.env.MONGO_URL_TEST || 'mongodb://127.0.0.1:27017';
process.env.MONGO_DB = process.env.MONGO_DB_TEST || 'wonderherb_test';
process.env.PORT = process.env.PORT_TEST || '4114';
process.env.LIVE_PAGES = '1';          /* read at require time - set it first */

const fs = require('fs');
const path = require('path');
const app = require('../server/index');
const { connect, close, PAGE_COLLECTIONS, COLLECTIONS } = require('../server/db');
const purge = require('../server/purge');

const BASE = 'http://localhost:' + process.env.PORT;
let fail = 0;
const check = (label, cond, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + label + (extra ? '   -> ' + extra : ''));
  if (!cond) fail++;
};

/* The renderer needs its sections bundle. Without it liveHandler falls through
   to the static file by design, every assertion below would pass vacuously on
   a file this suite never rendered, and the gate would be theatre. */
const BUNDLE = path.join(__dirname, '..', 'renderer', '.build', 'sections.cjs');

(async () => {
  if (!fs.existsSync(BUNDLE)) {
    console.log('\n  FAIL  the sections bundle is built   -> run: npm run sections:build\n');
    process.exit(1);
  }

  const db = await connect();
  await db.collection(PAGE_COLLECTIONS.pages).deleteMany({});
  for (const c of Object.values(COLLECTIONS)) await db.collection(c).deleteMany({});
  await db.collection('homepage').deleteMany({});

  /* A real tree, with its real path and real assets. */
  const treeFile = path.join(__dirname, '..', 'data', 'pages', 'index.json');
  const tree = JSON.parse(fs.readFileSync(treeFile, 'utf8'));
  await db.collection(PAGE_COLLECTIONS.pages).insertOne(tree);

  const server = app.listen(Number(process.env.PORT));
  await new Promise(r => server.once('listening', r));

  const slug = tree.slug;
  const expect = purge.tagsFor(slug);              /* ['page-<slug>', 'site'] */

  console.log('\n=== a page is rendered on demand ===\n');
  const res = await fetch(BASE + '/');
  const html = await res.text();
  check('the homepage answers 200', res.status === 200, String(res.status));
  check('it was rendered, not served from a file',
    res.headers.get('x-rendered') === 'on-demand', res.headers.get('x-rendered'));
  check('the content is in the HTML', html.length > 1000 && /<\/html>/i.test(html),
    html.length + ' bytes');

  console.log('\n=== the cache can be purged: the header Vercel reads ===\n');
  /* THE ASSERTION THAT WOULD HAVE CAUGHT IT. Not "a tag header is present":
     the name is the bug, so the name is what is asserted. */
  const vTag = res.headers.get('vercel-cache-tag');
  check('the response carries Vercel-Cache-Tag', Boolean(vTag), String(vTag));
  for (const t of expect) {
    check('Vercel-Cache-Tag names ' + t,
      Boolean(vTag) && vTag.split(',').map(s => s.trim()).includes(t), String(vTag));
  }

  /* NEGATIVE CONTROL for the name. `Cache-Tag` alone is the broken state this
     suite exists to refuse, so prove the check distinguishes the two: a
     response carrying only the generic name must not satisfy it. */
  const generic = new Headers({ 'Cache-Tag': expect.join(', ') });
  check('CONTROL: the generic Cache-Tag name alone does NOT satisfy it',
    !generic.get('vercel-cache-tag'));

  /* And the tag must name THIS page, not just any page. */
  check('CONTROL: the tag is not another page\'s',
    Boolean(vTag) && !vTag.includes('page-contact') && !vTag.includes('page-products'),
    String(vTag));

  console.log('\n=== the cache is long-lived at the edge, absent in the browser ===\n');
  const cc = res.headers.get('cache-control') || '';
  check('the CDN is told to keep it', /s-maxage=\d{4,}/.test(cc), cc);
  check('the browser is told not to', /max-age=0/.test(cc), cc);
  check('a stale copy is served while it re-renders',
    /stale-while-revalidate/.test(cc), cc);

  console.log('\n=== the health check says whether publishing is wired up ===\n');
  /* The gap this closes: for a whole day production was healthy, rendering
     correctly, and unable to deliver a single edit - and /api/health said
     nothing, because it only ever answered the easy question. */
  const h = await (await fetch(BASE + '/api/health')).json();
  check('it reports whether pages are served live', h.live === true, String(h.live));
  check('it reports whether a save can clear the cache', typeof h.cachePurge === 'string',
    String(h.cachePurge));
  /* This suite runs with no VERCEL_TOKEN, so the honest answer is "no" - and
     saying so is the whole point. A health check that reported "configured"
     here would be the bug wearing a green badge. */
  check('with no token it says so, and says what it costs',
    /NOT CONFIGURED/.test(String(h.cachePurge)) && /not reach/.test(String(h.cachePurge)),
    String(h.cachePurge));
  check('it still does not disclose the credential itself',
    !JSON.stringify(h).includes(process.env.VERCEL_TOKEN || '\u0000no-token\u0000'));

  console.log('\n=== what the live middleware must NOT take over ===\n');
  const health = await fetch(BASE + '/api/health');
  check('/api/* still reaches the API',
    health.status === 200 && !health.headers.get('x-rendered'), String(health.status));
  const missing = await fetch(BASE + '/no-such-page.html');
  check('an unknown page is not rendered',
    missing.headers.get('x-rendered') !== 'on-demand', String(missing.status));
  const asset = await fetch(BASE + '/assets/chrome.css');
  check('an asset is not rendered as a page',
    asset.headers.get('x-rendered') !== 'on-demand', String(asset.status));

  console.log('\n' + (fail ? fail + ' CHECK(S) FAILED' : 'all checks passed') + '\n');
  server.close();
  await close();
  process.exit(fail ? 1 : 0);
})().catch(err => { console.error(err); process.exit(1); });
