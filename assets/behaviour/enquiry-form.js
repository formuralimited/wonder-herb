/* enquiry-form behaviour: send what the visitor typed to the API.
 *
 * Loaded by renderer/template.js for a page whose tree holds an `enquiry-form`
 * section (BEHAVIOURS). Static file, no framework, no build step - the same
 * shape as quick-view.js and case-list.js.
 *
 * THIS IS THE ONLY SECTION ON THE SITE THAT WRITES. Everything else here
 * reads: the cart writes to localStorage, the filter hides cards. So it is
 * also the only one that has to be honest about failure, and the rules it
 * follows are the project's own:
 *
 *   - no alert(). Messages are shown INLINE, in markup that was pre-rendered
 *     for the purpose, and the wording comes from the tree so the client can
 *     edit it in the admin like any other copy.
 *   - the button cannot be pressed twice. It is disabled for the duration,
 *     because a double-click on a slow connection is two enquiries and the
 *     server's rate limit would refuse the second - leaving a visitor who did
 *     nothing wrong reading an error about sending too much.
 *   - a failure says so. "Nothing happened" is the worst possible outcome for
 *     somebody who has just typed out a question and pressed a button, and it
 *     is what a silently swallowed error looks like from the chair.
 *
 * WHERE IT POSTS comes from the DOM, never from this file. The form carries
 * data-endpoint, rendered from a tree field, exactly as home-hero reads
 * data-model and the chat widget reads data-api. No behaviour file on this
 * site may name a host (scripts/test-ui-mongo.js checks every one of them),
 * and the reason is not tidiness: a URL written in code is invisible to a
 * data edit, so re-pointing the site would become a code change and a
 * developer's machine can end up named in published JavaScript. The default
 * is a RELATIVE path, which is the right answer on every host this runs on -
 * the deployed site and the local server both serve /api themselves.
 */
(function () {
  'use strict';

  var form = document.querySelector('[data-enquiry-form]');
  if (!form) return;

  var status = form.querySelector('.enquiry-status');
  var button = form.querySelector('.enquiry-submit');
  var sending = form.getAttribute('data-sending') || '';
  var success = form.getAttribute('data-success') || '';

  var endpoint = form.getAttribute('data-endpoint') || '/api/enquiries';

  function say(text, state) {
    if (!status) return;
    status.textContent = text || '';
    if (state) status.setAttribute('data-state', state);
    else status.removeAttribute('data-state');
  }

  function value(name) {
    var el = form.querySelector('[name="' + name + '"]');
    return el ? String(el.value || '').trim() : '';
  }

  /* Mark the field, not just the message. Somebody who gets "please leave a
     phone number" still has to find which box that was. */
  function mark(name, bad) {
    var el = form.querySelector('[name="' + name + '"]');
    if (!el) return;
    if (bad) el.setAttribute('data-invalid', '');
    else el.removeAttribute('data-invalid');
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (button && button.disabled) return;

    var body = {
      name: value('name'),
      contact: value('contact'),
      message: value('message'),
      /* The honeypot travels as typed. A person never fills it; the server
         throws away anything that arrives with it set, and answers as though
         the enquiry was received. */
      website: value('website')
    };

    mark('contact', !body.contact);
    mark('message', !body.message);
    if (!body.contact || !body.message) {
      /* TWO REFUSALS, and they do not overlap. The fields are `required`, so
         an EMPTY form never reaches this handler at all - the browser stops
         it and shows its own message, in the visitor's own language, which is
         better than anything written here. What gets through is a field
         holding only spaces: `required` is satisfied, the value is not. That
         is what this catches, and it is why trimming happens before the test
         rather than after it.
         The wording comes from the tree (data-required), like every other
         string on this page. A sentence written here would be copy the client
         cannot edit and that no language switch would reach. */
      say(form.getAttribute('data-required') || '', 'error');
      return;
    }

    if (button) button.disabled = true;
    say(sending, 'busy');

    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { ok: res.ok, data: data };
      });
    }).then(function (r) {
      if (button) button.disabled = false;
      if (r.ok && r.data && r.data.ok !== false) {
        /* Cleared only on success, so a refused enquiry is still on the
           screen to correct rather than retyped from memory. */
        form.reset();
        say(success, 'ok');
        return;
      }
      say((r.data && r.data.error) || 'We could not send that. Please try again, or call us.', 'error');
    }).catch(function () {
      if (button) button.disabled = false;
      /* The network failed, or there is no API behind this copy of the site.
         Either way the visitor's words did not arrive, and the one useful
         thing to tell them is the other way to reach the company - which is
         already on this page, in the fallback block. */
      var fallback = document.querySelector('.enquiry-fallback');
      if (fallback) fallback.style.display = 'block';
      say('We could not send that just now. Please call or email us instead.', 'error');
    });
  });
})();
