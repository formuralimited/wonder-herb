/* The editor's talk to the existing Express API. No new endpoints for loading
 * or saving, and no new auth path.
 *
 *   GET  /api/pages            list the page trees            (open, like the rest of the content API)
 *   GET  /api/pages/:slug      load one tree                  (open)
 *   PUT  /api/pages/:slug      save one tree                  (requireAdmin - already gated, P2-T1)
 *   POST /api/auth/login       sign in                        (the admin's own login route)
 *   POST /api/preview          render a draft, publish-path   (requireAdmin, P8-T2)
 *
 * The token is a Bearer token in the Authorization header, exactly as
 * admin/index.html does it (admin/index.html:1370), stored under the same
 * `wh_admin_token` key.
 *
 * ONE THING WORTH KNOWING: the editor runs on its own origin (Vite, :5173)
 * while the admin is served from the API's origin (:4000). localStorage is
 * per-origin, so the editor cannot borrow the admin's existing session - it
 * signs in through the SAME endpoint and stores the SAME kind of token, but it
 * has to do it once for itself. That is a browser rule, not a second auth
 * system: there is still one users collection, one sessions collection and one
 * `requireAdmin`.
 */
/* WHERE THE API IS.
 *
 * Built and served from /admin/ on the API's own origin, so the correct base
 * is the EMPTY STRING - a same-origin relative call. Hard-coding the
 * production URL would mean the admin on a preview deployment wrote to
 * production, and would need editing for every new domain.
 *
 * `??` and not `||`, deliberately: '' is falsy, so `||` would fall through to
 * localhost:4000 and the deployed admin would call a machine that is not
 * there - silently, in the browser, with the login simply never answering. */
const API_BASE = import.meta.env.VITE_API_BASE ??
  (import.meta.env.DEV ? 'http://localhost:4000' : '');
const TOKEN_KEY = 'wh_admin_token';                 // the same key admin/index.html uses

export const apiBase = () => API_BASE;

export function token() {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
}
export function setToken(t) {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) {}
}

async function call(path, method, body, extraHeaders) {
  const t = token();
  const res = await fetch(API_BASE + path, {
    method: method || 'GET',
    headers: Object.assign({ 'Content-Type': 'application/json' },
                           t ? { Authorization: 'Bearer ' + t } : {},
                           extraHeaders || {}),
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || ('Request failed (' + res.status + ')'));
    err.status = res.status;
    throw err;
  }
  return data;
}

export const login = (email, password) =>
  call('/api/auth/login', 'POST', { email, password });

export const listPages  = () => call('/api/pages');
export const loadPage   = slug => call('/api/pages/' + encodeURIComponent(slug));
/* Saving sends the version this tree was loaded at, as If-Match. The server
   puts that value in the FILTER of its replace, so a save built on a stale
   read matches nothing and comes back 409 instead of silently destroying
   whoever saved in between (P12-T5 item 1).

   `tree.updatedAt` is what GET handed us. A tree with none is a page being
   created, and the server needs no precondition for that. */
export const savePage = (slug, tree) =>
  call('/api/pages/' + encodeURIComponent(slug), 'PUT', tree,
       tree && tree.updatedAt ? { 'If-Match': '"' + new Date(tree.updatedAt).toISOString() + '"' } : {});

/* A 409 from savePage carries `conflict: 'stale'` and who changed it. The
   caller must offer a reload rather than retrying - retrying a stale write is
   the data loss, not the fix. */
export const isConflict = err => err && (err.status === 409 || err.status === 428);

/* Content for the data-backed sections, in the shape a section's
   `source: 'products.json'` resolves against - the same shape
   renderer/render.js loadData() builds. Served by the existing content API,
   with the committed files as the fallback when the API is down, which is the
   behaviour the whole project rests on (CLAUDE.md hard rule 1). */
export async function loadContent() {
  /* One call to the existing content route. NOTE the shape: the API speaks
     /api/cms?type=…, NOT /api/products - getting that wrong is silent, because
     a failed fetch just leaves the list empty and the product grid renders as
     an empty box rather than an error. */
  try {
    const all = await call('/api/cms');
    return all && typeof all === 'object' ? all : {};
  } catch (e) {
    // API down: the committed files, same fallback the admin and the site use
    const out = {};
    await Promise.all(['products', 'cases', 'faq'].map(async n => {
      try { out[n] = await (await fetch(API_BASE + '/data/' + n + '.json')).json(); }
      catch (e2) { out[n] = []; }
    }));
    return out;
  }
}

/* Render a draft through the REAL renderer, server-side. See the comment on
   the route in server/index.js for why the preview cannot be done in the
   browser and still be honest. */
export const preview = (slug, tree, lang) =>
  call('/api/preview', 'POST', { slug, tree, lang });

/* ------------------------------------------------------------------ P11-T2
   What the admin screens need beyond page trees. Every one of these is an
   EXISTING route - the connection map in BUILD_TASKS listed the gaps and they
   were closed in the backend first, so nothing here invents an endpoint. */

/* Who am I, and what may I touch. The shell hides nav by this, and the API
   refuses by it independently - hiding is a courtesy, the route is the gate. */
export const me = () => call('/api/auth/me');

/* Content lists. One generic route over the collection registry, which is why
   adding a content module later costs no new endpoint. */
export const listOf  = type => call('/api/cms?type=' + encodeURIComponent(type));
export const saveList = (type, items) =>
  call('/api/cms?type=' + encodeURIComponent(type), 'POST', items);

export const health   = () => call('/api/health');
export const activity = (limit) => call('/api/activity' + (limit ? '?limit=' + limit : ''));

/* Publish. The button does not publish - it asks GitHub Actions to, because
   this API runs on a read-only filesystem and must never hold push
   credentials. See server/publish.js. */
export const publishState = () => call('/api/publish/state');
export const publishNow   = () => call('/api/publish', 'POST', {});

/* ADDING a product is one insert, not a whole-list save, for the same reason
   stock is: two people who each add a product and save the list would each
   send a catalogue that does not contain the other's, and the second save
   would delete the first person's work silently. See POST /api/products.

   The product it creates is NOT on the website yet (`listed: false`), so a
   half-filled new row cannot publish itself - with on-demand rendering there
   is no build to wait behind. */
export const addProduct = body => call('/api/products', 'POST', body);

/* Stock moves one SKU at a time, atomically, so two people adjusting the same
   product cannot overwrite each other the way a whole-list save would. */
export const adjustStock = (sku, body) =>
  call('/api/stock/' + encodeURIComponent(sku) + '/adjust', 'POST', body);

export const customers = () => call('/api/sales/customers');
export const invoices  = () => call('/api/sales/invoices');

export const users = () => call('/api/auth/users');

/* Signing out removes the session server-side, so a copied token is worthless.
   Always succeeds from the caller's point of view - signing out twice is not
   an error worth showing anyone. */
export const logout = () => call('/api/auth/logout', 'POST', {}).catch(() => ({}));

/* The remaining screens (media, translations, publish history, enquiries,
   settings). Read-only or additive - see server/admin.js. */
export const media         = () => call('/api/media');
export const translations  = lang => call('/api/translations?lang=' + encodeURIComponent(lang || 'en'));
export const publishHistory = () => call('/api/publish/history');
export const enquiries     = () => call('/api/enquiries');
export const settings      = () => call('/api/settings');
export const saveSettings  = patch => call('/api/settings', 'PUT', patch);
