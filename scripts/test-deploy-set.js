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
  /* -z, like the ls-files above it. WITHOUT it git applies core.quotepath and
     hands back "\350\263\274\347\211\251\350\273\212.html" for a CJK name - so every
     path on this site that is not ASCII arrived here escaped, and any
     assertion naming one could only ever fail. Most of this site's pages have
     CJK names: the gate was blind to them until a check finally named one. */
  const shipped = execFileSync('git', ['ls-files', '-o', '--exclude-standard', '-z'],
    { cwd: tmp, encoding: 'utf8' })
    .split('\0').filter(f => f && f !== '.gitignore');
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
['legacy', 'scripts', 'docs', 'node_modules'].forEach(dir => {
  check(dir + '/ is absent',
        ![...shipped].some(f => f.startsWith(dir + '/')), 'excluded');
});

/* editor/ WAS on the list above and came off it deliberately (21 Dec 2026,
   owner): the admin is compiled by the build command, so its source has to be
   present for `npm run editor:build` to run. What reaches a browser is the
   compiled editor/dist, served from public/admin/.
 
   The protection the old assertion gave was never really "editor/ is absent" -
   it was "nothing secret is published". So that is what is asserted now,
   against the files themselves rather than their directory name. The admin
   holds no credential by design: it authenticates through /api/auth/login
   like any client and keeps its token in the browser. These checks are what
   stops that drifting. */
const editorFiles = [...shipped].filter(f => f.startsWith('editor/'));
check('editor/ ships, because the build command compiles the admin from it',
      editorFiles.length > 0, editorFiles.length + ' file(s)');
check('editor/ carries no built output - the build makes it, git does not',
      !editorFiles.some(f => f.startsWith('editor/dist/')), 'no editor/dist/');

/* Readable as source on the deployment, so scanned as published text. */
const SECRET_SHAPES = [
  [/mongodb(\+srv)?:\/\//i, 'a database connection string'],
  [/\bsk-[A-Za-z0-9_-]{16,}/, 'an API key'],
  [/VERCEL_TOKEN\s*[:=]\s*['\"][^'\"]+/, 'a Vercel token'],
  [/SUPER_ADMIN_PASSWORD\s*[:=]\s*['\"][^'\"]+/, 'the super-admin password']
];
const leaks = [];
for (const f of editorFiles) {
  let text = '';
  try { text = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { continue; }
  for (const [re, what] of SECRET_SHAPES) {
    if (re.test(text)) leaks.push(f + ' (' + what + ')');
  }
}
check('no credential is published in the admin source',
      leaks.length === 0, leaks.length ? 'LEAKED: ' + leaks.join(', ')
                                       : editorFiles.length + ' file(s) scanned');

/* The deployed admin must call its OWN origin. Hard-coded to localhost:4000 it
   would point every visitor at their own machine - which is what it did until
   this deploy, in api.js and in the View site button. */
const localhostRefs = editorFiles.filter(f => {
  if (!/\.(js|jsx|mjs|html)$/.test(f)) return false;
  let t = ''; try { t = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { return false; }
  /* A reference guarded by import.meta.env.DEV is the development branch and
     is correct; a bare one is an address baked into the shipped admin. */
  return /localhost:\d+/.test(t) && !/import\.meta\.env\.DEV/.test(t);
});
check('no bare localhost address in the shipped admin',
      localhostRefs.length === 0,
      localhostRefs.length ? 'FOUND IN: ' + localhostRefs.join(', ') : 'same-origin');
/* WHAT A CRAWLER ASKS FOR BY NAME. All three were tracked in git and missing
   from the allow-list, so all three answered 404 on the live site - including
   sitemap.xml, the file whose entire job is to tell Google which URLs exist. */
['robots.txt', 'sitemap.xml', 'llms.txt'].forEach(f => {
  check(f + ' ships - a crawler asks for it by name', shipped.has(f), 'included');
});

/* THE THREE HAND-CODED PAGES, which the nav links to on every page. */
['product.html', '\u8cfc\u7269\u8eca.html', 'account.html'].forEach(f => {
  check(f + ' ships - the nav links to it', shipped.has(f), 'included');
});
check('data/products.json ships - product.html reads it',
      shipped.has('data/products.json'), 'included');

/* AND THE STOCK FILE MUST NOT. data/inventory.csv carries on-hand quantities,
   reorder points and stock value per SKU - the exact fields productForSite
   strips from published product data. Publishing it would reverse a boundary
   the code enforces everywhere else. The pages read stock from the API and
   only fall back to this file, so they do not need it here.

   Named rather than relied on: the allow-list now un-ignores /data to let
   products.json through, and the next file dropped in that directory must
   not ship by being adjacent to one that should. */
check('data/inventory.csv does NOT ship - it carries stock levels and stock value',
      !shipped.has('data/inventory.csv'), 'excluded');
const DATA_MAY_SHIP = ['data/products.json', 'data/site.json'];
const dataFiles = [...shipped].filter(f => f.startsWith('data/')).sort();
check('...and nothing else from data/ slipped in with it',
      dataFiles.length === DATA_MAY_SHIP.length &&
      dataFiles.every(f => DATA_MAY_SHIP.indexOf(f) !== -1),
      dataFiles.join(', ') || 'none');

/* AND THE RENDERER ACTUALLY LOADS AGAINST THIS LIST.
 *
 * Every check above reads require() calls. renderer/head.js does not require
 * data/site.json - it readFileSync's it, at module load - so narrowing /data
 * to keep the stock file out dropped it and no check above noticed. The
 * failure was total and silent: require('../renderer/render') threw,
 * liveHandler caught it and fell through to a committed file that does not
 * exist on this deployment, and EVERY page on the site answered 404 while
 * /api/health, /admin and the three hand-coded pages stayed up.
 *
 * So this one loads it for real, in a tree holding the shipped files and
 * nothing else. It is the only check here that would have caught a data file
 * read rather than required - and the only one that catches the next one. */
function stagedTree() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wh-load-'));
  for (const f of shipped) {
    const src = path.join(ROOT, f);
    if (!fs.existsSync(src) || fs.statSync(src).isDirectory()) continue;
    const dest = path.join(tmp, f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
  /* The sections bundle is gitignored - the build command makes it on Vercel
     exactly as `npm run sections:build` makes it here. */
  const bundle = 'renderer/.build/sections.cjs';
  if (fs.existsSync(path.join(ROOT, bundle))) {
    fs.mkdirSync(path.join(tmp, 'renderer/.build'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, bundle), path.join(tmp, bundle));
  }
  /* node_modules is not in the deploy set either: Vercel installs it. */
  try {
    fs.symlinkSync(path.join(ROOT, 'node_modules'),
                   path.join(tmp, 'node_modules'), 'junction');
  } catch (e) { /* fall back to the real thing below */ }
  return tmp;
}
const staged = stagedTree();
let loadErr = '';
try {
  execFileSync(process.execPath, ['-e', "require('./renderer/render.js')"],
    { cwd: staged, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) {
  const lines = String(e.stderr || e.message).split('\n').map(l => l.trim()).filter(Boolean);
  loadErr = lines.find(l => /Error|ENOENT|Cannot find/.test(l)) || lines[0] || 'failed';
}
fs.rmSync(staged, { recursive: true, force: true });
check('the renderer LOADS in a tree holding only the shipped files',
      loadErr === '', loadErr || 'loaded');

check('no .env file ships', ![...shipped].some(f => /(^|\/)\.env/.test(f)), 'excluded');
check('no spreadsheet ships', ![...shipped].some(f => /\.xlsx$/i.test(f)), 'excluded');

console.log('');
console.log(fail === 0 ? '=== ALL CHECKS PASSED ===' : '=== ' + fail + ' CHECK(S) FAILED ===');
process.exit(fail ? 1 : 0);
