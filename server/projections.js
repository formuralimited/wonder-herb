/* WHAT A DOCUMENT LOOKS LIKE ONCE IT IS PUBLIC.
 *
 * These three functions are a SECURITY BOUNDARY, not formatting. Each one
 * removes something that exists in MongoDB and must not reach a visitor:
 *
 *   updatedAt    bookkeeping; no page shows it
 *   updatedBy    the editor's EMAIL ADDRESS, stamped by PUT /api/pages/:slug.
 *                data/ deploys to a public URL and this repository is public,
 *                so leaving it in put staff PII one commit from the internet -
 *                found at P9-T1, where data/pages/products.json carried the
 *                super-admin's address (finding 16's class, on a path its fix
 *                never covered because page trees did not exist yet).
 *   _id          MongoDB's, not the page's.
 *   stock,
 *   reorder,
 *   stockUpdated the catalogue the site reads carries no stock. Keeping them
 *                apart means a stock change touches one small file.
 *
 * THEY LIVE HERE, ONCE, BECAUSE THERE ARE NOW TWO PUBLISHERS. They were
 * written for `npm run export`, which was the only way content became public.
 * On-demand rendering is a second one - a serverless function that reads
 * MongoDB and returns HTML to a stranger - and a second copy of a rule like
 * this does not stay in step with the first. It drifts, quietly, and the way
 * you find out is that an email address is on a public page.
 *
 * `movements` and `activity` are absent from every projection on purpose: the
 * stock ledger and the admin audit trail, with staff emails and timestamps.
 * They stay in MongoDB, reachable only through the authenticated API, and no
 * publisher may read them. Same for customers, invoices, users and sessions.
 */

/* MongoDB's own fields. `pos` is the ordering column - the published list is
   already IN that order, so the number itself is internal. Shared for the same
   reason as the rest: the on-demand renderer must strip exactly what the
   export strips, and "exactly" does not survive being written twice. */
function stripId(doc) {
  const { _id, pos, ...rest } = doc || {};
  return rest;
}

/* Every published document loses its bookkeeping. */
function forSite(doc) {
  const { updatedAt, ...rest } = doc || {};
  return rest;
}

/* A page tree additionally loses the editor's identity and Mongo's id. */
function pageForSite(tree) {
  const { _id, updatedBy, ...rest } = forSite(tree);
  return rest;
}

/* A product additionally loses everything about stock, and `listed` - the
   admin's own "is this on the website" switch, which is meaningless once a
   product IS on the website, and is the filter below rather than a field. */
function productForSite(product) {
  const { stock, reorder, stockUpdated, listed, ...rest } = forSite(product);
  return rest;
}

/* NOT EVERY ROW IN A COLLECTION IS FOR THE PUBLIC.
 *
 * The admin can now create a product (Products -> Add product, Inventory ->
 * Add stock item), and a product that has just been created has a SKU and
 * almost nothing else: no photo, no description, often no price. The product
 * grid renders whatever data/products.json holds, so without this the act of
 * starting a new product would publish a blank card to the catalogue
 * immediately - on-demand rendering means "immediately" is literal.
 *
 * So a new product arrives with `listed: false` and is invisible to BOTH
 * publishers until someone ticks "Show on the website". Stock, sales and the
 * inventory report still see it, because it is a real product in the business
 * sense - it is only the website that is waiting.
 *
 * `listed !== false`, not `listed === true`: the six products that existed
 * before this field did carry no `listed` at all, and they are listed. A new
 * field must never retroactively unpublish the catalogue. */
function isPublishable(name, doc) {
  if (name !== 'products') return true;
  return !!doc && doc.listed !== false;
}

/* THE WHOLE JOB FOR ONE COLLECTION: drop what is not public, strip Mongo's
   fields, then project. Both publishers call this rather than mapping the
   projection themselves - the filter is the half that is easy to forget, and
   forgetting it in one of the two is exactly the drift the comment at the top
   of this file is about. */
function publishedList(name, rows) {
  const project = PUBLISHABLE[name];
  if (!project) throw new Error('Not a publishable collection: ' + name);
  return (Array.isArray(rows) ? rows : [])
    .filter(doc => isPublishable(name, doc))
    .map(doc => project(stripId(doc)));
}

/* The collections a publisher may read, and the projection each one takes.
   Anything not named here is not publishable - the list is the allow-list,
   so a collection added later is private until someone decides otherwise. */
const PUBLISHABLE = {
  products: productForSite,
  cases: forSite,
  faq: forSite
};

module.exports = { stripId, forSite, pageForSite, productForSite,
                   isPublishable, publishedList, PUBLISHABLE };
