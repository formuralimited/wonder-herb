/* P12-T5 - Publish, as an API.
 *
 * WHAT THIS DOES NOT DO: publish. It cannot. `npm run publish` performs 17
 * filesystem writes and this runs on Vercel, where the filesystem is
 * read-only; and committing would mean a public web service holding push
 * credentials and racing other instances onto one branch, which the plan
 * rejected (BUILD_TASKS, P12-T5).
 *
 * So this REQUESTS a publish: it checks the permission, records who asked,
 * and fires a repository_dispatch at .github/workflows/publish.yml, which has
 * a checkout, a writable disk and a token already scoped to the repository.
 * The gates run there, and NOTHING IS COMMITTED unless they pass - which is
 * what lets the admin say "your live site has not changed" and mean it.
 *
 * THE CONSEQUENCE, and the admin must not pretend otherwise: publishing is
 * ASYNCHRONOUS. The button starts a job that takes a couple of minutes. It
 * cannot report "the Products page lost its FAQ information for Google" in
 * its own response, because at the moment it answers, nothing has been
 * checked yet. The admin polls GET /api/publish/state.
 */
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { COLLECTIONS, AUTH_COLLECTIONS, PAGE_COLLECTIONS } = require('./db');

/* The collection is its own thing, not in COLLECTIONS: that map drives
   /api/cms and `npm run export`, and a publish log is neither site content
   nor something a visitor should ever read. */
const PUBLISHES = 'publishes';

const REPO = process.env.GITHUB_REPO || '';         /* "owner/name" */
const TOKEN = process.env.GITHUB_TOKEN || '';

const configured = () => Boolean(REPO && TOKEN);

/* Which collections hold editable content, and therefore whose `updatedAt`
   means "someone changed something since the last publish". `movements` and
   `activity` are logs, not content - a stock movement changes `products`,
   which is what gets counted. */
const CONTENT = ['products', 'cases', 'faq'];

async function lastPublish(db) {
  const docs = await db.collection(PUBLISHES)
    .find({}).sort({ at: -1 }).limit(1).toArray();
  return docs[0] || null;
}

/* Everything edited since the last publish SUCCEEDED. Counted per collection
   so the admin can say what is waiting, not just how much. */
async function unpublished(db, since) {
  const out = [];
  const when = since ? { $gt: since } : { $exists: true };

  for (const name of CONTENT) {
    const n = await db.collection(COLLECTIONS[name]).countDocuments({ updatedAt: when });
    if (n) out.push({ what: name, count: n });
  }
  const homepage = await db.collection('homepage').countDocuments({ updatedAt: when });
  if (homepage) out.push({ what: 'homepage', count: homepage });

  /* Page trees are the ones most likely to be mid-edit, and the ones worth
     naming individually - "3 pages" is less useful than which three. */
  const pages = await db.collection(PAGE_COLLECTIONS.pages)
    .find({ updatedAt: when }, { projection: { slug: 1, updatedAt: 1, updatedBy: 1, _id: 0 } })
    .sort({ updatedAt: -1 }).toArray();
  if (pages.length) out.push({ what: 'pages', count: pages.length, slugs: pages.map(p => p.slug) });

  return out;
}

async function state(db) {
  const last = await lastPublish(db);
  const since = last && last.ok ? last.at : null;
  const waiting = await unpublished(db, since);
  return {
    configured: configured(),
    lastPublish: last ? {
      at: last.at, by: last.by, ok: last.ok, status: last.status || null
    } : null,
    unpublishedChanges: waiting.reduce((n, w) => n + w.count, 0),
    waiting: waiting
  };
}


/* ------------------------------------------------------------ local publish
   WHY THIS EXISTS AND WHEN IT RUNS.

   Hosted, the API cannot publish: Vercel's filesystem is read-only and
   `npm run publish` performs 17 writes, so the button delegates to GitHub
   Actions. On a developer's machine none of that is true - the checkout is
   right there and writable - so running the real pipeline directly is both
   possible and far more useful: you can watch an edit become a rendered page
   without first arranging a token.

   It runs ONLY when there is no GitHub configuration AND the repository is
   writable. The moment GITHUB_TOKEN is set, the GitHub path wins, so this
   cannot quietly become the production path.

   WHAT IT DOES NOT DO: commit, push or deploy. Exactly like the CLI, which has
   no `git` call in it. It rebuilds the files and runs the gates; the live site
   changes only when a human pushes. That boundary is the project's rule, and
   making a button that bypasses it is the one thing this must not do. */
const ROOT = path.join(__dirname, '..');

function canPublishLocally() {
  /* AN EXPLICIT OPT-IN, not a thing that happens because the disk is
     writable. Running the whole publish pipeline from a web request is a
     developer convenience; left automatic it also fired inside the test
     suite, which spent a minute building the site from fixture data and then
     reported a confusing SEO failure instead of the "not configured" the test
     was asking about. A convenience nobody switched on is a surprise.
     `npm run dev:live` sets it. */
  if (process.env.ALLOW_LOCAL_PUBLISH !== '1') return false;
  if (configured()) return false;                 /* GitHub wins when present */
  try { fs.accessSync(path.join(ROOT, 'data'), fs.constants.W_OK); return true; }
  catch (e) { return false; }
}

/* One at a time, process-wide. The CLI assumes it is alone - two exports
   writing data/ at once would interleave - and a button makes a second run a
   single click away. */
let running = null;

function runLocalPublish() {
  if (running) return running;
  running = new Promise(resolve => {
    const out = [];
    const child = spawn(process.execPath, ['scripts/publish.js'],
      { cwd: ROOT, env: process.env });
    child.stdout.on('data', d => out.push(String(d)));
    child.stderr.on('data', d => out.push(String(d)));
    child.on('close', code => {
      running = null;
      resolve({ code, log: out.join('') });
    });
    child.on('error', err => { running = null; resolve({ code: -1, log: err.message }); });
  });
  return running;
}

/* The gate output, turned into the sentence the design asks for. The pipeline
   names the stage it stopped at; test:seo is the one a non-technical reader
   needs explained, because "SEO gate" means nothing to them. */
function explain(log) {
  const stage = (log.match(/PUBLISH STOPPED at stage \d+(?: of \d+)?: ([\w:]+)/) || [])[1];
  if (stage === 'test:seo') {
    return 'A page lost information that search engines need, so nothing was published. ' +
           'Your live site has not changed.';
  }
  if (stage === 'test:data') {
    return 'A private detail would have been published, so nothing was published. ' +
           'Your live site has not changed.';
  }
  if (stage) {
    return 'Publishing stopped at "' + stage + '". Your live site has not changed.';
  }
  return 'Publishing failed. Your live site has not changed.';
}

/* Ask GitHub to run the workflow. Returns what happened, never throws at the
   route - a failure to REQUEST a publish is not a failure to publish, and the
   two must read differently in the admin. */
async function request(db, actor) {
  const entry = {
    at: new Date(),
    by: actor.user.email,
    ok: false,
    status: 'requested'
  };

  /* Local development: run the real pipeline instead of refusing. */
  if (canPublishLocally()) {
    const r = await runLocalPublish();
    entry.ok = r.code === 0;
    entry.status = r.code === 0 ? 'built-locally' : 'failed-locally';
    entry.where = 'local';
    if (r.code !== 0) entry.error = explain(r.log);
    await db.collection(PUBLISHES).insertOne(entry);

    if (r.code !== 0) {
      return { ok: false, code: 422, body: { error: entry.error } };
    }
    await db.collection(COLLECTIONS.activity).insertOne({
      at: new Date().toISOString(), module: 'publish',
      text: 'Published locally (files rebuilt, not deployed)',
      by: actor.user.email, pos: -Date.now(), updatedAt: new Date()
    }).catch(() => {});
    return { ok: true, code: 200, body: {
      success: true, status: 'built-locally',
      message: 'Pages rebuilt and every check passed. Refresh your local site to see them. ' +
               'The public website is unchanged until someone pushes the change.'
    } };
  }

  if (!configured()) {
    entry.status = 'not-configured';
    entry.error = 'GITHUB_REPO and GITHUB_TOKEN are not set, so there is nothing to ask.';
    await db.collection(PUBLISHES).insertOne(entry);
    return { ok: false, code: 503, body: {
      error: 'Publishing is not switched on yet. The site can still be published by hand.',
      detail: entry.error
    } };
  }

  let res, text;
  try {
    res = await fetch('https://api.github.com/repos/' + REPO + '/dispatches', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
        /* A generic client name on purpose: this is an outbound request to a
           third party and it carries no more about the project than it must. */
        'User-Agent': 'wonder-herb-admin'
      },
      body: JSON.stringify({
        event_type: 'publish',
        client_payload: { by: actor.user.email }
      })
    });
    text = res.ok ? '' : (await res.text().catch(() => '')).slice(0, 300);
  } catch (err) {
    entry.status = 'unreachable';
    entry.error = err.message;
    await db.collection(PUBLISHES).insertOne(entry);
    return { ok: false, code: 502, body: {
      error: 'Could not reach GitHub to start the publish. Your live site has not changed.'
    } };
  }

  /* 204 is success for this endpoint - GitHub accepts the dispatch and
     returns no body. Anything else means the job was never started. */
  if (res.status !== 204) {
    entry.status = 'refused-' + res.status;
    entry.error = text;
    await db.collection(PUBLISHES).insertOne(entry);
    return { ok: false, code: 502, body: {
      error: 'GitHub refused to start the publish (' + res.status + '). ' +
             'Your live site has not changed.'
    } };
  }

  entry.status = 'started';
  entry.ok = true;
  await db.collection(PUBLISHES).insertOne(entry);

  /* The activity trail the dashboard shows. */
  await db.collection(COLLECTIONS.activity).insertOne({
    at: new Date().toISOString(),
    module: 'publish',
    text: 'Publish requested',
    by: actor.user.email,
    pos: -Date.now(),
    updatedAt: new Date()
  }).catch(() => {});

  return { ok: true, code: 202, body: {
    success: true,
    status: 'started',
    message: 'Publishing. The site updates in a minute or two, once every page ' +
             'has passed its checks. If a check fails nothing is published and ' +
             'your live site stays exactly as it is.'
  } };
}

module.exports = { PUBLISHES, state, request, configured, unpublished, lastPublish,
                   canPublishLocally, explain };
