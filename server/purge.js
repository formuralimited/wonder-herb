/* CLEARING THE EDGE CACHE, which is what makes on-demand rendering instant.
 *
 * A rendered page is cached at the CDN for a year (`s-maxage`), because
 * re-rendering it for every visitor would make an on-demand site slower than
 * the static one it replaced. That is the whole trick - and it means an edit
 * changes nothing until the cached copy is thrown away.
 *
 * SO THE CACHE IS TAGGED, NOT TIMED. Every page goes out with
 * `Vercel-Cache-Tag: page-<slug>, site` - that exact header name, which is the
 * only one Vercel reads; plain `Cache-Tag` is another CDN's spelling and is
 * ignored, so a purge against it succeeds having done nothing - and a save
 * purges the tags it affected:
 *
 *     a page tree saved   ->  page-<slug>      (that page only)
 *     products / cases /
 *     faq / homepage      ->  site             (they appear on many pages)
 *
 * Purging by time instead would mean choosing between "stale for a minute"
 * and "re-render on every hit", and neither is what was asked for.
 *
 * WITHOUT CREDENTIALS THIS DOES NOTHING, QUIETLY AND ON PURPOSE. Locally
 * there is no CDN, so there is nothing to purge and a save is already
 * instant; failing or warning there would be noise. What it must never do is
 * report success it did not achieve, so every outcome is returned to the
 * caller and recorded.
 */
const TOKEN = process.env.VERCEL_TOKEN || '';
const PROJECT = process.env.VERCEL_PROJECT_ID || '';
const TEAM = process.env.VERCEL_TEAM_ID || '';

const configured = () => Boolean(TOKEN && PROJECT);

/* The tags a page carries. `site` is on every page so that a change to the
   shared catalogue can clear everything in one call rather than fifteen. */
const tagsFor = slug => ['page-' + String(slug || '').replace(/[^a-z0-9_-]/gi, ''), 'site'];

/* Which tags a write invalidates. A page tree affects one page; a content
   list can appear on any of them, so it takes the lot.

   Deliberately coarse for content: working out that a FAQ edit touches only
   常見問題 means encoding, in a second place, which section reads which file -
   and that mapping already exists in the trees. A wrong answer there serves a
   stale page with no sign that anything is wrong, which is worse than
   re-rendering fifteen pages that are cheap to render. */
function tagsForWrite(kind, slug) {
  if (kind === 'page') return ['page-' + String(slug || '').replace(/[^a-z0-9_-]/gi, '')];
  return ['site'];
}

async function purge(tags) {
  const list = (Array.isArray(tags) ? tags : [tags]).filter(Boolean);
  if (!list.length) return { ok: true, skipped: 'nothing to purge' };
  if (!configured()) return { ok: true, skipped: 'no CDN configured' };

  const url = 'https://api.vercel.com/v1/edge-cache/invalidate-by-tags' +
    '?projectId=' + encodeURIComponent(PROJECT) +
    (TEAM ? '&teamId=' + encodeURIComponent(TEAM) : '');

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        'Content-Type': 'application/json',
        /* A generic client name: this is an outbound request to a third party
           and carries no more about the project than it must. */
        'User-Agent': 'wonder-herb-admin'
      },
      body: JSON.stringify({ tags: list })
    });
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 200);
      return { ok: false, status: res.status, error: text, tags: list };
    }
    return { ok: true, purged: list };
  } catch (err) {
    /* A failed purge is not a failed save. The edit is in the database and
       correct; the site shows the previous version until the cache expires or
       the next purge succeeds. The caller says so rather than pretending. */
    return { ok: false, error: err.message, tags: list };
  }
}

module.exports = { purge, tagsFor, tagsForWrite, configured };
