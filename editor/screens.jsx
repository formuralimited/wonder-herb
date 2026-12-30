/* The admin's screens - P11-T2b.
 *
 * Every screen here talks to a route that already existed. The backend was
 * finished first precisely so these are wiring and not invention.
 *
 * ONE RULE RUNS THROUGH ALL OF THEM: a list is saved WHOLE, through
 * POST /api/cms?type=…, and the server merges language maps rather than
 * letting a plain string flatten one (finding 25, `protectLangMaps`). So an
 * edit box that shows Chinese must send back the whole per-language object
 * with only that language changed - which is what `setLang` below does. Send a
 * bare string and the server rescues it, but it tells you it had to, and
 * relying on being rescued is not a design.
 */
import React, { useState, useEffect } from 'react';
import * as api from './api.js';
import { c, s, font } from './tokens.js';

const PRIMARY = 'zh';

/* A field is either a plain string or { zh, en, … }. Read one language out of
   it without losing the rest. */
const readLang = (v, lang) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return lang === PRIMARY ? v : '';
  return v[lang] || '';
};
/* Write one language back, KEEPING every other language that was there. */
const setLang = (v, lang, next) => {
  const base = (v && typeof v === 'object') ? { ...v } : (v ? { [PRIMARY]: v } : {});
  base[lang] = next;
  return base;
};

/* ------------------------------------------------------------- scaffolding */
/* THE CONTENT LANGUAGE, as opposed to the admin's own.
 *
 * The header's 中 / EN switches the INTERFACE. It does not - and should not -
 * change which language of the CONTENT you are editing: a Chinese-speaking
 * editor may well be writing the English text. Those are two different
 * questions and the admin got one control for both, so switching to EN left
 * every editable box in Chinese and looked broken.
 *
 * Every screen that edits translatable text carries this. Screens that had no
 * switch at all were not neutral about it - they were hard-wired to Chinese,
 * so the English copy on those pages could not be reached from the admin.
 */
export function LangPicker({ lang, onChange }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <label style={s.label}>Content language</label>
      <select value={lang} onChange={e => onChange(e.target.value)}
              style={{ ...s.input, width: 'auto' }}>
        <option value="zh">中文</option>
        <option value="en">English</option>
      </select>
    </div>
  );
}

export function NotBuilt({ title, why }) {
  return (
    <div style={{ ...s.panel, padding: 28, maxWidth: 620 }}>
      <h2 style={{ margin: '0 0 10px', fontSize: 18 }}>{title}</h2>
      <p style={{ margin: '0 0 6px', color: c.muted, fontSize: 14, lineHeight: 1.6 }}>
        This screen is in the next batch of designs.
      </p>
      {why && (
        <p style={{ margin: 0, color: c.muted, fontSize: 13, lineHeight: 1.6 }}>
          <strong style={{ color: c.ink }}>Why not yet:</strong> {why}
        </p>
      )}
    </div>
  );
}

export const Denied = () => (
  <div style={{ ...s.panel, padding: 28, maxWidth: 520 }}>
    <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>Not your area</h2>
    <p style={{ margin: 0, color: c.muted, fontSize: 14 }}>
      Your account does not have access to this screen. Ask an administrator if you need it.
    </p>
  </div>
);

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

/* A hook for "load a list, let it be edited, save it whole". */
function useList(type) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    api.listOf(type).then(r => setRows(Array.isArray(r) ? r : []))
      .catch(e => setError(e.message));
  }, [type]);
  return { rows, setRows: r => { setRows(r); setDirty(true); }, error, dirty, setDirty };
}

/* WHAT TO TELL SOMEONE AFTER A SAVE, decided by what the server reports.
 *
 * Pages render on demand now, so a content save reaches the public the moment
 * the cache is cleared - and POST /api/cms clears it and says so in `cache`.
 * Three outcomes, three different sentences, because they call for three
 * different actions from the person reading them:
 *
 *   cleared              it is live; do nothing
 *   skipped (not         it is saved, and the live site will not show it until
 *   configured)          someone finishes setting up cache purging
 *   NOT CLEARED: …       it is saved and the site is serving a stale page;
 *                        that is a fault, and saying "done" would hide it
 */
export function liveWording(r) {
  const cache = r && r.cache;
  if (cache === 'cleared') return 'The website is showing it now.';
  if (!cache) return 'Saved.';
  if (String(cache).indexOf('NOT CLEARED') === 0) {
    return 'Saved — but the website is still showing the old version (' +
           String(cache).replace('NOT CLEARED: ', '') + ').';
  }
  return 'Saved. The website updates when cache clearing is switched on.';
}

function SaveBar({ dirty, onSave, busy, note }) {
  if (!dirty) return note ? <span style={{ color: c.muted, fontSize: 12.5 }}>{note}</span> : null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <span style={{ color: c.warn, fontSize: 12.5 }}>Not saved yet</span>
      <button onClick={onSave} disabled={busy} className="wh-btn-primary" style={{ ...s.btn, ...s.btnPrimary }}>
        {busy ? 'Saving…' : 'Save'}
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------- modal */
/* A dialog, because adding a product asks for several fields at once and a
   row of empty inputs appearing in the table gives no way to cancel and no
   way to tell "not filled in yet" from "deliberately blank".
   Escape closes it, the backdrop closes it, and the first field takes focus -
   the three things people try without being told. */
function Modal({ title, children, onClose, footer, width }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div onClick={onClose}
         style={{ position: 'fixed', inset: 0, background: 'rgba(22,27,31,.42)',
                  display: 'grid', placeItems: 'center', zIndex: 50, padding: 20 }}>
      <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true"
           className="wh-fade-fast"
           style={{ ...s.panel, width: width || 520, maxWidth: '100%',
                    maxHeight: '90vh', display: 'flex', flexDirection: 'column',
                    boxShadow: '0 10px 40px rgba(0,0,0,.22)' }}>
        <div style={{ ...s.panelHead, display: 'flex', alignItems: 'center' }}>
          <span style={{ flex: 1 }}>{title}</span>
          <button type="button" onClick={onClose} className="wh-btn"
                  style={{ ...s.btn, ...s.btnQuiet, fontSize: 16, lineHeight: 1 }}
                  aria-label="Close">&times;</button>
        </div>
        <div style={{ padding: 16, overflowY: 'auto' }}>{children}</div>
        {footer && (
          <div style={{ padding: '12px 16px', borderTop: '1px solid ' + c.lineSoft,
                        display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

const Field = ({ label, hint, children }) => (
  <div style={{ marginBottom: 13 }}>
    <label style={s.label}>{label}</label>
    {children}
    {hint && <div style={{ color: c.muted, fontSize: 11.5, marginTop: 3 }}>{hint}</div>}
  </div>
);

/* ADD A PRODUCT.
 *
 * Shared by the Products screen and the Inventory screen, which want the same
 * thing from two directions: Products is adding something to sell, Inventory
 * is adding something to count. `mode` changes which fields lead and what the
 * button says - not what gets created, because there is one catalogue and a
 * second way to create a product would be a second definition of one.
 *
 * WHAT IT PROMISES, said on the dialog rather than in a comment nobody reads:
 * the product is created but is NOT on the website until someone ticks "Show
 * on the website". Nothing else in this admin can create something invisible,
 * so the screen has to say so.
 */
function AddProduct({ mode, onClose, onAdded, say }) {
  const inventory = mode === 'inventory';
  const [f, setF] = useState({ sku: '', title: '', price: '', openingStock: inventory ? '0' : '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k, v) => setF(prev => ({ ...prev, [k]: v }));

  const submit = async e => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      /* The title goes as a per-language object, never a bare string
         (non-negotiable 6). The server would rescue a string into zh, but
         relying on being rescued is not a design. */
      const r = await api.addProduct({
        sku: f.sku.trim(),
        title: { [PRIMARY]: f.title.trim() },
        price: f.price.trim(),
        openingStock: f.openingStock
      });
      say('Added ' + r.product.sku + '. It is not on the website yet — tick "On site" when it is ready.');
      onAdded(r.product);
      onClose();
    } catch (err) {
      /* Shown IN the dialog, next to the fields that caused it, with what the
         person typed still there. A toast would vanish and take the form with
         it, and "there is already a product with that SKU" is the one message
         they need while retyping the SKU. */
      setError(err.message || 'Could not add it.');
      setBusy(false);
    }
  };

  return (
    <Modal title={inventory ? 'Add a stock item' : 'Add a product'} onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="wh-btn" style={s.btn}>Cancel</button>
          <button type="submit" form="wh-add-product" disabled={busy}
                  className="wh-btn-primary" style={{ ...s.btn, ...s.btnPrimary }}>
            {busy ? 'Adding…' : (inventory ? 'Add stock item' : 'Add product')}
          </button>
        </>
      }>
      <form id="wh-add-product" onSubmit={submit}>
        <Field label="SKU" hint="The code this product is known by everywhere — the cart, the stock ledger and the website all use it. Letters, numbers, dots and dashes; no spaces. It cannot be changed here afterwards.">
          <input style={{ ...s.input, fontFamily: 'ui-monospace, monospace' }} value={f.sku} autoFocus
                 onChange={e => set('sku', e.target.value)} placeholder="WH-XXX-000" required />
        </Field>
        <Field label="Name (中文)" hint="The Chinese name. Other languages are added on the Products screen; until then the site shows this one.">
          <input style={s.input} value={f.title} onChange={e => set('title', e.target.value)} required />
        </Field>
        <Field label="Price (HKD)" hint="Leave empty for a clinic-only product — the site then shows no price rather than showing zero.">
          <input style={{ ...s.input, width: 160 }} value={f.price}
                 onChange={e => set('price', e.target.value)} placeholder="3800.00" />
        </Field>
        <Field label="Opening stock" hint="How many you have right now. Recorded as a stock movement, so it shows in the ledger as where the count came from.">
          <input style={{ ...s.input, width: 120 }} value={f.openingStock}
                 onChange={e => set('openingStock', e.target.value)} placeholder="0" />
        </Field>

        {error && (
          <div style={{ color: c.danger, fontSize: 13, marginBottom: 10 }}>{error}</div>
        )}
        <div style={{ ...s.panel, background: '#f0f7f4', borderColor: '#bfd8cf',
                      padding: 11, fontSize: 12.5, color: '#17795c', lineHeight: 1.55 }}>
          It will <strong>not appear on the website</strong> yet. Add the photo, the description and
          the other languages on the Products screen, then tick <strong>On site</strong> and save.
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- dashboard */
function Dashboard({ pubState, refreshPublish }) {
  const [acts, setActs] = useState(null);
  const [h, setH] = useState(null);
  useEffect(() => {
    api.activity(8).then(setActs).catch(() => setActs([]));
    api.health().then(setH).catch(() => setH(null));
  }, []);

  const waiting = pubState ? pubState.waiting || [] : [];

  return (
    <div style={{ maxWidth: 940 }}>
      <Head title="Dashboard" sub="Your site and business today" />

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
        <div style={s.panel}>
          <div style={s.panelHead}>
            {waiting.length ? 'Unpublished changes' : 'Everything is published'}
          </div>
          <div style={{ padding: 16, fontSize: 13.5, lineHeight: 1.7 }}>
            {waiting.length ? (
              <>
                <p style={{ margin: '0 0 10px', color: c.muted }}>
                  These changes appear on the website only after you publish.
                </p>
                {waiting.map(w => (
                  <div key={w.what} style={{ marginBottom: 4 }}>
                    <strong>{w.count}</strong> in {w.what}
                    {w.slugs && <span style={{ color: c.muted }}> — {w.slugs.join(', ')}</span>}
                  </div>
                ))}
              </>
            ) : <span style={{ color: c.muted }}>The website matches the database.</span>}
          </div>
        </div>

        <div style={s.panel}>
          <div style={s.panelHead}>Last published</div>
          <div style={{ padding: 16, fontSize: 13.5, lineHeight: 1.7 }}>
            {pubState && pubState.lastPublish ? (
              <>
                <div>{new Date(pubState.lastPublish.at).toLocaleString()}</div>
                <div style={{ color: c.muted }}>by {pubState.lastPublish.by}</div>
                <div style={{ color: pubState.lastPublish.ok ? c.ok : c.danger, marginTop: 6 }}>
                  {pubState.lastPublish.ok ? 'Started successfully' : 'Did not start: ' + pubState.lastPublish.status}
                </div>
              </>
            ) : <span style={{ color: c.muted }}>Nothing has been published from here yet.</span>}
            {pubState && !pubState.configured && (
              <div style={{ marginTop: 10, color: c.warn }}>
                Publishing is not switched on yet — GITHUB_REPO and GITHUB_TOKEN are not set.
              </div>
            )}
            <button onClick={refreshPublish} style={{ ...s.btn, ...s.btnQuiet, marginTop: 8, paddingLeft: 0 }}>
              Refresh
            </button>
          </div>
        </div>

        <div style={{ ...s.panel, gridColumn: '1 / -1' }}>
          <div style={s.panelHead}>Recent activity</div>
          <div style={{ padding: acts && acts.length ? 0 : 16 }}>
            {!acts ? <div style={{ padding: 16 }}><Loading /></div>
              : !acts.length ? <span style={{ color: c.muted, fontSize: 13.5 }}>Nothing yet.</span>
              : acts.map((a, i) => (
                <div key={i} className="wh-row" style={{ ...s.td, display: 'flex', gap: 14 }}>
                  <span style={{ color: c.muted, minWidth: 140 }}>
                    {new Date(a.at).toLocaleString()}
                  </span>
                  <span style={{ color: c.teal, minWidth: 80 }}>{a.module}</span>
                  <span style={{ flex: 1 }}>{a.text}</span>
                  <span style={{ color: c.muted }}>{a.by}</span>
                </div>
              ))}
          </div>
        </div>

        {h && (
          <div style={{ ...s.panel, gridColumn: '1 / -1' }}>
            <div style={s.panelHead}>What the database holds</div>
            <div style={{ padding: 16, display: 'flex', gap: 28, fontSize: 13.5, flexWrap: 'wrap' }}>
              {Object.entries(h.counts || {}).map(([k, v]) => (
                <div key={k}>
                  <div style={{ fontSize: 20, fontWeight: 600 }}>{v}</div>
                  <div style={{ color: c.muted, fontSize: 12 }}>{k}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------- products */
function Products({ may, say }) {
  const { rows, setRows, error, dirty, setDirty } = useList('products');
  const [busy, setBusy] = useState(false);
  /* NOT `setLang` - that is the module-level helper that writes one language
     into a per-language field, and a state setter of the same name SHADOWS
     it. The first version did exactly that: `setLang(p.title, lang, value)`
     called React's setter with three arguments, returned undefined, and the
     title was set to undefined - which JSON.stringify omits, so the save
     DELETED the field. Caught by scripts/test-admin.js, which is the whole
     reason that suite asserts against the database and not the screen. */
  const [lang, setContentLang] = useState(PRIMARY);
  const [adding, setAdding] = useState(false);
  const editable = may('products', 'edit');

  const save = async () => {
    setBusy(true);
    try {
      const r = await api.saveList('products', rows);
      setDirty(false);
      /* WHAT THE SAVE ACTUALLY DID, from what the API reports - not a sentence
         written once and left behind. This used to say "Goes live when you
         publish", which was true of the static build and has not been true
         since pages started rendering on demand: the save clears the website's
         cache and the next visitor sees the change. Telling the client to
         press Publish for something already live teaches them the button does
         nothing. And when the purge FAILS the opposite is true and they need
         to know, so the server's own `cache` field is what decides. */
      say(r.notice ? r.notice : 'Saved ' + r.count + ' product(s). ' + liveWording(r));
    } catch (e) { say(e.message); }
    setBusy(false);
  };

  /* A new product is appended locally AND is already in the database - the
     insert happened server-side. Re-marking the list dirty here would be
     wrong: nothing is unsaved. */
  const added = p => { setRows(rows.concat([p])); setDirty(false); };

  const edit = (i, key, value) => {
    const next = rows.slice();
    next[i] = { ...next[i], [key]: value };
    setRows(next);
  };

  if (error) return <Err e={error} />;
  if (!rows) return <Loading />;

  return (
    <div>
      <Head title="Products" sub={rows.length + ' products · identified by SKU'}
        right={
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <select value={lang} onChange={e => setContentLang(e.target.value)} style={{ ...s.input, width: 'auto' }}>
              <option value="zh">中文</option><option value="en">English</option>
            </select>
            {editable && (
              <button onClick={() => setAdding(true)} className="wh-btn" style={s.btn}>
                + Add product
              </button>
            )}
            {editable && <SaveBar dirty={dirty} onSave={save} busy={busy} />}
          </div>
        } />
      {adding && <AddProduct mode="products" say={say}
                             onClose={() => setAdding(false)} onAdded={added} />}
      {lang !== PRIMARY && (
        <div style={{ ...s.panel, padding: 12, marginBottom: 14, fontSize: 13,
                      background: '#fdf8ea', borderColor: '#e4d7b0', color: c.warn }}>
          You are editing another language. Saving changes only this language — Chinese and the others are untouched.
        </div>
      )}
      <div style={{ ...s.panel, overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={s.th}>SKU</th><th style={s.th}>Title</th>
            <th style={s.th}>Price (HKD)</th><th style={s.th}>Status</th><th style={s.th}>Stock</th>
            <th style={s.th}>On site</th>
          </tr></thead>
          <tbody>
            {rows.map((p, i) => (
              <tr key={p.sku || i} className="wh-row">
                <td style={{ ...s.td, fontFamily: 'ui-monospace, monospace', color: c.muted }}>{p.sku}</td>
                <td style={s.td}>
                  <input style={s.input} disabled={!editable}
                    value={readLang(p.title, lang)}
                    placeholder={lang !== PRIMARY ? 'Not translated — the site shows Chinese' : ''}
                    onChange={e => edit(i, 'title', setLang(p.title, lang, e.target.value))} />
                </td>
                <td style={s.td}>
                  <input style={{ ...s.input, width: 110 }} disabled={!editable} value={p.price || ''}
                    onChange={e => edit(i, 'price', e.target.value)} />
                </td>
                <td style={s.td}>
                  <input style={{ ...s.input, width: 130 }} disabled={!editable} value={p.status || ''}
                    onChange={e => edit(i, 'status', e.target.value)} />
                </td>
                <td style={{ ...s.td, color: c.muted }}>
                  {p.stock === undefined || p.stock === null ? '—' : p.stock}
                </td>
                {/* `listed !== false`, not `listed === true`: the products that
                    existed before this field have no `listed` at all and they
                    ARE on the site. Reading it the other way round would show
                    the whole catalogue as hidden and, worse, save it that way. */}
                <td style={s.td}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 7,
                                  fontSize: 12.5, color: c.muted, cursor: editable ? 'pointer' : 'default' }}>
                    <input type="checkbox" disabled={!editable}
                      checked={p.listed !== false}
                      onChange={e => edit(i, 'listed', e.target.checked)} />
                    {p.listed === false ? 'Hidden' : 'Live'}
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p style={{ color: c.muted, fontSize: 12.5, marginTop: 10 }}>
        Stock is changed in Inventory, one movement at a time, so two people cannot overwrite each other.
      </p>
    </div>
  );
}

/* -------------------------------------------------------------------- cases */
function Cases({ may, say }) {
  const { rows, setRows, error, dirty, setDirty } = useList('cases');
  const [busy, setBusy] = useState(false);
  const [lang, setContentLang] = useState(PRIMARY);
  const editable = may('cases', 'edit');

  const save = async () => {
    setBusy(true);
    try { const r = await api.saveList('cases', rows); setDirty(false);
          say('Saved ' + r.count + ' case(s). ' + liveWording(r)); }
    catch (e) { say(e.message); }
    setBusy(false);
  };
  const edit = (i, key, value) => {
    const next = rows.slice(); next[i] = { ...next[i], [key]: value }; setRows(next);
  };

  if (error) return <Err e={error} />;
  if (!rows) return <Loading />;

  /* A CASE IS LANGUAGE-FIRST, and this screen read it the other way round.
     The record is { zh: { title, subtitle, summary, content }, en: { ... } } -
     one block per language - not { title: { zh, en } } like a product.
     Reading r.title gave undefined, so every box rendered EMPTY, and saving
     would have added a junk top-level `title` to all 15 records while leaving
     the real text untouched. The screen looked like it worked.

     It passed the suite because the fixture was written to match this code
     rather than the database - a double shaped to the thing it is testing can
     never contradict it. The fixture now carries the real shape. */
  /* A case is LANGUAGE-FIRST, so the language picks the BLOCK, not the field:
     rows[i][lang] = { title, subtitle, summary, content }. Editing English
     therefore writes r.en and cannot touch r.zh - the separation is in the
     shape itself. */
  const field = (r, k) => ((r && r[lang]) || {})[k] || '';
  const setField = (i, k, value) => {
    const r = rows[i];
    const block = { ...((r && r[lang]) || {}), [k]: value };
    edit(i, lang, block);
  };

  return (
    <div style={{ maxWidth: 900 }}>
      <Head title="Typical Cases" sub={rows.length + ' case studies'}
        right={editable && <SaveBar dirty={dirty} onSave={save} busy={busy} />} />
      <LangPicker lang={lang} onChange={setContentLang} />
      {rows.map((r, i) => (
        <div key={i} className="wh-card wh-fade-fast" style={{ ...s.panel, padding: 16, marginBottom: 12 }}>
          <label style={s.label}>Title</label>
          <input style={{ ...s.input, marginBottom: 10 }} disabled={!editable}
            value={field(r, 'title')}
            onChange={e => setField(i, 'title', e.target.value)} />
          <label style={s.label}>Subtitle</label>
          <input style={{ ...s.input, marginBottom: 10 }} disabled={!editable}
            value={field(r, 'subtitle')}
            onChange={e => setField(i, 'subtitle', e.target.value)} />
          <label style={s.label}>Summary</label>
          <textarea style={{ ...s.input, minHeight: 72 }} disabled={!editable}
            value={field(r, 'summary')}
            onChange={e => setField(i, 'summary', e.target.value)} />
          <div style={{ color: c.muted, fontSize: 12, marginTop: 8 }}>
            Editing the {lang === 'zh' ? 'Chinese' : 'English'}. The other languages in this
            record are untouched by a save.
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------------- faq */
function Faq({ may, say }) {
  const { rows, setRows, error, dirty, setDirty } = useList('faq');
  const [busy, setBusy] = useState(false);
  const [lang, setContentLang] = useState(PRIMARY);
  const editable = may('faq', 'edit');

  const save = async () => {
    setBusy(true);
    try { const r = await api.saveList('faq', rows); setDirty(false);
          say('Saved ' + r.count + ' question(s). ' + liveWording(r)); }
    catch (e) { say(e.message); }
    setBusy(false);
  };
  const edit = (i, key, value) => {
    const next = rows.slice(); next[i] = { ...next[i], [key]: value }; setRows(next);
  };

  if (error) return <Err e={error} />;
  if (!rows) return <Loading />;

  return (
    <div style={{ maxWidth: 860 }}>
      <Head title="Frequently Asked Questions"
        sub={rows.length + ' questions · the page and its Google FAQ data both come from this list'}
        right={editable && <SaveBar dirty={dirty} onSave={save} busy={busy} />} />
      <LangPicker lang={lang} onChange={setContentLang} />
      {rows.map((r, i) => (
        <div key={i} className="wh-card wh-fade-fast" style={{ ...s.panel, padding: 16, marginBottom: 12 }}>
          <label style={s.label}>Question</label>
          <input style={{ ...s.input, marginBottom: 10 }} disabled={!editable}
            value={readLang(r.q || r.question, lang)}
            onChange={e => edit(i, r.q !== undefined ? 'q' : 'question',
                               setLang(r.q || r.question, lang, e.target.value))} />
          <label style={s.label}>Answer</label>
          <textarea style={{ ...s.input, minHeight: 80 }} disabled={!editable}
            value={readLang(r.a || r.answer, lang)}
            onChange={e => edit(i, r.a !== undefined ? 'a' : 'answer',
                               setLang(r.a || r.answer, lang, e.target.value))} />
        </div>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- homepage */
/* THIS SCREEN USED TO EDIT NOTHING.
 *
 * It read the `homepage` collection - notice_badge, hero_title, cta_1 and
 * seven more - and saved happily. No page renders that collection. The
 * homepage was migrated to a page tree at Phase 9, and its text moved into
 * the tree's own sections; `data/homepage.json` is what the OLD client-side
 * index.html used and is now dead data.
 *
 * Proved rather than assumed: rendering index.json with hero_title,
 * notice_badge and cta_1 all replaced by markers produces output BYTE
 * IDENTICAL to rendering it untouched, and no marker appears anywhere in the
 * page. The client could have retyped the headline, saved, published, and
 * watched the site not change, with every screen reporting success.
 *
 * So it now edits the real thing: section 0 of the `index` tree, the hero,
 * the same way the four content modules edit their sections. Those fields
 * ARE per-language maps, so this screen has a content-language switch - the
 * old one had none, because plain strings have no language to switch.
 */
const HOME_SOURCE = { slug: 'index', section: 0 };

/* Human labels. The old screen printed the raw key - a client reading
   "headingAccent" has to guess, and `notice_badge` named a thing that is not
   on the page at all. Only fields the hero actually has are listed; one that
   is absent from the tree is skipped rather than invented. */
const HOME_FIELDS = [
  ['badge',         'Badge above the headline'],
  ['heading',       'Headline'],
  ['headingAccent', 'Headline accent (the coloured part)'],
  ['headingLine2',  'Headline, second line'],
  ['body',          'Intro paragraph']
];

function Homepage({ may, say }) {
  const [tree, setTree] = useState(null);
  const [fields, setFields] = useState(null);
  const [stats, setStats] = useState([]);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lang, setContentLang] = useState(PRIMARY);
  const editable = may('homepage', 'edit');

  const load = () => {
    api.loadPage(HOME_SOURCE.slug)
      .then(t => {
        setTree(t);
        const sec = (t.sections || [])[HOME_SOURCE.section] || {};
        setFields({ ...(sec.fields || {}) });
        setStats(((sec.fields && sec.fields.stats) || []).map(x => ({ ...x })));
        setDirty(false);
      })
      .catch(e => setError(e.message));
  };
  useEffect(load, []);

  const edit = (key, value) => {
    setFields(f => ({ ...f, [key]: setLang(f[key], lang, value) }));
    setDirty(true);
  };
  const editStat = (i, key, value) => {
    const next = stats.slice();
    next[i] = { ...next[i], [key]: setLang(next[i][key], lang, value) };
    setStats(next); setDirty(true);
  };

  const save = async () => {
    setBusy(true);
    try {
      /* The WHOLE tree goes back with only this section's fields replaced, so
         the save cannot drop a field it never showed (finding 25). */
      const next = { ...tree, sections: (tree.sections || []).slice() };
      const sec = { ...next.sections[HOME_SOURCE.section] };
      sec.fields = { ...sec.fields, ...fields, stats: stats };
      next.sections[HOME_SOURCE.section] = sec;
      const r = await api.savePage(HOME_SOURCE.slug, next);
      setTree({ ...next, updatedAt: r.updatedAt });
      setDirty(false);
      say('Saved the homepage text.');
    } catch (err) {
      if (api.isConflict(err)) {
        say('Someone else changed the homepage since you opened it. Reloading their version — your change was not saved.');
        load();
      } else say(err.message);
    }
    setBusy(false);
  };

  if (error) return (
    <div style={{ maxWidth: 820 }}>
      <Head title="Homepage text" sub="The headline block on the home page" />
      <div style={{ ...s.panel, padding: 20, fontSize: 13.5 }}>
        <div style={{ color: c.danger, marginBottom: 6 }}>{String(error)}</div>
        <div style={{ color: c.muted }}>
          This screen edits the <code>index</code> page. If that page is not in the
          database, seed it with <code>npm run seed</code>.
        </div>
      </div>
    </div>
  );
  if (!fields) return <Loading />;

  const present = HOME_FIELDS.filter(([k]) => k in fields);

  return (
    <div style={{ maxWidth: 820 }}>
      <Head title="Homepage text" sub="The headline block on the home page"
        right={editable && <SaveBar dirty={dirty} onSave={save} busy={busy} />} />
      <div style={{ ...s.panel, padding: 16 }}>
        <div style={{ marginBottom: 14 }}>
          <label style={s.label}>Content language</label>
          <select value={lang} onChange={e => setContentLang(e.target.value)}
                  style={{ ...s.input, width: 'auto' }}>
            <option value="zh">中文</option>
            <option value="en">English</option>
          </select>
        </div>

        {present.map(([k, label]) => (
          <div key={k} style={{ marginBottom: 14 }}>
            <label style={s.label}>{label}</label>
            <textarea style={{ ...s.input, minHeight: 56 }} disabled={!editable}
              value={readLang(fields[k], lang)}
              onChange={e => edit(k, e.target.value)} />
          </div>
        ))}

        {stats.length > 0 && (
          <div style={{ marginTop: 18 }}>
            <label style={s.label}>Figures under the headline</label>
            {stats.map((st, i) => (
              <div key={i} style={{ display: 'flex', gap: 10, marginBottom: 8 }}>
                <input style={{ ...s.input, flex: '0 0 140px' }} disabled={!editable}
                  placeholder="Figure" value={readLang(st.number, lang)}
                  onChange={e => editStat(i, 'number', e.target.value)} />
                <input style={{ ...s.input, flex: 1 }} disabled={!editable}
                  placeholder="What it means" value={readLang(st.label, lang)}
                  onChange={e => editStat(i, 'label', e.target.value)} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- inventory */
function Inventory({ may, say }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [adding, setAdding] = useState(false);
  const editable = may('inventory', 'edit');

  const load = () => api.listOf('products').then(r => setRows(Array.isArray(r) ? r : [])).catch(e => setError(e.message));
  useEffect(() => { load(); }, []);

  const move = async (sku, type, qty) => {
    setBusy(sku);
    try {
      const r = await api.adjustStock(sku, { type, qty: Math.abs(Number(qty) || 0), note: 'Adjusted in the admin' });
      /* The NEW COUNT, read back from what the server stored, not a sentence
         that assumes the arithmetic went the way the button was labelled. It
         did not: "+ in" sent a movement type nothing understood and the
         server's `else` branch took the stock OUT instead, silently. Showing
         the resulting number is what makes that class of mistake visible the
         moment it happens, to the person best placed to notice. */
      const now = r && (r.after !== undefined ? r.after
                        : (r.movement && r.movement.after));
      say('Stock for ' + sku + ' is now ' + (now === undefined ? 'updated' : now) +
          '. ' + (r && r.cache === 'not on the website'
                  ? 'This product is not on the website.' : liveWording(r)));
      await load();
    } catch (e) { say(e.message); }
    setBusy('');
  };

  if (error) return <Err e={error} />;
  if (!rows) return <Loading />;

  /* A product with no `listed` is on the site; `listed: false` is one somebody
     has started and not put there yet. Inventory shows BOTH, because stock on
     a shelf is stock whether or not the website is selling it - but it says
     which is which, so "why is this not on the site?" has an answer here. */
  const hidden = rows.filter(p => p.listed === false).length;

  return (
    <div style={{ maxWidth: 880 }}>
      <Head title="Inventory"
            sub={'One movement at a time, so two people cannot overwrite each other' +
                 (hidden ? ' · ' + hidden + ' not on the website yet' : '')}
            right={editable ? (
              <button onClick={() => setAdding(true)} className="wh-btn" style={s.btn}>
                + Add stock item
              </button>
            ) : null} />
      {adding && <AddProduct mode="inventory" say={say}
                             onClose={() => setAdding(false)} onAdded={() => load()} />}
      <div style={{ ...s.panel }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={s.th}>SKU</th><th style={s.th}>Product</th>
            <th style={s.th}>On hand</th><th style={s.th}>Adjust</th>
          </tr></thead>
          <tbody>
            {rows.map(p => (
              <tr key={p.sku} className="wh-row">
                <td style={{ ...s.td, fontFamily: 'ui-monospace, monospace', color: c.muted }}>{p.sku}</td>
                <td style={s.td}>
                  {readLang(p.title, PRIMARY)}
                  {p.listed === false && (
                    <span style={{ marginLeft: 8, fontSize: 11, padding: '1px 6px', borderRadius: 3,
                                   background: '#f3f5f5', color: c.muted, whiteSpace: 'nowrap' }}>
                      not on the website
                    </span>
                  )}
                </td>
                <td style={{ ...s.td, fontWeight: 600 }}>
                  {p.stock === undefined || p.stock === null ? '—' : p.stock}
                </td>
                <td style={s.td}>
                  {editable ? (
                    <Adjust disabled={busy === p.sku} onMove={(t, q) => move(p.sku, t, q)} />
                  ) : <span style={{ color: c.muted }}>view only</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Adjust({ onMove, disabled }) {
  const [qty, setQty] = useState('1');
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      <input value={qty} onChange={e => setQty(e.target.value)} disabled={disabled}
             style={{ ...s.input, width: 64 }} />
      {/* 'receive', NOT 'restock'. The stock engine knew 'correction' and
          'receive' and treated everything else as a sale, so this button -
          the one labelled "in" - took the typed quantity OUT of stock and
          reported success. Both ends are fixed: the word sent is one the
          engine defines, and the engine now refuses a word it does not know
          instead of guessing (server/stock.js MOVEMENTS). */}
      <button disabled={disabled} className="wh-btn" style={s.btn} onClick={() => onMove('receive', qty)}>+ in</button>
      <button disabled={disabled} className="wh-btn" style={s.btn} onClick={() => onMove('sale', qty)}>− out</button>
    </span>
  );
}

/* ------------------------------------------------------- sales / customers */
function Sales() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.invoices().then(r => setRows(Array.isArray(r) ? r : [])).catch(e => setError(e.message)); }, []);
  if (error) return <Err e={error} />;
  if (!rows) return <Loading />;
  return (
    <div style={{ maxWidth: 900 }}>
      <Head title="Sales" sub={rows.length + ' invoices'} />
      <div style={s.panel}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={s.th}>Number</th><th style={s.th}>Date</th>
            <th style={s.th}>Total (HKD)</th><th style={s.th}>Status</th>
          </tr></thead>
          <tbody>
            {rows.length ? rows.map((r, i) => (
              <tr key={r.number || i} className="wh-row">
                <td style={s.td}>{r.number}</td>
                <td style={s.td}>{r.date}</td>
                <td style={s.td}>{r.total}</td>
                <td style={{ ...s.td, color: r.status === 'void' ? c.danger : c.ink }}>{r.status || 'issued'}</td>
              </tr>
            )) : <tr><td style={{ ...s.td, color: c.muted }} colSpan={4}>No invoices on this database.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Customers() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.customers().then(r => setRows(Array.isArray(r) ? r : [])).catch(e => setError(e.message)); }, []);
  if (error) return <Err e={error} />;
  if (!rows) return <Loading />;
  return (
    <div style={{ maxWidth: 820 }}>
      <Head title="Customers" sub={rows.length + ' customers'} />
      <div style={{ ...s.panel, padding: rows.length ? 0 : 16 }}>
        {rows.length ? (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={s.th}>Name</th><th style={s.th}>Note</th></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={r._id || i} className="wh-row"><td style={s.td}>{r.name}</td>
                <td style={{ ...s.td, color: c.muted }}>{r.note || ''}</td></tr>
            ))}</tbody>
          </table>
        ) : (
          <span style={{ color: c.muted, fontSize: 13.5 }}>
            No customers on this database. Customer records are deliberately not exported to the
            website and are not part of the published data.
          </span>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------- users */
function Users() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.users().then(r => setRows(Array.isArray(r) ? r : [])).catch(e => setError(e.message)); }, []);
  if (error) return <Err e={error} />;
  if (!rows) return <Loading />;
  return (
    <div style={{ maxWidth: 820 }}>
      <Head title="Users and permissions" sub={rows.length + ' account(s)'} />
      <div style={s.panel}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>
            <th style={s.th}>Name</th><th style={s.th}>Role</th>
            <th style={s.th}>Status</th><th style={s.th}>Modules</th>
          </tr></thead>
          <tbody>{rows.map((u, i) => (
            <tr key={u.id || u._id || i} className="wh-row">
              <td style={s.td}>{u.name || <span style={{ color: c.muted }}>—</span>}</td>
              <td style={s.td}>{u.role}</td>
              <td style={{ ...s.td, color: u.status === 'active' ? c.ok : c.muted }}>{u.status}</td>
              <td style={{ ...s.td, color: c.muted, fontSize: 12.5 }}>
                {u.role === 'admin' ? 'everything (by role)'
                  : Object.entries(u.permissions || {}).filter(([, v]) => v !== 'none')
                      .map(([k, v]) => k + ':' + v).join(', ') || 'none'}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p style={{ color: c.muted, fontSize: 12.5, marginTop: 10 }}>
        Adding and editing accounts is deliberately not wired into this screen yet — it is the one
        place where a half-built form could lock everyone out. Use <code>npm run admin:create</code>.
      </p>
    </div>
  );
}

export const SCREENS = {
  dashboard: Dashboard,
  products: Products,
  inventory: Inventory,
  sales: Sales,
  customers: Customers,
  cases: Cases,
  faq: Faq,
  homepage: Homepage,
  users: Users
};
