/* Accounts for the Wonder Herb site and the admin console.
 *
 * Passwords are never stored, only a scrypt hash with a per-user salt, and a
 * login hands back a random token whose *hash* is what the sessions collection
 * keeps — so a copy of the database is not a copy of anybody's password or a
 * usable set of logins.
 *
 * Uses only node's own crypto, so there is no native module to build.
 */
const crypto = require('crypto');
const { connect, AUTH_COLLECTIONS: COLLECTIONS } = require('./db');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const SESSION_DAYS = 30;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;

/* ------------------------------------------------------------- passwords */

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, SCRYPT.keylen,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p,
    salt.toString('hex'), key.toString('hex')].join('$');
}

function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, saltHex, keyHex] = String(stored || '').split('$');
    if (scheme !== 'scrypt') return false;
    const key = Buffer.from(keyHex, 'hex');
    const test = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), key.length,
      { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
    // constant time, so a wrong password cannot be narrowed down by timing
    return crypto.timingSafeEqual(key, test);
  } catch (e) {
    return false;
  }
}

/* ------------------------------------------------------------ validation */

const EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

function cleanEmail(value) {
  return String(value || '').trim().toLowerCase().slice(0, 254);
}

function emailProblem(email) {
  if (!email) return 'An email address is required';
  if (!EMAIL_RE.test(email)) return 'That does not look like an email address';
  return null;
}

function passwordProblem(password) {
  const value = String(password || '');
  if (value.length < MIN_PASSWORD) return 'Use at least ' + MIN_PASSWORD + ' characters';
  if (value.length > MAX_PASSWORD) return 'That password is too long';
  return null;
}

/* --------------------------------------------------------------- sessions */

const tokenHash = token => crypto.createHash('sha256').update(String(token)).digest('hex');

async function createSession(db, user, userAgent) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  await db.collection(COLLECTIONS.sessions).insertOne({
    _id: tokenHash(token),
    userId: user._id,
    email: user.email,
    role: user.role,
    createdAt: now,
    expiresAt: new Date(now.getTime() + SESSION_DAYS * 86400000),
    ua: String(userAgent || '').slice(0, 200)
  });
  return token;
}

function bearer(req) {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

/* The session and its user in one go, or null. An expired session is treated
   as absent even before MongoDB's TTL job gets around to removing it. */
async function currentUser(req) {
  const token = bearer(req);
  if (!token) return null;
  const db = await connect();
  const session = await db.collection(COLLECTIONS.sessions).findOne({ _id: tokenHash(token) });
  if (!session) return null;
  if (session.expiresAt && session.expiresAt.getTime() <= Date.now()) {
    await db.collection(COLLECTIONS.sessions).deleteOne({ _id: session._id });
    return null;
  }
  const user = await db.collection(COLLECTIONS.users).findOne({ _id: session.userId });
  if (!user || user.status === 'disabled') return null;
  return { user, session };
}

/* Everything about a user except the things nobody outside should ever see. */
function publicUser(user) {
  if (!user) return null;
  const iso = v => (v instanceof Date ? v.toISOString() : (v || null));
  return {
    id: String(user._id),
    name: user.name || '',
    email: user.email,
    role: user.role || 'customer',
    super: isSuperAdmin(user),
    status: user.status || 'active',
    permissions: permissionsOf(user),
    console: hasConsoleAccess(user),
    createdAt: iso(user.createdAt),
    lastLoginAt: iso(user.lastLoginAt)
  };
}

/* ------------------------------------------------------------ privileges
   Three kinds of account:

     admin     everything, including managing accounts
     staff     only the modules an administrator ticked, at the level ticked
     customer  a website account; no way into the console at all

   A staff member's privileges are one level per module, so "can edit stock,
   can look at products, cannot see the FAQ" is expressible. `users` is never
   one of them: managing accounts stays with administrators. */
/* CONTENT modules - each one is a list (or the homepage document) a console
   user may read or edit. The four Phase 12 content modules (research, testing,
   booklet, article) join this line at P12-T4, when their collections exist;
   declaring a permission for a module that has no data would put an empty item
   in the admin's nav and promise a screen that is not there. */
const CONTENT_MODULES = ['cases', 'products', 'inventory', 'faq', 'homepage', 'sales'];

/* WEBSITE permissions - not lists, but the three things the admin design lets
   an account do TO THE SITE ITSELF. They are modelled as modules so that one
   mechanism governs everything and the nav hides by the same rule:

     pages    edit page LAYOUT in the visual editor. Until now
              PUT /api/pages/:slug was requireAdmin, so page editing could not
              be delegated at all without handing over full administrator
              rights.
     seo      edit the title, description and canonical a page carries.
              Separate from pages deliberately: letting someone move a section
              is not the same as letting them rewrite what Google is told.
     publish  push the edits to the site. Level 'edit' means may publish;
              'view' means may see the publish state and the count of
              unpublished changes without being able to run it. This is the
              permission P12-T5 gates on - publishing is gated on THIS, never
              on merely being signed in.

   Existing staff accounts stored their permissions before these three existed.
   cleanPermissions fills every unknown module with 'none', so they gain
   nothing by default - the safe direction. */
const WEBSITE_MODULES = ['pages', 'seo', 'publish'];

const MODULES = CONTENT_MODULES.concat(WEBSITE_MODULES);
const LEVELS = ['none', 'view', 'edit'];
const ROLES = ['admin', 'staff', 'customer'];

const emptyPermissions = () => MODULES.reduce((acc, m) => { acc[m] = 'none'; return acc; }, {});

/* Whatever a form sends, what gets stored is one known level for every known
   module - never a half-filled object and never a module we do not have. */
function cleanPermissions(input) {
  const out = emptyPermissions();
  if (input && typeof input === 'object') {
    MODULES.forEach(m => {
      const level = String(input[m] || 'none').toLowerCase();
      if (LEVELS.indexOf(level) !== -1) out[m] = level;
    });
  }
  return out;
}

const cleanRole = value => {
  const role = String(value || '').toLowerCase();
  return ROLES.indexOf(role) !== -1 ? role : 'customer';
};

/* An administrator is not stored with a tick list - the role itself is the
   answer, so a new module is theirs automatically. */
function permissionsOf(user) {
  if (!user) return emptyPermissions();
  if (user.role === 'admin') {
    return MODULES.reduce((acc, m) => { acc[m] = 'edit'; return acc; }, {});
  }
  if (user.role !== 'staff') return emptyPermissions();
  return cleanPermissions(user.permissions);
}

/* `level` is the minimum needed: 'view' is satisfied by 'edit'. */
function can(user, module, level) {
  const have = permissionsOf(user)[module] || 'none';
  return LEVELS.indexOf(have) >= LEVELS.indexOf(level || 'view');
}

/* Who may open /admin at all: an administrator, or a staff member with at
   least one module they can do something with. */
function hasConsoleAccess(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const perms = permissionsOf(user);
  return MODULES.some(m => perms[m] !== 'none');
}

/* ------------------------------------------------------------ super admin
   One account, named in .env, that no other administrator can demote,
   disable, delete or reset. It is the way back in if every other account is
   mismanaged. Created at startup if it does not exist. */
const SUPER_ADMIN_EMAIL = cleanEmail(process.env.SUPER_ADMIN_EMAIL || '');
const isSuperAdmin = user => !!(user && SUPER_ADMIN_EMAIL && user.email === SUPER_ADMIN_EMAIL);

/* --------------------------------------------------------- login throttle
   P11-T3. Owned by Phase 11 because HOSTING is what breaks the old one.

   What it was: a per-process `Map`, keyed on email+IP, 5 failures per 15
   minutes. That is adequate for one long-lived process on a laptop and it is
   worth being blunt about what it becomes once the API is hosted:

     - On Vercel serverless it is NOT A WEAK THROTTLE, IT IS NO THROTTLE.
       Every instance has its own Map and a cold start empties it, so an
       attacker gets 5 free guesses per instance, forever.
     - On a VPS a restart clears it.
     - Keying on email+IP defeats nothing: rotating the source IP gives a
       fresh budget against the same account, everywhere.

   That last point matters more here than it would elsewhere, because every
   administrator login name on this project has been public (finding 22). The
   attacker does not need to guess the username.

   What it is now: counters in MongoDB, shared by every instance and surviving
   every restart, with MongoDB's TTL index doing the expiry so nothing has to
   remember to clean up.

     PER ACCOUNT   locked after FAIL_LIMIT failures REGARDLESS OF IP, with an
                   exponential back-off - 15 minutes, then 30, 60, 120 … to a
                   24-hour cap. This is the one that stops a distributed
                   guesser, because it does not care where the attempts come
                   from.
     PER IP        a separate, looser limit across ALL accounts, which is what
                   catches one address spraying one password at every known
                   login name.

   NOT A USERNAME ORACLE. Unknown and known accounts get the same response,
   and an unknown account is counted exactly like a known one - so "this email
   locks out" cannot be used to enumerate who has an account. The caller is
   also responsible for the TIMING half of that: see the note on the login
   route about doing the scrypt work even when no user was found.

   WAY BACK IN. A lockout is data in one collection, so the super-admin's
   out-of-band unlock needs no special endpoint and no code path an attacker
   could reach:

       mongosh "<MONGO_URL>" --eval \
         'db.loginFailures.deleteMany({ _id: /^acct:owner@example.com/ })'

   SETUP.md carries that command. Deleting the document is the unlock. */
const FAIL_LIMIT = 5;              /* per account, before the first lock */
const IP_LIMIT = 20;               /* per address, across every account */
const FAIL_WINDOW = 15 * 60 * 1000;
const MAX_LOCK_MINUTES = 24 * 60;

const acctKey = email => 'acct:' + String(email || '').toLowerCase();
const ipKey = ip => 'ip:' + String(ip || '');

/* 5th failure -> 15 min, 6th -> 30, 7th -> 60 … capped. Doubling is what makes
   a long campaign expensive without punishing one fat-fingered morning. */
function lockMinutesFor(count, limit) {
  if (count < limit) return 0;
  const doublings = Math.min(count - limit, 10);
  return Math.min(15 * Math.pow(2, doublings), MAX_LOCK_MINUTES);
}

function collection(db) {
  return db.collection(COLLECTIONS.loginFailures);   /* AUTH_COLLECTIONS, aliased at the top of this file */
}

/* Returns { minutes, scope } while locked, or null. Reads only - a blocked
   attempt must not extend its own lock, or a bot hammering the endpoint would
   lock an account out permanently without ever sending a password. */
async function throttleCheck(db, email, ip) {
  const now = Date.now();
  const docs = await collection(db)
    .find({ _id: { $in: [acctKey(email), ipKey(ip)] } }).toArray();

  let worst = null;
  for (const rec of docs) {
    const isIp = String(rec._id).indexOf('ip:') === 0;
    const limit = isIp ? IP_LIMIT : FAIL_LIMIT;
    const minutes = lockMinutesFor(rec.count || 0, limit);
    if (!minutes) continue;
    const until = new Date(rec.first).getTime() + minutes * 60000;
    if (until <= now) continue;
    const left = Math.ceil((until - now) / 60000);
    if (!worst || left > worst.minutes) {
      worst = { minutes: left, scope: isIp ? 'address' : 'account' };
    }
  }
  return worst;
}

/* One wrong password. Counts against the account AND the address.
   Returns { locked, minutes, scope } when this failure caused a lock, so the
   caller can write it to the activity trail. */
async function throttleFail(db, email, ip) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + MAX_LOCK_MINUTES * 60000);
  const out = { locked: false };

  for (const [key, limit] of [[acctKey(email), FAIL_LIMIT], [ipKey(ip), IP_LIMIT]]) {
    if (key === 'ip:') continue;                       /* no address to count */

    /* Upsert and read back in ONE round trip. A read-then-write would lose
       counts when two guesses land together, which is exactly the case a
       throttle exists for. */
    const rec = await collection(db).findOneAndUpdate(
      { _id: key },
      {
        $inc: { count: 1 },
        $set: { expiresAt: expiresAt, lastAt: now },
        $setOnInsert: { first: now }
      },
      { upsert: true, returnDocument: 'after' }
    );
    const doc = rec && rec.value ? rec.value : rec;    /* driver version shim */
    if (!doc) continue;

    /* The window restarts once the previous one has fully elapsed, so an old
       count cannot hold someone out forever. */
    if (now.getTime() - new Date(doc.first).getTime() > FAIL_WINDOW &&
        !lockMinutesFor(doc.count, limit)) {
      await collection(db).updateOne({ _id: key }, { $set: { count: 1, first: now } });
      continue;
    }
    const minutes = lockMinutesFor(doc.count, limit);
    if (minutes && !out.locked) {
      out.locked = true;
      out.minutes = minutes;
      out.scope = key.indexOf('ip:') === 0 ? 'address' : 'account';
      out.count = doc.count;
    }
  }
  return out;
}

/* A correct password clears the ACCOUNT's counter. The address counter is
   deliberately left alone: one success among many failures from an address is
   what credential stuffing looks like when it finally works. */
async function throttleClear(db, email) {
  await collection(db).deleteOne({ _id: acctKey(email) });
}

const throttleReset = db => collection(db).deleteMany({});

module.exports = {
  hashPassword, verifyPassword,
  cleanEmail, emailProblem, passwordProblem,
  createSession, currentUser, publicUser, tokenHash, bearer,
  throttleCheck, throttleFail, throttleClear, throttleReset,
  MODULES, LEVELS, ROLES, cleanPermissions, cleanRole, emptyPermissions,
  permissionsOf, can, hasConsoleAccess, SUPER_ADMIN_EMAIL, isSuperAdmin,
  MIN_PASSWORD, SESSION_DAYS
};
