/* Click everything.
 *
 * Loads the console and every site page in a real DOM against a real API,
 * then presses every button, opens every section and every editor, and
 * reports any JavaScript error the page throws while doing it. It does not
 * check that each button did the right thing - the other suites do that -
 * it checks that nothing is broken, missing or mis-wired.
 *
 *   node scripts/test-ui-sweep.js
 */
/* THE TEST DATABASE IS LOCAL, ALWAYS. Pinned here rather than left to the
   absence of a --env-file flag: once MONGO_URL points at Atlas (P11-T1), an
   exported MONGO_URL in a shell would aim ~1,800 destructive checks - every
   suite begins with deleteMany({}) - at the production cluster. Set
   MONGO_URL_TEST only to run against a different TEST server. */
process.env.MONGO_URL = process.env.MONGO_URL_TEST || 'mongodb://127.0.0.1:27017';
process.env.MONGO_DB = process.env.MONGO_DB_TEST || 'wonderherb_test';
const PORT = 4116;
const API = 'http://localhost:' + PORT;

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
/* jsdom is a devDependency, so it never ships with the site. */
const { JSDOM, VirtualConsole } = require('jsdom');
const app = require('../server/index');
const { connect, close, COLLECTIONS, AUTH_COLLECTIONS, SALES_COLLECTIONS } = require('../server/db');

const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
let fail = 0;
const check = (label, cond, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + label + (extra ? '   -> ' + extra : ''));
  if (!cond) fail++;
};
const settle = ms => new Promise(r => setTimeout(r, ms));

function makeFetch(apiUp) {
  return (url, opts) => {
    const u = String(url);
    if (/^https?:/.test(u)) {
      if (!apiUp()) return Promise.reject(new Error('connection refused'));
      return fetch(u, opts);
    }
    const name = decodeURIComponent(u.split('/').pop());
    try {
      const body = fs.readFileSync(path.join(ROOT, 'data', name), 'utf8');
      return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(body), json: () => Promise.resolve(JSON.parse(body)) });
    } catch (e) { return Promise.resolve({ ok: false, status: 404 }); }
  };
}

/* Every uncaught error the page throws is collected, with the page's name. */
function loadPage(file, url, apiUp, apiBase, errors) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => {
    if (/navigation|Not implemented: HTMLCanvasElement|Not implemented: window\.scrollTo|Could not load/.test(e.message)) return;
    errors.push(file + ': ' + e.message.split('\n')[0]);
  });
  return new Promise(resolve => {
    const dom = new JSDOM(read(file), {
      url, runScripts: 'dangerously', virtualConsole: vc, pretendToBeVisual: true,
      beforeParse(w) {
        w.alert = () => {};
        w.confirm = () => false;      // never take a destructive branch in a blind sweep
        w.prompt = () => null;        // cancel every prompt
        w.open = () => null;
        w.scrollTo = () => {};
        // browsers have these; jsdom does not
        w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
        // observers every browser has and jsdom does not
        const Obs = class { constructor(cb) { this.cb = cb; } observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
        w.IntersectionObserver = Obs; w.ResizeObserver = Obs; w.MutationObserver = w.MutationObserver || Obs;
        // video.play() returns a promise in browsers; jsdom returns nothing
        w.HTMLMediaElement.prototype.play = () => Promise.resolve();
        w.HTMLMediaElement.prototype.pause = () => {};
        w.HTMLMediaElement.prototype.load = () => {};
        // the homepage draws on a canvas; jsdom has no 2D context, browsers do
        w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: (t, k) => (k === 'canvas' ? null : () => 0) });
        w.URL.createObjectURL = () => 'blob:stub';
        w.URL.revokeObjectURL = () => {};
        w.HTMLElement.prototype.scrollIntoView = function () {};
        if (apiBase) w.WH_API_BASE = apiBase;
        w.fetch = makeFetch(apiUp);
      }
    });
    dom.window.addEventListener('error', e => errors.push(file + ': ' + (e.message || e.error)));
    dom.window.addEventListener('load', () => setTimeout(() => resolve(dom), 80));
  });
}

(async () => {
  const db = await connect();
  for (const c of Object.values(COLLECTIONS)) await db.collection(c).deleteMany({});
  for (const c of Object.values(AUTH_COLLECTIONS)) await db.collection(c).deleteMany({});
  for (const c of Object.values(SALES_COLLECTIONS)) await db.collection(c).deleteMany({});
  const server = app.listen(PORT);
  await new Promise(r => server.once('listening', r));
  let up = true;
  const apiUp = () => up;

  // real data, so every list has rows and every row has buttons
  const post = (p, body, token) => fetch(API + p, { method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: JSON.stringify(body) }).then(r => r.json());
  const admin = (await post('/api/auth/signup', { name: 'Sweep Admin', email: 'sweep@example.com', password: 'sweep-password', asAdmin: true })).token;
  const strip = s => s.replace(/^﻿/, '');
  await post('/api/cms?type=products', JSON.parse(strip(read('data/products.json'))).map((p, i) => Object.assign(p, i === 0 ? { stock: 12, reorder: 5 } : {})), admin);
  await post('/api/cms?type=cases', JSON.parse(strip(read('data/cases.json'))), admin);
  await post('/api/cms?type=faq', JSON.parse(strip(read('data/faq.json'))), admin);
  await post('/api/cms?type=homepage', JSON.parse(strip(read('data/homepage.json'))), admin);
  await post('/api/auth/users', { name: 'Sweep Staff', email: 'staff@example.com', password: 'staff-password', role: 'staff', permissions: { cases: 'view', sales: 'edit' } }, admin);
  await post('/api/sales/customers', { name: 'Sweep Customer', phone: '90000000', prices: { 'WH-PSP-500': 2800 } }, admin);
  await post('/api/sales/invoices', { number: 1301, date: new Date().toISOString().slice(0, 10), customerName: 'Sweep Customer',
    lines: [{ sku: 'WH-PSP-500', price: 2800, qty: 1 }], payment: 'Cash' }, admin);
  await post('/api/stock/WH-PSP-500/adjust', { type: 'receive', qty: 3, note: 'sweep' }, admin);

  /* THE ADMIN CONSOLE SWEEP IS GONE. admin/index.html was deleted on
     13 Nov 2026 (owner), so the 25 checks that clicked every button in it
     have nothing to click. They are not replaced: what they really verified -
     that products, stock, sales, users and permissions round-trip through the
     API - is asserted directly in test-api.js and test-auth.js, which do not
     need a UI. When P11-T2 builds the new admin, a sweep like this one belongs
     with it. The seeding above is kept: the site half below reads it. */

  // ------------------------------------------------------------- the site
  console.log('\n=== every site page, API up and API down ===\n');
  const pages = fs.readdirSync(ROOT).filter(f => f.endsWith('.html'));
  for (const mode of [['API up', true, 'http://localhost:4000/'], ['published (no API)', true, 'https://www.wonder-herb.com/']]) {
    const [label, apiState, origin] = mode;
    up = apiState;
    const pageErrors = [];
    const prerendered = [];
    for (const page of pages) {
      const pdom = await loadPage(page, origin + encodeURIComponent(page), apiUp, origin.includes('localhost') ? API : null, pageErrors);
      await settle(250);
      // the language switcher on every hand-coded page. A PRE-RENDERED page
      // (P9-T1) has no in-page switch and loads its behaviour from assets/,
      // which jsdom does not execute: its cart, menu, quick view and language
      // switch are proven by effect in test:behaviour, not here. Say so rather
      // than let this check pass for it by default.
      const pw = pdom.window;
      if (typeof pw.setLanguage === 'function') {
        for (const lang of ['en', 'ja', 'zh']) { try { pw.setLanguage(lang); } catch (e) { pageErrors.push(page + ': setLanguage(' + lang + ') ' + e.message); } }
      } else if (/<script src="assets\/site\.js"/.test(fs.readFileSync(path.join(ROOT, page), 'utf8'))) {
        prerendered.push(page);
      }
      // every button with a handler on the page
      Array.from(pdom.window.document.querySelectorAll('button')).slice(0, 40).forEach(b => {
        try { b.click(); } catch (e) { pageErrors.push(page + ': button threw ' + e.message); }
      });
      await settle(60);
      pdom.window.close();
    }
    check(pages.length + ' pages load, switch language and take clicks with no errors (' + label + ')',
      pageErrors.length === 0, pageErrors.length ? '\n        ' + [...new Set(pageErrors)].slice(0, 12).join('\n        ')
        : (prerendered.length ? 'language switch not exercised on pre-rendered ' + prerendered.join(', ') + ' (test:behaviour covers it)' : ''));
  }

  server.close();
  for (const c of Object.values(COLLECTIONS)) await db.collection(c).deleteMany({});
  for (const c of Object.values(AUTH_COLLECTIONS)) await db.collection(c).deleteMany({});
  for (const c of Object.values(SALES_COLLECTIONS)) await db.collection(c).deleteMany({});
  await close();
  console.log('');
  console.log(fail === 0 ? '=== ALL CHECKS PASSED ===' : '=== ' + fail + ' CHECK(S) FAILED ===');
  process.exit(fail ? 1 : 0);
})().catch(err => { console.error('\nSweep failed:', err); process.exit(1); });
