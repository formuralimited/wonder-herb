/* Enquiry form - the one place a visitor can write to this site.
 *
 * NEW CONTENT, NOT A MIGRATION, and that makes it the first section here with
 * no live markup behind it. Every other section in this directory is built
 * from something that exists on 康草堂's pages today, with that page and line
 * in its header, because the project's rule is that a variant is markup that
 * exists and never an invention. There is no form anywhere on the live site
 * to copy, so this one is written to the site's own vocabulary instead:
 * .contact-section's spacing, .section-title / .section-subtitle for the
 * heading pair, and .btn-primary for the button - the classes the contact
 * page already defines. Its own rules live in assets/enquiry-form.css, which
 * is HAND-WRITTEN and must not be confused with the generated page sheets.
 *
 * WHAT IT ASKS FOR, and what it refuses to ask for. A name, one way to reply,
 * and a message. No condition, no medical history, no date of birth. This is
 * a herbal medicine company and finding 26 is the record of what happens when
 * patient detail meets a public page: a field that is never collected cannot
 * leak, cannot be exported, and cannot end up in a git history nobody may
 * rewrite. The server enforces the same shape (server/admin.js addEnquiry) -
 * this component is the polite half of a rule that is kept in two places on
 * purpose.
 *
 * SCRIPTS OFF. The form cannot work without JavaScript: the public site is
 * static HTML with no form handler behind it, so there is nothing for a plain
 * <form action> to POST to. Rather than show a form that silently does
 * nothing - which is exactly the failure findings 12 and 23 are about - the
 * whole form is hidden without scripts and the fallback below takes its
 * place, carrying the phone number and the email address that are on the
 * contact page anyway. Both are pre-rendered, both are in the HTML a crawler
 * reads, and the one that is wrong for the visitor is hidden by CSS the
 * template emits (renderer/template.js BEHAVIOURS).
 *
 * THE HONEYPOT is markup, so it lives here: a text input placed off-screen
 * and hidden from assistive technology, which a person cannot fill in and an
 * indiscriminate bot will. server/admin.js throws away anything that arrives
 * with it filled, and answers 200 while doing so.
 */
export const config = {
  label: 'Enquiry form',
  fields: {
    title: { type: 'text' },
    subtitle: { type: 'text' },
    nameLabel: { type: 'text' },
    contactLabel: { type: 'text' },
    contactHint: { type: 'text' },
    messageLabel: { type: 'text' },
    submitLabel: { type: 'text' },
    sendingLabel: { type: 'text' },
    successText: { type: 'text' },
    requiredText: { type: 'text' },
    privacyNote: { type: 'text' },
    /* What a visitor without JavaScript is shown instead. Fields, not markup,
       so the phone number is edited in the admin like everything else. */
    fallbackText: { type: 'text' },
    fallbackPhone: { type: 'text' },
    fallbackEmail: { type: 'text' },
    /* WHERE IT POSTS, as data. A behaviour file may not name a host - every
       fetch target on this site is read from the DOM, so moving the API is a
       data edit and a re-render rather than a code change, and published
       JavaScript can never be found pointing at somebody's laptop. Left
       empty it is /api/enquiries on this site's own origin, which is right
       wherever this runs. */
    endpoint: { type: 'text' }
  },
  defaultProps: {
    title: '', subtitle: '', nameLabel: '', contactLabel: '', contactHint: '',
    messageLabel: '', submitLabel: '', sendingLabel: '', successText: '', requiredText: '',
    privacyNote: '', fallbackText: '', fallbackPhone: '', fallbackEmail: '',
    endpoint: ''
  },
  variants: ['default']
};

export default function EnquiryForm({
  title, subtitle, nameLabel, contactLabel, contactHint, messageLabel,
  submitLabel, sendingLabel, successText, requiredText, privacyNote,
  fallbackText, fallbackPhone, fallbackEmail, endpoint
}) {
  return (
    <div className="enquiry-block">
      {title ? <h2 className="section-title">{title}</h2> : null}
      {subtitle ? <p className="section-subtitle">{subtitle}</p> : null}

      {/* data-enquiry-form is the behaviour's only hook. A plain data
          attribute, like data-sku and data-price elsewhere - never a
          data-wh-* attribute, which is editor-only and must not be
          published (non-negotiable 4). */}
      <form className="enquiry-form" data-enquiry-form
            data-endpoint={endpoint || '/api/enquiries'}
            data-sending={sendingLabel || ''} data-success={successText || ''}
            data-required={requiredText || ''}>
        <div className="enquiry-row">
          <label className="enquiry-field">
            <span className="enquiry-label">{nameLabel}</span>
            <input type="text" name="name" maxLength={120} autoComplete="name" />
          </label>
          <label className="enquiry-field">
            <span className="enquiry-label">{contactLabel}</span>
            <input type="text" name="contact" maxLength={200} required />
            {contactHint ? <span className="enquiry-hint">{contactHint}</span> : null}
          </label>
        </div>

        <label className="enquiry-field">
          <span className="enquiry-label">{messageLabel}</span>
          <textarea name="message" rows={5} maxLength={2000} required></textarea>
        </label>

        {/* The honeypot. Off-screen, not focusable, hidden from screen
            readers, and never labelled - a person has no way to reach it. */}
        <div className="enquiry-trap" aria-hidden="true">
          <input type="text" name="website" tabIndex={-1} autoComplete="off" />
        </div>

        <div className="enquiry-actions">
          <button type="submit" className="btn-primary enquiry-submit">{submitLabel}</button>
          {/* Pre-rendered and empty: the behaviour writes into it rather than
              creating it, so the message a visitor reads lives in markup that
              can be reviewed, and a screen reader is told about it because
              the region announces itself. */}
          <p className="enquiry-status" role="status" aria-live="polite"></p>
        </div>

        {privacyNote ? <p className="enquiry-privacy">{privacyNote}</p> : null}
      </form>

      {/* Shown only when the form is not. See the file header. */}
      <div className="enquiry-fallback">
        {fallbackText ? <p>{fallbackText}</p> : null}
        <p className="enquiry-fallback-links">
          {fallbackPhone ? (
            <a href={'tel:' + String(fallbackPhone).replace(/[^+0-9]/g, '')}>{fallbackPhone}</a>
          ) : null}
          {fallbackPhone && fallbackEmail ? <span className="enquiry-sep"> · </span> : null}
          {fallbackEmail ? <a href={'mailto:' + fallbackEmail}>{fallbackEmail}</a> : null}
        </p>
      </div>
    </div>
  );
}
