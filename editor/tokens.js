/* Design tokens, extracted ONCE from wonderherb-admin-frontend/.
 *
 * The admin design is final and is the only admin design (owner, 17 Oct 2026),
 * and the palette is deliberately calmer than the shopfront's: admin teal
 * #0f6b6b and maroon #8c1d2c, not the site's #2eada5 / #9b2e2e. It is NOT to
 * be resampled from the live site.
 *
 * Every value here was read out of the prototype's inline styles. No component
 * hand-types a hex - that is the rule the design being "final" turns into
 * something checkable, rather than a sentence nobody can enforce.
 */
export const c = {
  teal:       '#0f6b6b',
  tealDark:   '#0a5252',
  tealPale:   '#cfe3e3',
  maroon:     '#8c1d2c',

  ink:        '#22272b',   /* body text */
  muted:      '#5f686b',   /* secondary text, nav labels */
  line:       '#d9dedf',   /* panel borders */
  lineSoft:   '#e8ecec',   /* inside panels */
  panel:      '#ffffff',
  bg:         '#eceeef',   /* app background */
  hover:      '#f3f5f5',

  ok:         '#1f7a4d',
  warn:       '#9a6b00',
  danger:     '#8c1d2c'
};

export const font = {
  ui:      "'IBM Plex Sans', 'Noto Sans TC', 'PingFang HK', sans-serif",
  display: "'Playfair Display', serif"
};

export const size = {
  topBar:  56,
  sidebar: 212
};

/* Shared pieces, so a button in one screen cannot drift from a button in
   another. Spread them: style={{ ...s.btn, ...s.btnPrimary }} */
export const s = {
  panel: {
    background: c.panel, border: '1px solid ' + c.line,
    borderRadius: 3
  },
  panelHead: {
    padding: '13px 16px', borderBottom: '1px solid ' + c.lineSoft,
    fontWeight: 600, fontSize: 14
  },
  btn: {
    font: 'inherit', fontSize: 13, padding: '9px 14px', borderRadius: 3,
    cursor: 'pointer', border: '1px solid ' + c.line,
    background: c.panel, color: c.ink
  },
  btnPrimary: {
    background: c.teal, color: '#fff', borderColor: c.teal, fontWeight: 600
  },
  btnQuiet: {
    background: 'none', border: '1px solid transparent', color: c.muted,
    fontSize: 12, padding: '5px 8px'
  },
  input: {
    width: '100%', padding: '8px 10px', fontSize: 13.5,
    border: '1px solid ' + c.line, borderRadius: 3, background: '#fff',
    color: c.ink
  },
  label: {
    display: 'block', fontSize: 12, color: c.muted, marginBottom: 4,
    fontWeight: 500
  },
  th: {
    textAlign: 'left', fontSize: 11.5, letterSpacing: '.06em',
    textTransform: 'uppercase', color: c.muted, fontWeight: 600,
    padding: '10px 16px', borderBottom: '1px solid ' + c.lineSoft,
    whiteSpace: 'nowrap'
  },
  td: {
    padding: '11px 16px', borderBottom: '1px solid ' + c.lineSoft,
    fontSize: 13.5, verticalAlign: 'middle'
  }
};

/* The five groups and nineteen screens of the design, in its order, with the
   permission each one needs and whether a backend exists for it today.
   `module: null` means "no permission gate" (the dashboard).
   `built: true` renders the design's own "in the next batch" state rather
   than a screen that pretends to work. */
export const NAV = [
  ['Overview', [
    { id: 'dashboard', icon: ["M3 3h7v8H3z","M14 3h7v5h-7z","M14 12h7v9h-7z","M3 15h7v6H3z"],    zh: '儀表板',       en: 'Dashboard',             module: null,        built: true }
  ]],
  ['Business', [
    { id: 'products', icon: ["M21 8l-9-5-9 5 9 5 9-5z","M3 8v8l9 5 9-5V8"],     zh: '產品',         en: 'Products',              module: 'products',  built: true },
    { id: 'inventory', icon: ["M3 7h18v12H3z","M3 11h18","M9 7V4h6v3"],    zh: '庫存',         en: 'Inventory',             module: 'inventory', built: true },
    { id: 'sales', icon: ["M6 3h12v18l-3-2-3 2-3-2-3 2z","M9 8h6","M9 12h6"],        zh: '銷售',         en: 'Sales',                 module: 'sales',     built: true },
    { id: 'customers', icon: ["M16 20v-2a4 4 0 00-8 0v2","M12 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7"],    zh: '客戶',         en: 'Customers',             module: 'sales',     built: true },
    { id: 'enquiries', icon: ["M3 6h18v12H3z","M3 7l9 6 9-6"],    zh: '查詢',         en: 'Enquiries',             module: 'sales',     built: true }
  ]],
  ['Content', [
    { id: 'cases', icon: ["M5 3h10l4 4v14H5z","M15 3v5h4","M9 13h6","M9 17h4"],        zh: '典型病例',     en: 'Typical Cases',         module: 'cases',     built: true },
    { id: 'research', icon: ["M6 3h9l4 4v14H6z","M15 3v5h4","M9.5 15.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5","M13 17l-1.8-1.8"],     zh: '研究報告',     en: 'Research Report',       module: 'cases',     built: true },
    { id: 'testing', icon: ["M9 3h6","M10 3v7.5L6.5 17a3 3 0 002.6 4.5h5.8A3 3 0 0017.5 17L14 10.5V3","M8 14h8"],      zh: '有效成份檢測', en: 'Ingredient testing',    module: 'cases',     built: true },
    { id: 'booklet', icon: ["M4 5h7v15H4z","M13 5h7v15h-7z","M11 5v15","M13 5v15"],      zh: '小册子',       en: 'Booklet',               module: 'cases',     built: true },
    { id: 'article', icon: ["M4 5h16v11H9l-4 3z","M8.5 10h.01","M12 10h.01","M15.5 10h.01"],      zh: '微信發表文章', en: 'Article',               module: 'cases',     built: true },
    { id: 'faq', icon: ["M12 21a9 9 0 100-18 9 9 0 000 18","M9.6 9.5a2.5 2.5 0 014.7 1.1c0 1.7-2.3 2-2.3 3.4","M12 17h.01"],          zh: '常見問題',     en: 'FAQ',                   module: 'faq',       built: true },
    { id: 'homepage', icon: ["M4 6h16","M4 12h10","M4 18h13"],     zh: '首頁文字',     en: 'Homepage text',         module: 'homepage',  built: true }
  ]],
  ['Website', [
    { id: 'pages', icon: ["M5 3h9l5 5v13H5z","M14 3v5h5","M9 13h6","M9 17h4"],        zh: '頁面',         en: 'Pages',                 module: 'pages',     built: true },
    { id: 'media', icon: ["M3 5h18v14H3z","M3 15l5-5 4 4 3-3 6 6"],        zh: '媒體庫',       en: 'Media library',         module: 'pages',     built: true },
    { id: 'versions', icon: ["M12 21a9 9 0 10-8.5-12","M3 4v5h5","M12 8v4l3 2"],     zh: '版本記錄',     en: 'Version history',       module: 'publish',   built: true },
    { id: 'translations', icon: ["M4 6h10","M9 4v2c0 4-2.5 7-5 8","M7 12c1.6 2.3 3.6 3.4 6 4","M13 20l4-9 4 9","M14.6 17h4.8"], zh: '待翻譯內容',   en: 'Missing translations',  module: 'pages',     built: true }
  ]],
  ['Admin', [
    { id: 'users', icon: ["M15 20v-2a4 4 0 00-8 0v2","M11 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7","M18 8v3","M18 14h.01"],        zh: '用戶與權限',   en: 'Users and permissions', module: null,        built: true, adminOnly: true },
    { id: 'settings', icon: ["M12 15a3 3 0 100-6 3 3 0 000 6","M19.4 15a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-2.7 1.1V21a2 2 0 11-4 0v-.1A1.6 1.6 0 007.5 19.4l-.1.1a2 2 0 11-2.8-2.8l.1-.1A1.6 1.6 0 003 15H3a2 2 0 110-4h.1A1.6 1.6 0 004.6 8.5l-.1-.1a2 2 0 112.8-2.8l.1.1A1.6 1.6 0 0010 4.6V4a2 2 0 114 0v.1a1.6 1.6 0 002.7 1.1l.1-.1a2 2 0 112.8 2.8l-.1.1A1.6 1.6 0 0021 11h.1a2 2 0 110 4H21"],     zh: '網站設定',     en: 'Site settings',         module: null,        built: true, adminOnly: true,
      why: 'data/site.json is file-only today; whether it moves into MongoDB is a Phase 11 decision.' }
  ]]
];
