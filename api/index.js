/* The admin API as a Vercel serverless function. P11-T1.
 *
 * WHAT THIS FILE IS. `server/index.js` exports the Express app and only calls
 * `app.listen()` when it is the process being run (`require.main === module`),
 * so the same app serves `npm run dev` locally and this function in
 * production. There is no second implementation and no build step - the thing
 * under test is the thing deployed.
 *
 * WHAT VERCEL DOES NOT RUN. Locally, startup happens once in that listen
 * block: create the indexes, then ensure the super admin exists. A serverless
 * function has no startup - it has cold starts, many of them, concurrently -
 * so that work has to happen on the request path instead. `ready` below does
 * it once per instance and caches the PROMISE, not the result, so ten requests
 * arriving together on a cold instance wait on one run rather than starting
 * ten.
 *
 * Both operations are idempotent by design: `createIndex` on an existing index
 * is a no-op, and `ensureSuperAdmin` creates the account only when it is
 * missing. Repeating them per cold start costs a few milliseconds and removes
 * a whole class of "works locally, not deployed".
 *
 * ROUTING. `vercel.json` rewrites every /api/* path here EXCEPT /api/chat.js,
 * which Vercel's filesystem routing serves from its own function. The chat is
 * kept separate on purpose: it reads data/ and never touches MongoDB, so it
 * stays up when the database does not, which is the whole reason it could ship
 * before Phase 11.
 */
const app = require('../server/index.js');
const { connect, ensureAuthIndexes, ensureSalesIndexes, ensurePageIndexes } = require('../server/db');

let ready = null;

function ensureReady() {
  /* Cache the promise, not the result: concurrent cold requests share one
     run. A failure clears the cache so the next request retries rather than
     inheriting a rejected promise forever. */
  if (!ready) {
    ready = (async () => {
      const db = await connect();
      await ensureAuthIndexes(db);
      await ensureSalesIndexes(db);
      await ensurePageIndexes(db);
      if (typeof app.ensureSuperAdmin === 'function') await app.ensureSuperAdmin(db);
      return db;
    })().catch(err => { ready = null; throw err; });
  }
  return ready;
}

module.exports = async (req, res) => {
  try {
    await ensureReady();
  } catch (err) {
    /* Say the database is unreachable rather than letting 30 different routes
       each fail in their own way. The admin shows one clear message and the
       PUBLIC SITE is unaffected either way - it is static files on GitHub
       Pages and does not call this API (hard rule 1). */
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      error: 'The database is not reachable right now. Your live site is unaffected.'
    }));
  }
  return app(req, res);
};
