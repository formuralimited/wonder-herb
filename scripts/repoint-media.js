/* P10-T5 - repoint every media reference at the bucket we own.
 *
 *   node scripts/repoint-media.js              DRY RUN: report, write nothing
 *   node scripts/repoint-media.js --apply      write to MongoDB
 *
 * WHY THIS WRITES TO MONGODB AND NOT TO data/.
 * The database is the source of truth for anything in a page tree. `npm run
 * export` writes what MongoDB holds and does NOT merge, so an edit made
 * directly to data/pages/*.json is reverted by the next export however long it
 * survives first - that is finding 41, where assets.navActive sat correct in 14
 * files for five weeks and then vanished, which would have shipped six product
 * pages with a dead nav. So the repoint happens here, and data/ is re-derived.
 *
 * WHAT IT DOES NOT TOUCH: data/site.json. That file is NOT export output - it
 * is hand-maintained configuration, read by check-media, test-media,
 * test-behaviour, test-chat and sync-chat-markup, and `export` never writes it.
 * Its eight media references (the seven language-switcher flag icons and the
 * chrome logo) are edited in the file itself. This script reports them as
 * OUTSTANDING rather than silently leaving them, because a repoint that is
 * 97% done and says "done" is the failure mode this whole phase is about.
 *
 * HOW IT WRITES. One $set per changed field path, never a whole-document
 * replace: the store merges and never replaces, so no write path may delete a
 * field its caller was not shown (finding 25). A document with nine media
 * fields and one stale URL gets one $set, not a new document.
 *
 * THE MAPPING IS THE MANIFEST, not a guess. data/media-manifest.json records,
 * per uploaded asset, the `was` URLs it replaces. Nothing is rewritten that the
 * manifest does not claim to have uploaded, so this script cannot invent a URL
 * that is not on the bucket - and check:media then proves every one resolves.
 */
const path = require('path');
const fs = require('fs');
const { MongoClient } = require('mongodb');

const ROOT = path.join(__dirname, '..');
const APPLY = process.argv.includes('--apply');

const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
const site = readJson(path.join(ROOT, 'data/site.json'));
const BASE = (site.media && site.media.base) || '';

if (!BASE) {
  console.log('\n  data/site.json sets no media.base. Set it first - the new URL is');
  console.log('  media.base + the manifest key, so without a base there is nothing to');
  console.log('  point at.\n');
  process.exit(1);
}

let manifest;
try { manifest = readJson(path.join(ROOT, 'data/media-manifest.json')); } catch (e) {
  console.log('\n  No data/media-manifest.json. Run `npm run media:upload` first: the');
  console.log('  manifest is the record of what is actually on the bucket, and it is the');
  console.log('  only thing that makes this rewrite safe.\n');
  process.exit(1);
}

/* old reference -> the URL it becomes. Built from the manifest alone. */
const MAP = new Map();
manifest.forEach(a => a.was.forEach(w => MAP.set(w, BASE + a.key)));

/* Which collections hold page-tree-shaped content. `cases`, `faq` and
   `homepage` are listed deliberately even though they hold no media today: if
   someone adds an image to a case study, this script finds it rather than
   leaving one reference on a host that is about to be cancelled. */
const COLLECTIONS = ['pages', 'products', 'cases', 'faq', 'homepage'];

/* `.sections[1].fields.items[0].image` -> `sections.1.fields.items.0.image` */
const toMongoPath = at => at.replace(/^\./, '').replace(/\[(\d+)\]/g, '.$1');

function changesIn(doc) {
  const out = [];
  const walk = (o, at) => {
    if (typeof o === 'string') {
      if (MAP.has(o)) out.push({ at, from: o, to: MAP.get(o) });
      return;
    }
    if (Array.isArray(o)) return o.forEach((v, i) => walk(v, at + '[' + i + ']'));
    if (o && typeof o === 'object') {
      Object.entries(o).forEach(([k, v]) => { if (k !== '_id') walk(v, at + '.' + k); });
    }
  };
  walk(doc, '');
  return out;
}

/* Every manifest-mapped reference sitting in data/site.json.
 *
 * SCANNED DIRECTLY, NOT INFERRED FROM WHAT THE DATABASE COVERED. The first
 * version of this asked "which manifest ASSETS did the database not account
 * for?", which under-reports whenever one asset is referenced from both places:
 * site.json.chrome.logo and the faq page's seo.image are the SAME image, so the
 * database covering one made the other invisible. That one is the site-wide
 * logo, in the chrome of all 18 pages - it would have stayed hotlinked from
 * Google Drive, on every page, with this script reporting success.
 *
 * The lesson is this phase's own: a check that answers a question ADJACENT to
 * the one you care about agrees with you right up to the moment it matters.
 * Ask about REFERENCES, which is what has to change, not about assets. */
function siteJsonRefs() {
  const out = [];
  const walk = (o, at) => {
    if (typeof o === 'string') { if (MAP.has(o)) out.push({ at, from: o, to: MAP.get(o) }); return; }
    if (Array.isArray(o)) return o.forEach((v, i) => walk(v, at + '[' + i + ']'));
    if (o && typeof o === 'object') Object.entries(o).forEach(([k, v]) => walk(v, at + '.' + k));
  };
  walk(site, '');
  return out;
}

(async () => {
  const client = await MongoClient.connect(process.env.MONGO_URL);
  const db = client.db(process.env.MONGO_DB);

  console.log('\n=== P10-T5 repoint ' + (APPLY ? '(APPLYING)' : '(DRY RUN - nothing is written)') + ' ===\n');
  console.log('        database     ' + process.env.MONGO_DB);
  console.log('        media.base   ' + BASE);
  console.log('        manifest     ' + manifest.length + ' asset(s), ' + MAP.size + ' old reference(s)\n');

  const seen = new Set();
  let docsChanged = 0, fieldsChanged = 0;

  for (const name of COLLECTIONS) {
    const col = db.collection(name);
    const docs = await col.find({}).toArray();
    let colFields = 0;

    for (const doc of docs) {
      const changes = changesIn(doc);
      if (!changes.length) continue;

      const label = doc.slug || doc.sku || doc.id || String(doc._id);
      console.log('  ' + name + '/' + label + '  (' + changes.length + ' field(s))');
      changes.forEach(c => {
        seen.add(c.from);
        const short = c.from.length > 58 ? c.from.slice(0, 55) + '...' : c.from;
        console.log('      ' + toMongoPath(c.at));
        console.log('          ' + short);
        console.log('       -> ' + c.to.slice(BASE.length ? BASE.length - 0 : 0));
      });

      if (APPLY) {
        const $set = {};
        changes.forEach(c => { $set[toMongoPath(c.at)] = c.to; });
        /* NO updatedAt / updatedBy. An earlier version stamped both, which
           looked like good bookkeeping and was a data leak: the page-tree
           export strips those fields, but the PRODUCTS export passes them
           straight through, so `updatedBy` landed in data/products.json - a
           published file in a public repository - and test:data failed on
           "no bookkeeping or identity field". The audit trail for a repoint
           is the commit, not a column in published data. */
        /* $set and nothing else: every field this document holds that is not
           listed here is left exactly as it was. */
        await col.updateOne({ _id: doc._id }, { $set: $set });
      }

      docsChanged++;
      colFields += changes.length;
      fieldsChanged += changes.length;
    }
    if (colFields) console.log('  -- ' + name + ': ' + colFields + ' field(s)\n');
  }

  console.log('  ' + fieldsChanged + ' field(s) across ' + docsChanged + ' document(s)' +
              (APPLY ? ' WRITTEN' : ' would change') + '\n');

  /* ---- data/site.json, which this script deliberately does not write ---- */
  const left = siteJsonRefs();
  if (left.length) {
    console.log('=== ' + left.length + ' reference(s) in data/site.json, NOT written by this script ===\n');
    left.forEach(r => {
      console.log('  site.json' + r.at);
      console.log('      ' + r.from);
      console.log('   -> ' + r.to);   /* MAP already holds the full URL */
    });
    console.log('\n  data/site.json is hand-maintained configuration, not export output, so');
    console.log('  these are edited in the file itself. They ARE outstanding work:');
    console.log('  check:media walks site.json too and fails on each one until it moves.');
    console.log('  chrome.logo and chrome.flags sit in the chrome of EVERY page.\n');
  }

  /* ---- the verification, re-read from the database ---- */
  if (APPLY) {
    console.log('=== verifying, re-read from the database ===\n');
    let stale = 0;
    for (const name of COLLECTIONS) {
      const docs = await db.collection(name).find({}).toArray();
      docs.forEach(doc => {
        changesIn(doc).forEach(c => {
          stale++;
          console.log('  STILL STALE  ' + name + '/' + (doc.slug || doc._id) +
                      ' ' + toMongoPath(c.at) + '  ' + c.from.slice(0, 60));
        });
      });
    }
    if (stale) {
      console.log('\n=== ' + stale + ' reference(s) SURVIVED the rewrite ===\n');
      await client.close();
      process.exit(1);
    }
    console.log('  no reference the manifest claims to replace remains in ' +
                COLLECTIONS.join(', ') + '.\n');
    console.log('  Next: npm run export && npm run sections:build && npm run render,');
    console.log('  then re-diff every page at 1280 and 390, scripts on AND off, then');
    console.log('  npm run check:media.\n');
  } else {
    console.log('  Dry run. Re-run with --apply to write.\n');
  }

  await client.close();
})().catch(e => { console.log('\n  FAILED: ' + e.message + '\n'); process.exit(1); });
