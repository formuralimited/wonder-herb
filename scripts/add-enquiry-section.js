/* Put the enquiry form on the contact page. One-time, idempotent.
 *
 * WRITTEN TO MONGODB, NOT TO data/pages/contact.json. The database is the
 * source of truth for anything in a page tree; data/ is OUTPUT, and
 * `npm run export` does not merge - it writes what MongoDB holds. An edit
 * made straight into the JSON file survives until the next export and then
 * vanishes, which is finding 41 exactly: assets.navActive sat correct in
 * fourteen files for five weeks before an export silently removed it, and no
 * suite would have caught it.
 *
 * Run once:   node scripts/add-enquiry-section.js
 * Then:       npm run export     (to bring data/pages/contact.json into line)
 *
 * Running it twice is a no-op, which matters because the way anybody will
 * find out whether it already ran is by running it.
 */
const { connect, close, PAGE_COLLECTIONS } = require('../server/db');

const SLUG = 'contact';

/* Every text field is a per-language object and falls back to zh
   (non-negotiable 6). zh and en are the two languages rendered today
   (LANGS_IN_SCOPE); the other five fall back, as everywhere else. */
const FIELDS = {
  title:        { zh: '查詢表格',   en: 'Send us an enquiry' },
  subtitle:     { zh: '有任何疑問，歡迎填寫以下表格，我們會盡快回覆。',
                  en: 'Have a question? Fill in the form below and we will get back to you.' },
  nameLabel:    { zh: '稱呼',       en: 'Your name' },
  contactLabel: { zh: '聯絡方式',   en: 'How should we reply?' },
  contactHint:  { zh: '電話、WhatsApp 或電郵地址',
                  en: 'A phone number, WhatsApp or email address' },
  messageLabel: { zh: '查詢內容',   en: 'Your enquiry' },
  submitLabel:  { zh: '提交查詢',   en: 'Send enquiry' },
  sendingLabel: { zh: '提交中…',    en: 'Sending…' },
  successText:  { zh: '多謝您的查詢，我們會盡快與您聯絡。',
                  en: 'Thank you — we have your enquiry and will be in touch shortly.' },
  /* Shown when a field holds only spaces. An EMPTY field never gets this far:
     the inputs are `required`, so the browser refuses first, in the visitor's
     own language. This is the gap that leaves. */
  requiredText: { zh: '請填寫聯絡方式和查詢內容。',
                  en: 'Please fill in how we can reply and what you would like to ask.' },
  /* SAID ON THE PAGE, not only in a privacy policy nobody opens. The form
     asks for a name, a contact and a message and for nothing else, and this
     line is the visitor-facing half of that decision - it tells them not to
     type a medical history into a web form before they do it. See finding 26
     for why this company in particular writes that down. */
  privacyNote:  { zh: '我們只會用您提供的聯絡方式回覆這次查詢。請勿在此填寫病歷或其他敏感個人資料。',
                  en: 'We use your contact details only to reply to this enquiry. Please do not include medical history or other sensitive personal information here.' },
  /* Shown instead of the form when JavaScript is off. The numbers are the
     ones already on this page, in the Asia Headquarters card. */
  fallbackText:  { zh: '此表格需要 JavaScript。您也可以直接致電或電郵給我們：',
                   en: 'This form needs JavaScript. You can also call or email us directly:' },
  fallbackPhone: { zh: '+852 2757 3112', en: '+852 2757 3112' },
  fallbackEmail: { zh: 'info@wonder-herb.com', en: 'info@wonder-herb.com' }
};

/* Its own <section>, with its own aria-label, so it does NOT merge into the
   run that holds the contact cards and the map: renderBody groups adjacent
   nodes whose wrapper matches, and sharing theirs would put the form inside
   the "联系信息" region and apply that section's padding once for all four. */
const NODE = {
  type: 'enquiry-form',
  wrap: { section: 'contact-section', label: '查詢表格', container: true },
  fields: FIELDS
};

(async () => {
  const db = await connect();
  const col = db.collection(PAGE_COLLECTIONS.pages);
  const tree = await col.findOne({ slug: SLUG });
  if (!tree) {
    console.error('No page tree with slug "' + SLUG + '". Is this the right database?');
    process.exit(1);
  }

  const sections = (tree.sections || []).slice();
  if (sections.some(s => s && s.type === 'enquiry-form')) {
    console.log('The contact page already has an enquiry form. Nothing to do.');
    await close();
    return;
  }

  /* Before the closing CTA band, after the map - so the page still ends on
     its call to action, which is where the live page's eye goes last. */
  const cta = sections.findIndex(s => s && s.type === 'cta-band');
  const at = cta === -1 ? sections.length : cta;
  sections.splice(at, 0, NODE);

  const r = await col.updateOne({ slug: SLUG }, { $set: { sections: sections } });
  console.log('Inserted the enquiry form at position ' + at + ' of ' + sections.length +
              ' (matched ' + r.matchedCount + ', modified ' + r.modifiedCount + ').');
  console.log('Now run: npm run export');
  await close();
})().catch(err => { console.error(err); process.exit(1); });
