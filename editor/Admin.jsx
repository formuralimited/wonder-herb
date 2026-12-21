/* The admin shell - P11-T2a.
 *
 * Built to wonderherb-admin-frontend/, which is a DESIGN PROTOTYPE: one
 * inline-styled page in a canvas format with a generated runtime and not a
 * single API call in it. It could not be "wired up"; it had to be rebuilt as
 * software against the same tokens. Those live in tokens.js and no component
 * here hand-types a colour.
 *
 * WHAT IS REAL AND WHAT IS NOT. Eleven of the design's nineteen screens have a
 * backend today and are built against it - they read and write the live
 * database. The other eight render the design's own "in the next batch"
 * state, each naming the task that will fill it. That is deliberate: a screen
 * that looks finished and silently does nothing is worse than one that says
 * what it is waiting for, and this project has a finding about exactly that
 * class of mistake (12, 23).
 *
 * PERMISSION HIDING IS A COURTESY, NOT A GATE. The nav hides what an account
 * may not use, and every route refuses independently - server-side, by the
 * same permission. Hiding alone would be security by furniture.
 */
import React, { useState, useEffect, useCallback } from 'react';
import * as api from './api.js';
import { c, font, size, s, NAV } from './tokens.js';
import * as S from './screens.jsx';
import { SCREENS2 } from './screens2.jsx';
import App from './App.jsx';

/* ------------------------------------------------------------------ sign in */
function SignIn({ onDone }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async e => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api.login(email, password);
      api.setToken(r.token);
      onDone();
    } catch (err) {
      /* One message whatever went wrong - the API already refuses to say
         whether an address has an account, and the screen must not undo that. */
      setError(err.message || 'Wrong email or password');
      setBusy(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', background: c.bg, fontFamily: font.ui, color: c.ink,
                  display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <form onSubmit={submit} style={{ ...s.panel, width: 360, padding: 28 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 9, marginBottom: 22 }}>
          <span style={{ fontFamily: font.display, fontSize: 22, color: c.maroon }}>康草堂</span>
          <span style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: c.muted }}>
            Wonder Herb
          </span>
        </div>
        <label style={s.label}>Email</label>
        <input style={{ ...s.input, marginBottom: 14 }} value={email} autoFocus
               onChange={e => setEmail(e.target.value)} type="email" required />
        <label style={s.label}>Password</label>
        <input style={{ ...s.input, marginBottom: 18 }} value={password} type="password" required
               onChange={e => setPassword(e.target.value)} />
        {error && <div style={{ color: c.danger, fontSize: 13, marginBottom: 14 }}>{error}</div>}
        <button disabled={busy} style={{ ...s.btn, ...s.btnPrimary, width: '100%' }}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

/* The design draws each nav item with a 16px line icon, stroke 1.6, from a
   list of SVG path `d` strings. Extracted from the prototype rather than
   redrawn, so they are the same glyphs and not lookalikes. */
const Icon = ({ paths, color }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={color}
       strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"
       style={{ flex: 'none' }}>
    {(paths || []).map((d, i) => <path key={i} d={d} />)}
  </svg>
);

/* ------------------------------------------------------------------- shell */
export default function Admin() {
  const [authed, setAuthed] = useState(!!api.token());
  const [user, setUser] = useState(null);
  const [route, setRoute] = useState('dashboard');
  const [pubState, setPubState] = useState(null);
  const [toast, setToast] = useState('');
  const [publishing, setPublishing] = useState(false);
  /* The ADMIN's own language, not the content's. The design swaps which of a
     nav item's two labels is primary; it does not hide one. Kept separate
     from the content language on the Products screen, because translating the
     catalogue and reading the interface in English are different choices. */
  const [ui, setUi] = useState('zh');

  const say = useCallback(msg => { setToast(msg); setTimeout(() => setToast(''), 4000); }, []);

  useEffect(() => {
    if (!authed) return;
    api.me().then(r => setUser(r.user || r)).catch(() => { api.setToken(''); setAuthed(false); });
  }, [authed]);

  /* Only ASK for the publish state if this account may see it. Fetching it
     regardless and swallowing the 403 "worked", in the sense that nothing
     visibly broke - but it put a Forbidden in every staff user's console on
     every load, which is noise that hides a real failure when one happens.
     The route refusing is correct; the client should not have asked. */
  const mayPublishView = !!user && (user.role === 'admin' ||
    ((user.permissions || {}).publish || 'none') !== 'none');

  const refreshPublish = useCallback(() => {
    if (!mayPublishView) { setPubState(null); return; }
    api.publishState().then(setPubState).catch(() => setPubState(null));
  }, [mayPublishView]);
  useEffect(() => { if (authed && user) refreshPublish(); }, [authed, user, refreshPublish]);

  if (!authed) return <SignIn onDone={() => setAuthed(true)} />;

  const perms = (user && user.permissions) || {};
  const isAdmin = user && user.role === 'admin';
  const may = (mod, level) => {
    if (!mod) return true;
    if (isAdmin) return true;
    const have = perms[mod] || 'none';
    return level === 'view' ? have !== 'none' : have === 'edit';
  };

  const signOut = async () => {
    try { await api.logout(); } catch (e) {}
    api.setToken(''); setAuthed(false); setUser(null);
  };

  const publish = async () => {
    setPublishing(true);
    try {
      const r = await api.publishNow();
      say(r.message || 'Publishing…');
    } catch (err) {
      /* "Your live site has not changed" is the sentence that matters here -
         the API says it, and the screen must not soften it into "something
         went wrong". */
      say(err.message || 'Could not start publishing. Your live site has not changed.');
    }
    setPublishing(false);
    refreshPublish();
  };

  const waiting = pubState ? pubState.unpublishedChanges : 0;

  /* ---- which screen ---- */
  const item = NAV.flatMap(([, items]) => items).find(i => i.id === route);
  const screenProps = { user, may, say, refreshPublish, pubState, isAdmin };
  let body;
  if (!item) body = <S.NotBuilt title="Unknown screen" why="No such route." />;
  else if (item.adminOnly && !isAdmin) body = <S.Denied />;
  else if (!may(item.module, 'view')) body = <S.Denied />;
  else if (!item.built) body = <S.NotBuilt title={item.en} why={item.why} />;
  else if (route === 'pages') body = <App embedded />;
  else {
    const Screen = S.SCREENS[route] || SCREENS2[route];
    body = Screen ? <Screen {...screenProps} /> : <S.NotBuilt title={item.en} why="Not routed." />;
  }

  return (
    <div style={{ fontFamily: font.ui, color: c.ink, background: c.bg,
                  minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>

      {/* ---- top bar ---- */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 20, height: size.topBar,
                    padding: '0 16px 0 20px', background: c.panel,
                    borderBottom: '1px solid ' + c.line, flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 9, minWidth: size.sidebar - 20 }}>
          <span style={{ fontFamily: font.display, fontSize: 20, color: c.maroon, letterSpacing: '.5px' }}>康草堂</span>
          <span style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: c.muted }}>
            Wonder Herb
          </span>
        </div>

        {/* The status pill, with the design's own colours: a warm amber when
            something is waiting, a quiet green when nothing is. Note the pill
            is NOT a rounded capsule - radius 3, like every other control. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '5px 10px',
                      border: '1px solid ' + (waiting ? '#e0cf9a' : '#bfd8cf'),
                      background: waiting ? '#fdf8ea' : '#f0f7f4',
                      color: waiting ? '#6b5514' : '#17795c',
                      fontSize: 12.5, borderRadius: 3, fontWeight: 500 }}>
          <span style={{ width: 7, height: 7, borderRadius: '50%', flex: 'none',
                         background: waiting ? '#b8860b' : '#17795c' }} />
          <span>{waiting ? 'Unpublished changes (' + waiting + ')' : 'Up to date'}</span>
        </div>

        <div style={{ flex: 1 }} />

        {may('publish', 'edit') && (
          <button onClick={publish} disabled={publishing} className="wh-btn-primary"
                  style={{ ...s.btn, ...s.btnPrimary }}>
            {publishing ? 'Publishing…' : 'Publish site'}
          </button>
        )}
        {/* THE SITE THIS ADMIN EDITS is wherever this admin is served from,
            not a fixed address. This was once a hard-coded developer address,
            from when the admin only ever ran on a laptop: deployed, the button
            pointed at the machine of whoever clicked it, and so for everyone
            but a developer at nothing at all.

            api.apiBase() is '' on the deployed admin, which makes this '/' on
            its own origin, and the dev server's API in development - one
            expression that is right in both places.

            The old address is not written out even in this comment: the
            deploy gate greps the shipped admin for one, and a gate that must
            parse comments to skip its own documentation is a gate nobody
            trusts. */}
        <a href={(api.apiBase() || '') + '/'} target="_blank" rel="noreferrer" className="wh-btn"
           style={{ ...s.btn, textDecoration: 'none' }}>View site</a>

        {/* ADMIN LANGUAGE - a labelled segmented control, as the design has it.
            The first version was a single unlabelled button showing 中, which
            is the whole control collapsed into one glyph: you could not tell
            it was a switch, what it switched, or what the other option was.
            This is the interface's language, NOT the content's - the content
            language lives on the screens that edit translatable text. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 11, color: '#5f686b', letterSpacing: '.04em' }}>
            {ui === 'zh' ? '介面語言' : 'Admin language'}
          </span>
          <div style={{ display: 'flex', border: '1px solid #c8cfd1', background: '#f3f5f5',
                        borderRadius: 3, overflow: 'hidden' }}>
            <button type="button" onClick={() => setUi('zh')} aria-pressed={ui === 'zh'}
              style={{ padding: '4px 11px', fontSize: 13, cursor: 'pointer', border: 'none',
                       background: ui === 'zh' ? c.teal : 'transparent',
                       color: ui === 'zh' ? '#fff' : '#5b6467',
                       fontWeight: ui === 'zh' ? 600 : 400 }}>中</button>
            <button type="button" onClick={() => setUi('en')} aria-pressed={ui === 'en'}
              style={{ padding: '4px 11px', fontSize: 12, cursor: 'pointer', border: 'none',
                       background: ui === 'en' ? c.teal : 'transparent',
                       color: ui === 'en' ? '#fff' : '#5b6467',
                       fontWeight: ui === 'en' ? 600 : 400, letterSpacing: '.04em' }}>EN</button>
          </div>
        </div>

        <div style={{ width: 1, height: 24, background: '#e2e6e7' }} />

        {/* The signed-in account: initial, name, role - stacked, as designed. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ width: 28, height: 28, borderRadius: '50%', background: c.teal,
                        color: '#fff', display: 'grid', placeItems: 'center',
                        fontSize: 12, fontWeight: 600, flex: 'none' }}>
            {((user && (user.name || user.email)) || '?').trim().charAt(0).toUpperCase()}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.25 }}>
            <span style={{ fontSize: 13, fontWeight: 500 }}>
              {user ? (user.name || user.email) : ''}
            </span>
            <span style={{ fontSize: 11, color: c.muted }}>
              {isAdmin ? (ui === 'zh' ? '管理員' : 'Admin') : (ui === 'zh' ? '職員' : 'Staff')}
            </span>
          </div>
        </div>

        <button onClick={signOut} className="wh-btn" style={{ ...s.btn, ...s.btnQuiet }}>
          {ui === 'zh' ? '登出' : 'Sign out'}
        </button>
      </div>

      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>

        {/* ---- sidebar ---- */}
        <nav style={{ width: 232, flex: 'none', background: '#fbfcfc',
                      borderRight: '1px solid ' + c.line, padding: '14px 0 28px',
                      display: 'flex', flexDirection: 'column', gap: 2,
                      overflowY: 'auto' }}>
          {NAV.map(([group, items]) => {
            /* A group with nothing this account may open is not rendered at
               all - an empty heading is a promise of a screen that is not
               there. */
            const visible = items.filter(i =>
              (!i.adminOnly || isAdmin) && may(i.module, 'view'));
            if (!visible.length) return null;
            return (
              <React.Fragment key={group}>
                <div style={{ padding: '14px 20px 6px', fontSize: 10,
                              letterSpacing: '.12em', textTransform: 'uppercase',
                              color: '#6a7275', fontWeight: 600 }}>{group}</div>
                {visible.map(i => {
                  const on = i.id === route;
                  /* The design swaps which label leads with the admin
                     language; it never hides the other one. */
                  const primary = ui === 'zh' ? i.zh : i.en;
                  const secondary = ui === 'zh' ? i.en : i.zh;
                  const tone = on ? '#0b4f4f' : '#3d4548';
                  /* A real <button>, not the design export's
                     <div role="button" tabindex="0">. It looks identical and
                     brings keyboard activation, focus order and screen-reader
                     semantics for free, rather than re-implementing them with
                     an onKeyDown that only handles two keys. */
                  return (
                    <button key={i.id} type="button"
                      className={on ? '' : 'wh-nav'}
                      onClick={() => setRoute(i.id)}
                      style={{ display: 'flex', alignItems: 'center', gap: 10,
                               cursor: 'pointer', width: '100%', textAlign: 'left',
                               border: 'none', borderRadius: 0, font: 'inherit',
                               padding: '7px 16px 7px ' + (on ? 17 : 20) + 'px',
                               borderLeft: '3px solid ' + (on ? c.teal : 'transparent'),
                               background: on ? '#eaf1f1' : 'transparent',
                               color: tone, fontWeight: on ? 600 : 400 }}>
                      <span style={{ display: 'grid', placeItems: 'center',
                                     width: 16, flex: 'none', opacity: .85 }}>
                        <Icon paths={i.icon} color={tone} />
                      </span>
                      {/* STACKED, not inline. The two labels sit one above the
                          other with line-height 1.25 - putting them side by
                          side is what made "有效成份檢測 Ingredient testing"
                          wrap raggedly across two lines. */}
                      <span style={{ flex: 1, minWidth: 0, display: 'flex',
                                     flexDirection: 'column', lineHeight: 1.25 }}>
                        <span style={{ fontSize: 13.5 }}>{primary}</span>
                        <span style={{ fontSize: 10.5, color: '#5f686b',
                                       letterSpacing: '.01em', fontWeight: 400 }}>
                          {secondary}
                        </span>
                      </span>
                      {i.badge ? (
                        <span style={{ fontSize: 10.5, fontWeight: 600, padding: '1px 6px',
                                       borderRadius: 9, flex: 'none',
                                       background: i.id === 'enquiries' ? c.maroon : '#e8ecec',
                                       color: i.id === 'enquiries' ? '#fff' : c.muted }}>
                          {i.badge}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </React.Fragment>
            );
          })}
        </nav>

        {/* ---- the screen ---- */}
        {/* `key={route}` restarts the fade on every screen change - without it
            React reuses the element and the animation plays once, on load. */}
        <main style={{ flex: 1, minWidth: 0, overflow: 'auto' }}>
          <div key={route} className="wh-fade"
               style={{ padding: route === 'pages' ? 0 : '26px 30px 48px',
                        maxWidth: route === 'pages' ? 'none' : 1180,
                        height: route === 'pages' ? '100%' : 'auto' }}>
            {body}
          </div>
        </main>
      </div>

      {toast && (
        <div className="wh-fade-fast" style={{ position: 'fixed', bottom: 20, left: '50%', transform: 'translateX(-50%)',
                      background: c.ink, color: '#fff', padding: '11px 18px', borderRadius: 3,
                      fontSize: 13.5, maxWidth: 560, boxShadow: '0 4px 14px rgba(0,0,0,.18)' }}>
          {toast}
        </div>
      )}
    </div>
  );
}
