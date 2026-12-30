/* The remaining admin screens' data - the ones the connection map listed as
 * "whole feature" (P11-T2 / P12-T6 / Phase 13).
 *
 * Each of these is READ-ONLY or additive. None of them touches a page tree or
 * the published HTML, which is why they could be built now rather than behind
 * the P12-T4 migration: a screen that only reads cannot regress the site.
 *
 * WHAT IS DELIBERATELY NOT HERE:
 *   - restoring a version. Listing publishes is a read; restoring one means
 *     moving `main` backwards, which is a git operation and belongs with the
 *     publish workflow, not in a web request.
 *   - uploading media. The manifest is readable; writing to the bucket needs
 *     the OSS credentials server-side and a content-type allowlist, which is
 *     Phase 17's upload validation. A picker over what already exists is
 *     useful on its own and risks nothing.
 */
const fs = require('fs');
const path = require('path');
const { COLLECTIONS, PAGE_COLLECTIONS } = require('./db');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');

const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));

/* ------------------------------------------------------------------ media */
/* Phase 10 produced data/media-manifest.json - every asset on the bucket,
   with the bytes, the type and where it came from. That IS the media
   library's index; the design's picker is a view over it. */
function media() {
  let manifest = [];
  try { manifest = readJson(path.join(DATA, 'media-manifest.json')); } catch (e) { manifest = []; }
  let base = '';
  try { base = (readJson(path.join(DATA, 'site.json')).media || {}).base || ''; } catch (e) {}

  return {
    base,
    count: manifest.length,
    bytes: manifest.reduce((n, a) => n + (a.bytes || 0), 0),
    assets: manifest.map(a => ({
      key: a.key,
      url: base + a.key,
      type: a.type,
      bytes: a.bytes,
      /* Where it is used, which is what makes this a library rather than a
         folder: an asset nothing references is a candidate for deletion. */
      usedIn: a.where || [],
      wasAt: (a.was || [])[0] || null
    }))
  };
}

/* ---------------------------------------------------- missing translations */
/* P12-T6. Computed, never stored: the answer is a function of the content, so
   storing it would be a second copy that can disagree with the first.

   A field counts as translatable when it is an object with a `zh` key - that
   is the project's per-language shape. A missing or empty value for the target
   language means the site falls back to Chinese, which is correct behaviour
   and NOT an error; this screen exists to show how much of it is happening. */
async function translations(db, lang) {
  const target = String(lang || 'en');
  const out = [];

  const walk = (node, where, at) => {
    if (!node || typeof node !== 'object') return;
    if (!Array.isArray(node) && typeof node.zh === 'string') {
      const have = typeof node[target] === 'string' && node[target].trim() !== '';
      out.push({ where, at, done: have, zh: node.zh.slice(0, 60) });
      return;
    }
    if (Array.isArray(node)) return node.forEach((v, i) => walk(v, where, at + '[' + i + ']'));
    Object.entries(node).forEach(([k, v]) => {
      if (k === '_id') return;
      walk(v, where, at + '.' + k);
    });
  };

  for (const name of ['products', 'cases', 'faq']) {
    const rows = await db.collection(COLLECTIONS[name]).find({}).toArray();
    rows.forEach((r, i) => walk(r, name, '[' + i + ']'));
  }
  const home = await db.collection('homepage').findOne({ _id: 'homepage' });
  if (home) walk(home, 'homepage', '');

  const pages = await db.collection(PAGE_COLLECTIONS.pages).find({}).toArray();
  pages.forEach(p => walk(p, 'pages/' + p.slug, ''));

  /* Grouped by where, because "41 missing" is a number and "典型病例 is 12 of
     60" is something a person can act on. */
  const byWhere = {};
  out.forEach(f => {
    const g = byWhere[f.where] || (byWhere[f.where] = { where: f.where, total: 0, done: 0, missing: [] });
    g.total++;
    if (f.done) g.done++;
    else if (g.missing.length < 25) g.missing.push({ at: f.at, zh: f.zh });
  });

  const groups = Object.values(byWhere).sort((a, b) =>
    (b.total - b.done) - (a.total - a.done));

  return {
    lang: target,
    total: out.length,
    done: out.filter(f => f.done).length,
    missing: out.filter(f => !f.done).length,
    groups
  };
}

/* -------------------------------------------------------- publish history */
/* P12-T2, the half that is honest today: what was published, by whom, and
   whether it started. Restoring is not here - see the header. */
async function history(db, limit) {
  const n = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
  const rows = await db.collection('publishes')
    .find({}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(n).toArray();
  return rows;
}

/* ------------------------------------------------------------- enquiries */
/* The collection is created on first write. It is NOT in COLLECTIONS, which
   drives /api/cms and `npm run export`: an enquiry is somebody's name and
   message and must never be exported into the public repository - the same
   rule that keeps customers and invoices out (finding 16). */
const crypto = require('crypto');
const ENQUIRIES = 'enquiries';

async function enquiries(db, limit) {
  const n = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
  return db.collection(ENQUIRIES)
    .find({}, { projection: { _id: 0 } }).sort({ at: -1 }).limit(n).toArray();
}

/* WHAT A STRANGER MAY WRITE INTO THIS DATABASE.
 *
 * This is the only route on the site that takes a write from somebody with no
 * account, which makes it the only one where "what if they are not a
 * customer" is the design question rather than an afterthought. Four limits,
 * each for a different abuse:
 *
 *   field caps     a name is 120 characters, a message 2000. Not advice -
 *                  enforced here, before the insert, so a megabyte of text
 *                  cannot be stored however it was sent.
 *   honeypot       a field the form draws off-screen and a person therefore
 *                  never fills in. Anything in it is a bot filling in every
 *                  input it finds. Accepted with a cheerful 200 and thrown
 *                  away: telling a bot it was caught only teaches it.
 *   per-IP rate    five minutes between enquiries from one address. A person
 *                  sending a second genuine enquiry that fast is rare; a
 *                  script is not.
 *   collection cap the oldest are dropped past 2000, so a flood cannot grow
 *                  the database without bound.
 *
 * DELIBERATELY SMALL, and that is a privacy decision rather than laziness: a
 * name, a way to reply, a message. No date of birth, no "describe your
 * condition" - this is a herbal medicine company, finding 26 is what happens
 * when patient detail and a public web page meet, and a field that is not
 * collected cannot leak. The form says so in its own words too.
 */
const ENQUIRY_MAX = 2000;
const ENQUIRY_GAP_MS = 5 * 60 * 1000;
const ENQUIRY_KEEP = 2000;

async function addEnquiry(db, body, meta) {
  const clean = (v, n) => String(v === undefined || v === null ? '' : v)
    .replace(/\s+$/, '').trim().slice(0, n);
  const m = meta || {};

  /* The honeypot. A real visitor cannot type into it - it is off-screen and
     aria-hidden - so anything at all here is automation. It is told the
     enquiry was received, because the alternative is a bot that learns to
     leave the field alone. */
  if (String(body.website || '').trim()) return { ok: true, discarded: true };

  const entry = {
    at: new Date(),
    name: clean(body.name, 120),
    contact: clean(body.contact, 200),
    message: clean(body.message, ENQUIRY_MAX),
    handled: false
  };
  if (!entry.message) return { ok: false, error: 'An enquiry needs a message' };
  if (!entry.contact) {
    return { ok: false, error: 'Please leave a phone number or an email address, or we cannot reply' };
  }

  /* The IP is kept only as a one-way fingerprint, never the address itself:
     it exists to space out requests, and an address stored next to a name and
     a message is personal data this does not need to hold (HK PDPO, and the
     same reasoning as finding 22 - describe, do not store the value). */
  if (m.ip) {
    const who = crypto.createHash('sha256').update('enq:' + m.ip).digest('hex').slice(0, 32);
    const recent = await db.collection(ENQUIRIES)
      .findOne({ from: who, at: { $gt: new Date(Date.now() - ENQUIRY_GAP_MS) } });
    if (recent) {
      return { ok: false, error: 'We already have your message. Please give us a little time to reply before sending another.' };
    }
    entry.from = who;
  }

  await db.collection(ENQUIRIES).insertOne(entry);

  const extra = await db.collection(ENQUIRIES)
    .find({}).sort({ at: -1 }).skip(ENQUIRY_KEEP).project({ _id: 1 }).toArray();
  if (extra.length) {
    await db.collection(ENQUIRIES).deleteMany({ _id: { $in: extra.map(d => d._id) } });
  }
  return { ok: true };
}

/* -------------------------------------------------------------- settings */
/* data/site.json is hand-maintained configuration, NOT export output, and it
   is read by check-media, test-media, test-behaviour, test-chat and
   sync-chat-markup. That makes it safe to edit here - no export will revert
   it (finding 41 is about page trees, which are the opposite case).

   WRITING ONLY WORKS WHERE THE FILESYSTEM IS WRITABLE. On Vercel it is not,
   so the route says so plainly rather than appearing to save. Whether these
   settings move into MongoDB is an open Phase 11 decision; until it is taken,
   this screen is honest about where it can and cannot write. */
const SITE = path.join(DATA, 'site.json');

/* Only these may be edited from a browser. The rest of site.json is the media
   contract and the host declarations, which gates depend on - an admin form is
   not the place to edit the thing that decides whether a deploy is allowed. */
const EDITABLE = ['chromeText', 'chat'];

function settings() {
  const site = readJson(SITE);
  const out = {};
  EDITABLE.forEach(k => { if (site[k] !== undefined) out[k] = site[k]; });
  return { editable: EDITABLE, writable: writable(), values: out };
}

function writable() {
  try { fs.accessSync(SITE, fs.constants.W_OK); return true; } catch (e) { return false; }
}

function saveSettings(patch) {
  if (!writable()) {
    return { ok: false, error:
      'Site settings cannot be saved here: this server has a read-only filesystem. ' +
      'Edit data/site.json and publish.' };
  }
  const site = readJson(SITE);
  let touched = 0;
  EDITABLE.forEach(k => {
    if (patch && patch[k] !== undefined) { site[k] = patch[k]; touched++; }
  });
  if (!touched) return { ok: false, error: 'Nothing editable was sent' };
  fs.writeFileSync(SITE, JSON.stringify(site, null, 2) + '\n');
  return { ok: true, touched };
}

module.exports = { media, translations, history, enquiries, addEnquiry,
                   settings, saveSettings, ENQUIRIES, ENQUIRY_MAX };
