/* One shared MongoDB connection for the API and the CLI scripts. */
const { MongoClient } = require('mongodb');

const URL = process.env.MONGO_URL || 'mongodb://127.0.0.1:27017';
const DB_NAME = process.env.MONGO_DB || 'wonderherb';

let client;
let db;

async function connect() {
  if (db) return db;
  /* 3 seconds was right while MongoDB ran on the same machine. Hosted
     (P11-T1) every connection is an internet round trip plus an SRV lookup
     and a TLS handshake, and a serverless cold start pays all three at once -
     so 3s turns an ordinary slow moment into a failed request. 10s is still
     short enough that a genuinely unreachable database fails fast rather than
     hanging the admin.

     maxPoolSize is small on purpose: Atlas's free M0 tier allows 500
     connections in total, and every warm serverless instance keeps its own
     pool. A default pool of 100 per instance would exhaust the cluster with
     five instances awake. */
  client = new MongoClient(URL, {
    serverSelectionTimeoutMS: 10000,
    maxPoolSize: 10
  });
  await client.connect();
  db = client.db(DB_NAME);
  return db;
}

async function close() {
  if (client) await client.close();
  client = null;
  db = null;
}

/* The admin edits whole lists, so each module is stored as one document per
   item in its own collection, ordered by `pos` to keep the editor's order. */
const COLLECTIONS = {
  cases: 'cases',
  products: 'products',
  faq: 'faq',
  movements: 'movements',
  activity: 'activity'
};

/* Accounts are deliberately NOT in COLLECTIONS: that map is what /api/cms will
   hand to a browser and what `npm run export` writes into data/. Password
   hashes and sessions must never travel either route. */
const AUTH_COLLECTIONS = {
  users: 'users',
  sessions: 'sessions',
  /* Login failure counters (P11-T3). Shared by every instance and expired by
     MongoDB itself, because an in-memory throttle is no throttle once the API
     is hosted on more than one process. Holds an email and a count - no
     passwords, no hashes - and is never exported. */
  loginFailures: 'loginFailures'
};

/* Sales records: customers (with their negotiated prices) and invoices.
   Also outside COLLECTIONS - names and phone numbers are not site content
   and must never be exported into the public repository. */
const SALES_COLLECTIONS = {
  customers: 'customers',
  invoices: 'invoices'
};

/* Page layouts stored as data: one document per page, addressed by slug.
   Deliberately NOT in COLLECTIONS. That map drives the generic list routes -
   every module in it is read and written as one ordered list, and it is what
   /api/cms and /api/health enumerate. A page tree is a single document fetched
   by slug, so it gets its own map and its own routes, the same way auth and
   sales do. Unlike those two it IS public content and does get exported. */
const PAGE_COLLECTIONS = {
  pages: 'pages'
};

/* Numbers stored as numbers, text as text — so the database can be queried and
   sorted properly instead of holding everything as strings.
   `price` stays the "3800.00" string the site's markup already renders. */
function normalise(name, item) {
  const doc = Object.assign({}, item);
  const int = v => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = parseInt(v, 10);
    return isNaN(n) ? undefined : n;
  };

  if (name === 'products') {
    ['id', 'stock', 'reorder'].forEach(k => {
      const n = int(doc[k]);
      if (n === undefined) delete doc[k]; else doc[k] = n;
    });
    if (doc.price !== undefined) doc.price = String(doc.price);
    ['images', 'testimonies', 'papers', 'articles'].forEach(k => {
      if (doc[k] !== undefined && !Array.isArray(doc[k])) delete doc[k];
    });
  }
  if (name === 'faq') {
    const n = int(doc.id);
    if (n === undefined) delete doc.id; else doc.id = n;
  }
  if (name === 'movements') {
    ['delta', 'after'].forEach(k => {
      const n = int(doc[k]);
      if (n === undefined) delete doc[k]; else doc[k] = n;
    });
  }
  return doc;
}

async function ensureIndexes(db) {
  await db.collection(COLLECTIONS.products).createIndex({ sku: 1 });
  await db.collection(COLLECTIONS.products).createIndex({ status: 1 });
  await db.collection(COLLECTIONS.faq).createIndex({ cat: 1 });
  await db.collection(COLLECTIONS.movements).createIndex({ at: -1 });
  await db.collection(COLLECTIONS.movements).createIndex({ sku: 1 });
  await db.collection(COLLECTIONS.activity).createIndex({ at: -1 });
}

/* One account per email address, and MongoDB itself expires stale sessions. */
async function ensureAuthIndexes(db) {
  await db.collection(AUTH_COLLECTIONS.users).createIndex({ email: 1 }, { unique: true });
  await db.collection(AUTH_COLLECTIONS.users).createIndex({ role: 1 });
  await db.collection(AUTH_COLLECTIONS.sessions).createIndex({ userId: 1 });
  await db.collection(AUTH_COLLECTIONS.sessions)
    .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  /* MongoDB deletes a stale lockout on its own, so nothing has to remember to
     sweep and a forgotten sweep cannot lock someone out for good. */
  await db.collection(AUTH_COLLECTIONS.loginFailures)
    .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
}

async function ensureSalesIndexes(db) {
  await db.collection(SALES_COLLECTIONS.invoices).createIndex({ number: 1 }, { unique: true });
  await db.collection(SALES_COLLECTIONS.invoices).createIndex({ date: 1 });
  await db.collection(SALES_COLLECTIONS.invoices).createIndex({ customerId: 1 });
  await db.collection(SALES_COLLECTIONS.customers).createIndex({ name: 1 });
}

/* One tree per page. */
async function ensurePageIndexes(db) {
  await db.collection(PAGE_COLLECTIONS.pages).createIndex({ slug: 1 }, { unique: true });
}

module.exports = { connect, close, COLLECTIONS, AUTH_COLLECTIONS, SALES_COLLECTIONS,
                   PAGE_COLLECTIONS, normalise,
                   ensureSalesIndexes, ensurePageIndexes,
                   ensureIndexes, ensureAuthIndexes, URL, DB_NAME };
