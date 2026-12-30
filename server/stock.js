/* One stock movement, applied atomically.
 *
 * Used by the Inventory screen's "Adjust" and by invoices, so a sale entered
 * on the Sales screen lowers the shelf count through exactly the same path.
 */
const { COLLECTIONS, normalise } = require('./db');

/* The new stock is computed by MongoDB inside a single update, not read into
   Node and written back - otherwise two sales landing at the same moment each
   read the same figure and one of them is lost.

   Returns null when there is no product with that SKU. */
/* THE THREE THINGS A MOVEMENT CAN BE, named once.
 *
 * `else` used to mean "take it off the shelf", so ANY word that was not
 * 'correction' or 'receive' silently subtracted. The Inventory screen's
 * "+ in" button sent 'restock' - a word nothing here has ever understood -
 * and so the button labelled "in" took stock OUT, by exactly the amount the
 * person typed, reporting success. Nothing failed, nothing logged, and the
 * ledger recorded the movement under its own wrong name.
 *
 * An unknown type is now refused rather than guessed at. That is the whole
 * lesson of findings 12 and 23 applied to a write: a default that quietly
 * does SOMETHING is worse than one that stops, because the damage is silent
 * and in the opposite direction from the one intended. */
const MOVEMENTS = {
  receive:    'in',      // stock arrived
  restock:    'in',      // the admin's word for the same thing
  correction: 'set',     // a recount: the number IS this
  sale:       'out',     // sold
  waste:      'out',     // damaged, expired, written off
  return:     'in'       // came back
};

function movementDirection(type) {
  return MOVEMENTS[String(type || '').toLowerCase()] || null;
}

async function applyMovement(db, opts) {
  const sku = String(opts.sku || '');
  const type = String(opts.type || 'correction');
  const qty = Math.max(0, parseInt(opts.qty, 10) || 0);
  const note = String(opts.note || '').trim();

  const dir = movementDirection(type);
  if (!dir) {
    const err = new Error('Unknown stock movement "' + type + '". Use one of: ' +
      Object.keys(MOVEMENTS).join(', ') + '.');
    err.status = 400;
    throw err;
  }

  const current = { $ifNull: ['$stock', 0] };
  let nextStock;
  if (dir === 'set') nextStock = { $literal: qty };
  else if (dir === 'in') nextStock = { $add: [current, qty] };
  else nextStock = { $max: [0, { $subtract: [current, qty] }] };   // never negative

  // A pre-order product is meant to sell with an empty shelf, so it keeps
  // that status; anything else follows the count.
  const wasPreorder = { $regexMatch: { input: { $ifNull: ['$status', ''] }, regex: '^pre', options: 'i' } };

  const updated = await db.collection(COLLECTIONS.products).findOneAndUpdate(
    { sku: sku },
    [
      { $set: { _wasPre: wasPreorder, stock: nextStock } },
      { $set: {
          status: { $cond: ['$_wasPre', 'Pre-order',
            { $cond: [{ $lte: ['$stock', 0] }, 'Out of Stock', 'In Stock'] }] },
          stockUpdated: new Date().toISOString().slice(0, 10)
      } },
      { $unset: '_wasPre' }
    ],
    { returnDocument: 'before' }
  );

  const product = updated && updated.value !== undefined ? updated.value : updated;
  if (!product) return null;

  // `product` is the document the update was applied to, so recomputing the
  // result from it gives exactly what was stored.
  const before = parseInt(product.stock, 10) || 0;
  let after;
  if (dir === 'set') after = qty;
  else if (dir === 'in') after = before + qty;
  else after = Math.max(0, before - qty);
  const status = /^pre/i.test(product.status || '')
    ? 'Pre-order'
    : (after <= 0 ? 'Out of Stock' : 'In Stock');

  const movement = {
    at: (opts.at instanceof Date ? opts.at : new Date()).toISOString(),
    by: String(opts.by || ''),
    sku: sku,
    title: product.title || '',
    type: type,
    delta: after - before,
    after: after,
    note: note
  };
  if (opts.ref) movement.ref = String(opts.ref);
  await db.collection(COLLECTIONS.movements).insertOne(
    Object.assign(normalise('movements', movement), { pos: -Date.now(), updatedAt: new Date() }));

  return { product: product, before: before, after: after, status: status, movement: movement };
}

/* Whether a product's stock is being counted at all. Untracked products are
   left alone by invoices: there is no figure to lower. */
async function isTracked(db, sku) {
  const p = await db.collection(COLLECTIONS.products).findOne({ sku: sku }, { projection: { stock: 1 } });
  return !!p && p.stock !== undefined && p.stock !== null && p.stock !== '';
}

module.exports = { applyMovement, isTracked, movementDirection, MOVEMENTS };
