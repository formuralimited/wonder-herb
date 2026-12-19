/* CAN THE DEPLOYED FILES ACTUALLY RUN?
 *
 * .vercelignore is an allow-list, which is the safe direction for a deploy to
 * fail in: a new directory is not published until someone names it. But an
 * allow-list fails in BOTH directions, and the second one is quieter.
 *
 * It happened. Five server modules - admin, gate, live, publish, purge - were
 * added to the API and not to the list, so the deployed function could not
 * require them. /api/health had answered 200 for weeks; after that deploy it
 * answered 500, and the only way anyone found out was by asking it.
 *
 * So this suite builds the deploy set the way Vercel does - Git's own ignore
 * engine over .vercelignore, on a replica tree - and then asks the two
 * questions that matter:
 *
 *   1. Does every file server/index.js requires actually ship?
 *   2. Does every file the RENDERER requires ship, since pages are now
 *      rendered on demand inside that same function?
 *
 * and the one that was already true and must stay true:
 *
 *   3. Is api/cms.js still absent? It is an unauthenticated open write
 *      endpoint from before this rebuild, and Vercel makes every file in
 *      api/ a live URL.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
let fail = 0;
const check = (label, cond, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + label + (extra ? '   -> ' + extra : ''));
  if (!cond) fail++;
};

/* The deploy set, built with the same ignore engine Vercel uses. Empty files
   in a throwaway tree: this is about WHICH paths ship, not their contents. */
function deploySet() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-deploy-'));
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter(Boolean);
  tracked.forEach(f => {
    const full = path.join(tmp, f);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, '');
  });
  fs.copyFileSync(path.join(ROOT, '.vercelignore'), path.join(tmp, '.gitignore'));
  execFileSync('git', ['init', '-q', '.'], { cwd: tmp });
  const shipped = execFileSync('git', ['ls-files', '-o', '--exclude-standard'],
    { cwd: tmp, encoding: 'utf8' })
    .split('\n').filter(f => f && f !== '.gitignore');
  fs.rmSync(tmp, { recursive: true, force: true });
  return new Set(shipped.map(f => f.replace(/\\/g, '/')));
}

/* Every local module a file requires, followed transitively. Static: it reads
   the require() calls rather than loading anything, so a module that needs a
   database or a build artefact is still followed. */
function localDeps(entry, shipped, seen) {
  seen = seen || new Set();
  const rel = entry.replace(/\\/g, '/');
  if (seen.has(rel)) return seen;
  seen.add(rel);

  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) return seen;
  const src = fs.readFileSync(full, 'utf8');

  const re = /require\(\s*'(\.[^']+)'\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    let dep = path.posix.join(path.posix.dirname(rel), m[1]);
    if (!/\.(js|json|cjs)$/.test(dep)) dep += '.js';
    /* renderer/.build/sections.cjs is produced by the build command, not
       committed, so it is not in the deploy set and must not be demanded. */
    if (dep.includes('/.build/')) continue;
    localDeps(dep, shipped, seen);
  }
  return seen;
}

console.log('\n=== what Vercel would deploy ===\n');
const shipped = deploySet();
console.log('        ' + shipped.size + ' file(s)');

console.log('\n=== the API can load everything it requires ===\n');
const apiDeps = [...localDeps('server/index.js', shipped)];
const missingApi = apiDeps.filter(d => !shipped.has(d) && fs.existsSync(path.join(ROOT, d)));
check('every module server/index.js requires is in the deploy set',
      missingApi.length === 0,
      missingApi.length ? 'MISSING: ' + missingApi.join(', ')
                        : apiDeps.length + ' module(s), all shipped');

console.log('\n=== the renderer can load everything it requires ===\n');
const renderDeps = [...localDeps('renderer/render.js', shipped)];
const missingRender = renderDeps.filter(d => !shipped.has(d) && fs.existsSync(path.join(ROOT, d)));
check('every module renderer/render.js requires is in the deploy set',
      missingRender.length === 0,
      missingRender.length ? 'MISSING: ' + missingRender.join(', ')
                           : renderDeps.length + ' module(s), all shipped');

/* The chrome partials are read from disk at render time, by name. */
const chromeFiles = fs.existsSync(path.join(ROOT, 'renderer/chrome'))
  ? fs.readdirSync(path.join(ROOT, 'renderer/chrome')).map(f => 'renderer/chrome/' + f)
  : [];
check('the shared chrome partials ship', chromeFiles.every(f => shipped.has(f)),
      chromeFiles.length + ' partial(s)');

console.log('\n=== what must never ship ===\n');
check('api/cms.js is absent - an unauthenticated open write endpoint',
      !shipped.has('api/cms.js'), 'excluded');
['legacy', 'editor', 'scripts', 'docs', 'node_modules'].forEach(dir => {
  check(dir + '/ is absent',
        ![...shipped].some(f => f.startsWith(dir + '/')), 'excluded');
});
check('no .env file ships', ![...shipped].some(f => /(^|\/)\.env/.test(f)), 'excluded');
check('no spreadsheet ships', ![...shipped].some(f => /\.xlsx$/i.test(f)), 'excluded');

console.log('');
console.log(fail === 0 ? '=== ALL CHECKS PASSED ===' : '=== ' + fail + ' CHECK(S) FAILED ===');
process.exit(fail ? 1 : 0);
