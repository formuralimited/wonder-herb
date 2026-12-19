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

/* A product additionally loses everything about stock. */
function productForSite(product) {
  const { stock, reorder, stockUpdated, ...rest } = forSite(product);
  return rest;
}

/* The collections a publisher may read, and the projection each one takes.
   Anything not named here is not publishable - the list is the allow-list,
   so a collection added later is private until someone decides otherwise. */
const PUBLISHABLE = {
  products: productForSite,
  cases: forSite,
  faq: forSite
};

module.exports = { stripId, forSite, pageForSite, productForSite, PUBLISHABLE };
