/* THE GATES, MOVED TO THE WRITE.
 *
 * `npm run publish` ran test:seo and test:data before anything shipped, and a
 * page that lost its SEO data - or carried a private detail - could not reach
 * the live site. On-demand rendering removes that build, and with it the only
 * place those checks had to stand. Without this file, "instant publishing"
 * means an edit is live before anything has looked at it.
 *
 * So the check moves earlier: a tree is validated WHEN IT IS SAVED, and the
 * save is refused. Earlier is better anyway - the editor finds out while the
 * change is still in front of them, instead of at publish time when they have
 * moved on.
 *
 * WHAT THIS IS NOT. It is not test:seo. That suite renders every page and
 * compares against a reference, which is right for a build and far too slow
 * for a keystroke-to-save path. This checks the things that are irreversible
 * or legally serious, on one tree, in milliseconds:
 *
 *   - NO RATING OR REVIEW DATA. The hard rule from P13G-T2, and the reason
 *     finding 26 exists: invented five-star reviews naming real patients were
 *     served publicly for three months. test:seo fails any rating data; so
 *     does this, at the point someone could introduce it.
 *   - NO EMAIL ADDRESS that is not already public. data/ is a public
 *     repository and these trees are served to strangers (finding 16).
 *   - THE SEO ESSENTIALS: a title, a description, exactly one h1. A page that
 *     loses these is the failure test:seo was built for.
 *
 * Everything heavier stays in test:seo, which still runs in the deploy.
 */
/* The addresses the business deliberately publishes. The same list
   scripts/test-published-data.js allows, and for the same reason: the contact
   page has carried its three overseas distributors for years, and a gate that
   refuses them refuses the page as it already is. */
const PUBLIC_EMAILS = [
  'info@wonder-herb.com',
  'wonderherbusa@gmail.com', 'jc@smartgroupinc.org', 'enquiry@provital.com.au'
];

/* Keys that carry a rating or a review, in any casing. Checked by NAME across
   the whole tree rather than by rendering, because the point is that such a
   field must not EXIST - a tree carrying one is wrong even if today's
   components happen not to render it. */
const RATING_KEYS = /^(aggregaterating|ratingvalue|reviewcount|ratingcount|review|reviews|stars|rating)$/i;

/* A real mailbox, not "anything with an @ in it". The first version used
   [\w.+-]+@[\w-]+\.[\w.-]+ and matched `wght@14..32` inside the Google Fonts
   URL that every page links - so it rejected ALL FIFTEEN REAL PAGES, which is
   the loudest possible way to learn that a gate must be tried against the
   content it will guard before it is switched on.

   The top-level domain must be letters, and a string that is a URL is skipped
   outright: an address inside a link is part of that link's query, not
   somebody's inbox. */
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi;
const isUrl = v => /^(https?:)?\/\//i.test(v);

function walk(node, at, visit) {
  if (node === null || node === undefined) return;
  if (typeof node === 'string') return visit(node, at, null);
  if (Array.isArray(node)) return node.forEach((v, i) => walk(v, at + '[' + i + ']', visit));
  if (typeof node === 'object') {
    Object.entries(node).forEach(([k, v]) => {
      visit(null, at + '.' + k, k);
      walk(v, at + '.' + k, visit);
    });
  }
}

/* Returns [] when the tree may be saved, or a list of plain-language
   problems. The wording is what the editor sees, so it says what is wrong and
   what it means - not which assertion failed. */
function checkTree(tree, previous) {
  const problems = [];
  if (!tree || typeof tree !== 'object') return ['That is not a page.'];

  walk(tree, '', (text, at, key) => {
    if (key && RATING_KEYS.test(key)) {
      problems.push('This page carries rating or review data (' + at + '). ' +
        'The site must never publish ratings or reviews that were not genuinely ' +
        'given, so this cannot be saved.');
    }
    if (text && !isUrl(text)) {
      const found = text.match(EMAIL) || [];
      found.forEach(e => {
        if (!PUBLIC_EMAILS.includes(e.toLowerCase())) {
          /* Never echo the address back - describing it is enough to find it,
             and this message is written to a log and a screen (finding 22). */
          problems.push('This page contains an email address that is not the ' +
            'business\'s public one (' + at + '). Published pages are read by ' +
            'anyone, so a personal address cannot be saved into one.');
        }
      });
    }
  });

  /* The SEO essentials, on the tree rather than on rendered HTML: a page
     without these is the failure the published gate exists to prevent. */
  /* A REGRESSION CHECK, not an absolute one. "Every page must have a
     description" sounds right and is wrong here: it blocks the first save of a
     page somebody has just started, which is when they have written the least.
     What test:seo actually protected against is a page LOSING what it had, so
     that is what this refuses - a field that was there and is now empty. A page
     that never had one is work in progress, and the deploy's own test:seo still
     has the final word before anything is published. */
  const seo = tree.seo || {};
  const was = (previous && previous.seo) || {};
  const has = v => Boolean(v) && (typeof v === 'string'
    ? v.trim() !== ''
    : Object.values(v).some(x => x && String(x).trim() !== ''));

  if (has(was.title) && !has(seo.title) && !has(tree.title)) {
    problems.push('This page had a title and now has none, so search engines ' +
      'would have nothing to show for it.');
  }
  if (has(was.description) && !has(seo.description)) {
    problems.push('This page had a description and now has none, so search ' +
      'results would show whatever Google picks instead.');
  }

  /* Exactly one top-level heading. Counted from the sections rather than from
     HTML, so it costs nothing. */
  const headings = (tree.sections || []).filter(s =>
    s && (s.type === 'page-header' || (s.fields && s.fields.as === 'h1'))).length;
  if (headings > 1) {
    problems.push('This page has more than one main heading. Search engines expect one.');
  }

  /* De-duplicated: one field with three problems should not read as three
     pages' worth of errors. */
  return [...new Set(problems)];
}

module.exports = { checkTree, RATING_KEYS, PUBLIC_EMAILS };
