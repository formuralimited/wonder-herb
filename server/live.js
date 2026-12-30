/* RENDER A PAGE ON DEMAND, from MongoDB, at the moment a visitor asks for it.
 *
 * This is the "like Wix" half of publishing (owner's decision). A page stops
 * being a file built ahead of time and becomes the output of a function:
 *
 *     request  ->  tree + content from MongoDB  ->  renderPage()  ->  HTML
 *
 * so an edit is live as soon as the cache is cleared, with no build.
 *
 * WHAT THIS COSTS, written down because it reverses a project rule. Hard rule 1
 * was "the public site stays static HTML on GitHub Pages" - chosen so a broken
 * admin could never take the live site down. After this, the site needs the
 * database and this function to be alive. That is the Wix fragility the
 * migration was escaping, accepted deliberately in exchange for instant
 * publishing. The static build still exists and still works; it becomes the
 * fallback rather than the primary.
 *
 * AND WHAT REPLACES THE GATES. `npm run publish` ran test:seo and test:data
 * before anything shipped. There is no build here to hang them on, so they
 * move to the WRITE: a tree is checked when it is saved and the save is
 * refused. Same protection, earlier, and it has to be - this project has
 * published patient data once already (finding 26).
 *
 * renderPage() is PURE - it takes the tree and the content as arguments and
 * does no file IO of its own, which is the only reason this is a small file
 * rather than a rewrite. Styles and chrome still come from disk, because they
 * are deployed assets that change with the code, not with an edit.
 */
const { PAGE_COLLECTIONS, COLLECTIONS } = require('./db');
const { PRIMARY } = require('../renderer/i18n');

/* WHICH LANGUAGES HAVE URLS OF THEIR OWN. Read from renderer/render.js so
   there is one list, not two that drift - but read LAZILY: render.js pulls in
   React, and this module is loaded by every request including /api/health,
   which has no business paying for a renderer it will not use.

   Falls back to the primary language alone if the renderer cannot be loaded,
   which is the same conservative direction the page handler takes: serve less,
   never serve a language we cannot actually render. */
let LANGS_CACHE = null;
function langsInScope() {
  if (LANGS_CACHE) return LANGS_CACHE;
  try { LANGS_CACHE = require('../renderer/render').LANGS_IN_SCOPE || [PRIMARY]; }
  catch (e) { LANGS_CACHE = [PRIMARY]; }
  return LANGS_CACHE;
}
const { stripId, forSite, pageForSite, publishedList, PUBLISHABLE } = require('./projections');

/* The content a section's `source:` resolves against, in the shape
   renderer/render.js loadData() builds: keyed by file stem, so
   `source: 'products.json'` finds `data.products`.

   READ THROUGH THE SAME PROJECTIONS THE EXPORT USES. Rendering a raw Mongo
   document would put `updatedAt` on every item and `stock` on every product,
   and neither belongs in public HTML. PUBLISHABLE is an allow-list, so a
   collection added later is private until someone says otherwise. */
async function liveData(db) {
  const out = {};
  for (const name of Object.keys(PUBLISHABLE)) {
    const rows = await db.collection(COLLECTIONS[name])
      .find({}).sort({ pos: 1 }).toArray();
    /* publishedList, not a map of the projection: it also DROPS what is not
       for the public - an unlisted product, which this renderer would
       otherwise put on the live catalogue the instant someone created it. */
    out[name] = publishedList(name, rows);
  }
  const home = await db.collection('homepage').findOne({ _id: 'homepage' });
  out.homepage = home ? forSite(stripId(home)) : {};
  /* site.json is configuration, not content, and is deployed with the code. */
  return out;
}


/* One page tree, projected for publication. Returns null when there is no
   such page, which the caller turns into a 404 rather than an empty render. */
async function liveTree(db, slug) {
  const doc = await db.collection(PAGE_COLLECTIONS.pages).findOne({ slug: slug });
  return doc ? pageForSite(doc) : null;
}

/* Every slug that can be served, for the sitemap and for a cache purge that
   needs to name what it is purging. */
async function liveSlugs(db) {
  return db.collection(PAGE_COLLECTIONS.pages).distinct('slug');
}

/* THE PAGE AT A URL.
 *
 * A tree carries `path` as the FILENAME the static build writes -
 * "index.html", "產品介紹.html" - with no leading slash. A request arrives as
 * "/產品介紹.html", and "/" has to mean the homepage, as it does on any static
 * host. Both are handled here rather than at the route, so the mapping has one
 * definition. */
async function treeForPath(db, pathname) {
  let want = String(pathname || '/').replace(/^\/+/, '');

  /* THE LANGUAGE IS IN THE PATH, because that is what the page itself says.
   *
   * head.js builds every non-primary URL as `/<lang>/<file>` (pagePath), and
   * each page publishes that in its own <link rel="alternate" hreflang>. The
   * language switcher in assets/site.js does not invent a URL - it follows
   * the alternate the page declares. So does Google.
   *
   * Serving English only at `?lang=en` therefore broke three things at once
   * and looked like one: the switcher answered "Cannot GET /en/", every
   * hreflang pointed at a 404, and sitemap.xml advertised 45 URLs that did
   * not exist. The page was right about where its English lives; the server
   * was the thing that disagreed.
   *
   * ONLY LANGS_IN_SCOPE. A prefix for a language nobody renders would serve
   * the Chinese fallback at a URL the site never declares - duplicate content
   * under a language label that is a lie - so /de/ stays a 404 until German
   * is actually rendered and advertised. */
  let lang = PRIMARY;
  const slash = want.indexOf('/');
  const head = slash === -1 ? want : want.slice(0, slash);
  if (head && head !== PRIMARY && langsInScope().indexOf(head) !== -1) {
    lang = head;
    want = slash === -1 ? '' : want.slice(slash + 1);
  }

  const file = want === '' ? 'index.html' : want;
  if (!/\.html$/i.test(file)) return null;          /* assets are not pages */

  const doc = await db.collection(PAGE_COLLECTIONS.pages).findOne({ path: file });
  return doc ? { tree: pageForSite(doc), lang: lang } : null;
}

/* What a cache purge has to name: the URL of every page, not its slug. */
async function livePaths(db) {
  const rows = await db.collection(PAGE_COLLECTIONS.pages)
    .find({}, { projection: { _id: 0, slug: 1, path: 1 } }).toArray();
  return rows.map(r => ({
    slug: r.slug,
    url: '/' + String(r.path || '').replace(/^\/+/, ''),
    home: r.path === 'index.html'
  }));
}

/* HOW LONG AN ANSWER MAY BE REUSED.
 *
 * `s-maxage` is the CDN's copy, not the browser's: the edge keeps the page and
 * serves it without calling this function at all, which is what makes an
 * on-demand site as fast as a static one. `stale-while-revalidate` means a
 * visitor arriving after it expires still gets the old copy instantly while
 * the new one renders behind them - nobody waits for a render.
 *
 * `max-age=0` keeps it out of the BROWSER cache on purpose. The edge we can
 * purge on publish; a copy already in somebody's browser we cannot, and a
 * visitor holding a week-old page with no way to clear it is the failure mode
 * that makes "instant publishing" a lie. */
const CACHE_HEADER = 'public, max-age=0, s-maxage=31536000, stale-while-revalidate=60';

module.exports = { liveData, liveTree, liveSlugs, treeForPath, livePaths, CACHE_HEADER };
