/* The eight screens that were "in the next batch".
 *
 * THE ONE THAT MATTERS MOST - the four content modules. Research, Testing,
 * Booklet and Article edit a `card-grid` section's `items` array, which lives
 * INSIDE the page tree, not in a collection of its own. P12-T4 will move them
 * into collections so a section reads them with `source:` the way
 * faq-accordion reads faq.json - but that is a data migration that changes
 * published HTML and needs a visual re-diff to be safe.
 *
 * Editing the tree directly needs none of that. It is the same array, saved
 * through the same PUT /api/pages/:slug that Puck uses, with the same If-Match
 * precondition - so two people cannot silently overwrite each other (409).
 * The screen is real, the risk is nil, and the migration becomes an internal
 * refactor later rather than a prerequisite now.
 */
import React, { useState, useEffect } from 'react';
import * as api from './api.js';
import { c, s } from './tokens.js';
import { LangPicker } from './screens.jsx';

const PRIMARY = 'zh';
const readLang = (v, lang) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return lang === PRIMARY ? v : '';
  return v[lang] || '';
};
const writeLang = (v, lang, next) => {
  const base = (v && typeof v === 'object') ? { ...v } : (v ? { [PRIMARY]: v } : {});
  base[lang] = next;
  return base;
};

const Head = ({ title, sub, right }) => (
  <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, marginBottom: 18 }}>
    <div style={{ flex: 1 }}>
      <h1 style={{ margin: 0, fontSize: 21, fontWeight: 600 }}>{title}</h1>
      {sub && <div style={{ color: c.muted, fontSize: 13.5, marginTop: 3 }}>{sub}</div>}
    </div>
    {right}
  </div>
);
const Loading = () => <div style={{ color: c.muted, fontSize: 13.5 }}>Loading…</div>;
const Err = ({ e }) => <div style={{ color: c.danger, fontSize: 13.5 }}>{String(e)}</div>;

/* --------------------------------------------- the four content modules -- */
/* Which page tree, and which section inside it, each module edits. Taken from
   the trees themselves, not guessed: research has TWO card-grids, so it names
   the index. */
const CONTENT_SOURCE = {
  research: { slug: 'research', section: 2, title: 'Research Report',
              sub: 'Journal and university studies listed on 研究報告' },
  testing:  { slug: 'testing',  section: 1, title: 'Ingredient testing',
              sub: 'Per-batch test reports listed on 有效成份檢測' },
  booklet:  { slug: 'brochure', section: 1, title: 'Booklet',
              sub: 'Brochure pages listed on 小册子' },
  article:  { slug: 'articles', section: 1, title: 'Article',
              sub: 'WeChat articles listed on 微信發表文章' }
};

function ContentList({ moduleId, may, say }) {
  const src = CONTENT_SOURCE[moduleId];
  const [tree, setTree] = useState(null);
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lang, setContentLang] = useState(PRIMARY);
  const editable = may('cases', 'edit');

  const load = () => {
    api.loadPage(src.slug)
      .then(t => {
        setTree(t);
        const sec = t.sections[src.section];
        setItems(((sec && sec.fields && sec.fields.items) || []).map(x => ({ ...x })));
        setDirty(false);
      })
      .catch(e => setError(e.message));
  };
  useEffect(() => { setItems(null); setTree(null); setError(''); load(); }, [moduleId]);

  const edit = (i, key, value) => {
    const next = items.slice(); next[i] = { ...next[i], [key]: value };
    setItems(next); setDirty(true);
  };
  const move = (i, by) => {
    const j = i + by; if (j < 0 || j >= items.length) return;
    const next = items.slice();
    [next[i], next[j]] = [next[j], next[i]];
    setItems(next); setDirty(true);
  };
  const remove = i => {
    const next = items.slice(); next.splice(i, 1); setItems(next); setDirty(true);
  };
  const add = () => {
    setItems(items.concat([{ title: { zh: '' }, href: '' }])); setDirty(true);
  };

  const save = async () => {
    setBusy(true);
    try {
      /* The WHOLE tree goes back, with only this section's items replaced -
         the save must not drop a field it never showed (finding 25). */
      const next = { ...tree, sections: tree.sections.slice() };
      const sec = { ...next.sections[src.section] };
      sec.fields = { ...sec.fields, items };
      next.sections[src.section] = sec;
      const r = await api.savePage(src.slug, next);
      setTree({ ...next, updatedAt: r.updatedAt });
      setDirty(false);
      say('Saved ' + items.length + ' item(s). Goes live when you publish.');
    } catch (err) {
      if (api.isConflict(err)) {
        say('Someone else changed this page since you opened it. Reloading their version — your change was not saved.');
        load();
      } else say(err.message);
    }
    setBusy(false);
  };

  /* A failed load still renders the heading. The first version returned a
     bare error line, so a missing page produced a screen with no <h1> at all -
     indistinguishable from a screen that silently rendered nothing, which is
     precisely what the walk in scripts/test-admin.js is there to catch. */
  if (error) return (
    <div style={{ maxWidth: 880 }}>
      <Head title={src.title} sub={src.sub} />
      <div style={{ ...s.panel, padding: 20, fontSize: 13.5 }}>
        <div style={{ color: c.danger, marginBottom: 6 }}>{String(error)}</div>
        <div style={{ color: c.muted }}>
          This screen edits the <code>{src.slug}</code> page. If that page is not in the
          database, seed it with <code>npm run seed</code>.
        </div>
      </div>
    </div>
  );
  if (!items) return <><Head title={src.title} sub={src.sub} /><Loading /></>;

  /* Which fields this list actually uses - taken from the data, so a list
     with images shows an image box and one without does not. */
  const keys = Array.from(new Set(items.flatMap(i => Object.keys(i))))
    .filter(k => k !== 'aria');

  return (
    <div style={{ maxWidth: 880 }}>
      <Head title={src.title} sub={src.sub + ' · ' + items.length + ' item(s)'}
        right={editable && (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            {dirty && <span style={{ color: c.warn, fontSize: 12.5 }}>Goes live when you publish</span>}
            <button onClick={add} className="wh-btn" style={s.btn}>Add item</button>
            <button onClick={save} disabled={!dirty || busy}
                    className="wh-btn-primary" style={{ ...s.btn, ...s.btnPrimary, opacity: dirty ? 1 : .5 }}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        )} />
      <LangPicker lang={lang} onChange={setContentLang} />

      {items.map((it, i) => (
        <div key={i} className="wh-card wh-fade-fast" style={{ ...s.panel, padding: 16, marginBottom: 12 }}>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <span style={{ color: c.muted, fontSize: 12, flex: 1 }}>Item {i + 1}</span>
            {editable && <>
              <button className="wh-btn" style={{ ...s.btn, ...s.btnQuiet }} onClick={() => move(i, -1)}>Move up</button>
              <button className="wh-btn" style={{ ...s.btn, ...s.btnQuiet }} onClick={() => move(i, 1)}>Move down</button>
              <button className="wh-btn-danger" style={{ ...s.btn, ...s.btnQuiet, color: c.danger }}
                      onClick={() => remove(i)}>Delete</button>
            </>}
          </div>
          {keys.map(k => {
            const v = it[k];
            const perLang = v && typeof v === 'object';
            const long = k === 'text';
            return (
              <div key={k} style={{ marginBottom: 9 }}>
                <label style={s.label}>{k}</label>
                {/* `perLang` is false for href and icon - a URL and a CSS class
                    have no language, and writing them through writeLang would
                    turn a string into { zh: … } on the first save. The language
                    applies to the text fields only. */}
                {long ? (
                  <textarea style={{ ...s.input, minHeight: 62 }} disabled={!editable}
                    value={perLang ? readLang(v, lang) : (v || '')}
                    onChange={e => edit(i, k, perLang ? writeLang(v, lang, e.target.value) : e.target.value)} />
                ) : (
                  <input style={s.input} disabled={!editable}
                    value={perLang ? readLang(v, lang) : (v || '')}
                    onChange={e => edit(i, k, perLang ? writeLang(v, lang, e.target.value) : e.target.value)} />
                )}
              </div>
            );
          })}
        </div>
      ))}
      <p style={{ color: c.muted, fontSize: 12.5 }}>
        These items live in the <code>{src.slug}</code> page. Saving uses the same
        precondition the page editor does, so if someone else edits this page while
        you have it open you are told rather than silently overwriting them.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------ media library */
function Media() {
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { api.media().then(setD).catch(e => setError(e.message)); }, []);
  if (error) return <Err e={error} />;
  if (!d) return <Loading />;

  const shown = d.assets.filter(a => !q || a.key.toLowerCase().includes(q.toLowerCase()));
  const isImg = t => /^image\//.test(t || '');

  return (
    <div>
      <Head title="Media library"
        sub={d.count + ' assets · ' + (d.bytes / 1048576).toFixed(1) + ' MB · on your own storage'}
        right={<input placeholder="Search…" value={q} onChange={e => setQ(e.target.value)}
                      style={{ ...s.input, width: 220 }} />} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 12 }}>
        {shown.map(a => (
          <div key={a.key} className="wh-card wh-fade-fast" style={{ ...s.panel, overflow: 'hidden' }}>
            <div style={{ height: 118, background: c.hover, display: 'flex',
                          alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
              {isImg(a.type)
                ? <img src={a.url} alt="" loading="lazy"
                       style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
                : <span style={{ color: c.muted, fontSize: 12 }}>{(a.type || '').split('/')[1] || 'file'}</span>}
            </div>
            <div style={{ padding: 10, fontSize: 11.5, lineHeight: 1.5 }}>
              <div style={{ wordBreak: 'break-all' }}>{a.key}</div>
              <div style={{ color: c.muted }}>{(a.bytes / 1024).toFixed(0)} KB</div>
              <div style={{ color: c.muted }}>
                {a.usedIn.length ? 'used in ' + a.usedIn.length + ' place(s)'
                                 : <span style={{ color: c.warn }}>not referenced</span>}
              </div>
              <button style={{ ...s.btn, ...s.btnQuiet, paddingLeft: 0 }}
                onClick={() => { try { navigator.clipboard.writeText(a.url); } catch (e) {} }}>
                Copy link
              </button>
            </div>
          </div>
        ))}
      </div>
      <p style={{ color: c.muted, fontSize: 12.5, marginTop: 14 }}>
        Uploading is not here yet: writing to the bucket needs the storage credentials on the
        server and a file-type allowlist, which is Phase 17's upload validation.
      </p>
    </div>
  );
}

/* ---------------------------------------------------- missing translations */
function Translations() {
  const [lang, setLang] = useState('en');
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { setD(null); api.translations(lang).then(setD).catch(e => setError(e.message)); }, [lang]);
  if (error) return <Err e={error} />;

  return (
    <div style={{ maxWidth: 900 }}>
      <Head title="Missing translations"
        sub={d ? d.done + ' of ' + d.total + ' fields translated' : ''}
        right={
          <select value={lang} onChange={e => setLang(e.target.value)} style={{ ...s.input, width: 'auto' }}>
            {['en', 'de', 'es', 'fr', 'ja', 'ru'].map(l => <option key={l} value={l}>{l}</option>)}
          </select>
        } />
      {!d ? <Loading /> : (
        <>
          <div style={{ ...s.panel, padding: 16, marginBottom: 14 }}>
            <div style={{ height: 8, background: c.lineSoft, borderRadius: 999, overflow: 'hidden' }}>
              <div style={{ width: (d.total ? (d.done / d.total) * 100 : 0) + '%',
                            height: '100%', background: c.teal, transition: 'width .18s ease' }} />
            </div>
            <div style={{ marginTop: 8, fontSize: 13 }}>
              <strong>{d.missing}</strong> field(s) still fall back to Chinese.
              <span style={{ color: c.muted }}> That is correct behaviour, not an error —
                the site shows the Chinese where a translation is missing.</span>
            </div>
          </div>
          {d.groups.filter(g => g.total > g.done).map(g => (
            <div key={g.where} style={{ ...s.panel, marginBottom: 10 }}>
              <div style={s.panelHead}>
                {g.where}
                <span style={{ color: c.muted, fontWeight: 400, marginLeft: 8 }}>
                  {g.done} of {g.total}
                </span>
              </div>
              <div style={{ padding: '8px 16px 12px' }}>
                {g.missing.map((m, i) => (
                  <div key={i} style={{ fontSize: 12.5, padding: '3px 0', display: 'flex', gap: 12 }}>
                    <code style={{ color: c.muted, minWidth: 220 }}>{m.at}</code>
                    <span>{m.zh}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/* --------------------------------------------------------- publish history */
function Versions() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.publishHistory().then(setRows).catch(e => setError(e.message)); }, []);
  if (error) return <Err e={error} />;
  if (!rows) return <Loading />;
  return (
    <div style={{ maxWidth: 820 }}>
      <Head title="Version history" sub={rows.length + ' publish attempt(s)'} />
      <div style={{ ...s.panel, padding: rows.length ? 0 : 16 }}>
        {rows.length ? (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={s.th}>When</th><th style={s.th}>Who</th><th style={s.th}>Result</th>
            </tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i} className="wh-row">
                <td style={s.td}>{new Date(r.at).toLocaleString()}</td>
                <td style={s.td}>{r.by}</td>
                <td style={{ ...s.td, color: r.ok ? c.ok : c.danger }}>
                  {r.ok ? 'Started' : r.status}
                  {r.error && <div style={{ color: c.muted, fontSize: 12 }}>{r.error}</div>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        ) : <span style={{ color: c.muted, fontSize: 13.5 }}>Nothing has been published from the admin yet.</span>}
      </div>
      <p style={{ color: c.muted, fontSize: 12.5, marginTop: 12 }}>
        Restoring an old version is not here. Every publish is a commit, so going back means moving
        the site's history backwards — a git operation, not a web request. Ask your developer.
      </p>
    </div>
  );
}

/* ---------------------------------------------------------------- enquiries */
function Enquiries() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.enquiries().then(setRows).catch(e => setError(e.message)); }, []);
  if (error) return <Err e={error} />;
  if (!rows) return <Loading />;
  return (
    <div style={{ maxWidth: 820 }}>
      <Head title="Enquiries" sub={rows.length + ' enquiry(ies)'} />
      <div style={{ ...s.panel, padding: rows.length ? 0 : 16 }}>
        {rows.length ? rows.map((r, i) => (
          <div key={i} style={{ ...s.td }}>
            <div style={{ display: 'flex', gap: 14, marginBottom: 4 }}>
              <strong>{r.name || 'Anonymous'}</strong>
              <span style={{ color: c.muted }}>{r.contact}</span>
              <span style={{ flex: 1 }} />
              <span style={{ color: c.muted, fontSize: 12 }}>{new Date(r.at).toLocaleString()}</span>
            </div>
            <div>{r.message}</div>
          </div>
        )) : (
          <span style={{ color: c.muted, fontSize: 13.5 }}>
            No enquiries yet. The screen and the endpoint are ready; the public contact form that
            posts to it is Phase 15, so nothing can arrive until that ships.
          </span>
        )}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- settings */
function Settings({ say }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.settings().then(r => { setD(r); setDraft(JSON.stringify(r.values, null, 2)); })
      .catch(e => setError(e.message));
  }, []);
  if (error) return <Err e={error} />;
  if (!d) return <Loading />;

  const save = async () => {
    let parsed;
    try { parsed = JSON.parse(draft); }
    catch (e) { return say('That is not valid JSON: ' + e.message); }
    setBusy(true);
    try { const r = await api.saveSettings(parsed); say('Saved ' + r.touched + ' setting group(s).'); }
    catch (e) { say(e.message); }
    setBusy(false);
  };

  return (
    <div style={{ maxWidth: 760 }}>
      <Head title="Site settings" sub={'Editable groups: ' + d.editable.join(', ')}
        right={d.writable && (
          <button onClick={save} disabled={busy} className="wh-btn-primary" style={{ ...s.btn, ...s.btnPrimary }}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        )} />
      {!d.writable && (
        <div style={{ ...s.panel, padding: 12, marginBottom: 14, fontSize: 13,
                      background: '#fdf8ea', borderColor: '#e4d7b0', color: c.warn }}>
          This server has a read-only filesystem, so settings cannot be saved from here.
          Edit <code>data/site.json</code> and publish.
        </div>
      )}
      <div style={{ ...s.panel, padding: 14 }}>
        <textarea value={draft} onChange={e => setDraft(e.target.value)} disabled={!d.writable}
          style={{ ...s.input, minHeight: 360, fontFamily: 'ui-monospace, monospace', fontSize: 12.5 }} />
      </div>
      <p style={{ color: c.muted, fontSize: 12.5, marginTop: 10 }}>
        Only the site's text and chat wording are editable here. The media contract and the host
        declarations in the same file are what the publish gates check against — an admin form is
        not the place to edit the thing that decides whether a deploy is allowed.
      </p>
    </div>
  );
}

export const SCREENS2 = {
  research: p => <ContentList {...p} moduleId="research" />,
  testing:  p => <ContentList {...p} moduleId="testing" />,
  booklet:  p => <ContentList {...p} moduleId="booklet" />,
  article:  p => <ContentList {...p} moduleId="article" />,
  media: Media,
  translations: Translations,
  versions: Versions,
  enquiries: Enquiries,
  settings: Settings
};
