/**
 * backend/tests/stage9232FrontendBrandingTest.js
 * Stage 9.2.3.2 — Frontend Branding Initialization & Persistence Test Suite
 *
 * Verifies that:
 * 1. Authoritative server branding takes precedence over stale browser local defaults.
 * 2. On page refresh, custom logos in globalSettings do not revert to default SVG data URIs.
 * 3. App.init awaits fetchServerSettings before Auth.init and view rendering (no race conditions).
 * 4. App.navigate calls refreshBrandLogos to ensure view changes maintain active branding.
 * 5. Clean private/incognito sessions retrieve server branding correctly.
 * 6. Server failure/unavailability gracefully falls back to built-in default SVGs without error.
 * 7. Developer Hub preview elements display the resolved custom logo paths.
 */

import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..', '..');

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✓ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${message}`);
    failed++;
  }
}

console.log('======================================================================');
console.log(' STAGE 9.2.3.2 — FRONTEND BRANDING INITIALIZATION TESTS               ');
console.log('======================================================================\n');

// --------------------------------------------------------------------
// Section 1: Static Code Invariants & Architectural Verification
// --------------------------------------------------------------------
console.log('--- [Test Group 1] Static Code Invariants & Architectural Verification ---');

const appJsContent = fs.readFileSync(path.join(rootDir, 'js', 'app.js'), 'utf8');
const dbJsContent = fs.readFileSync(path.join(rootDir, 'js', 'db.js'), 'utf8');
const authJsContent = fs.readFileSync(path.join(rootDir, 'js', 'auth.js'), 'utf8');

// App.init must be async
assert(
  /async\s+init\s*\(\s*\)/.test(appJsContent),
  'App.init is declared as an async function'
);

// App.init must fetchServerSettings BEFORE Auth.init
const fetchSettingsIdx = appJsContent.indexOf('await this.fetchServerSettings()');
const authInitIdx = appJsContent.indexOf('await Auth.init()');
assert(
  fetchSettingsIdx > -1 && authInitIdx > -1 && fetchSettingsIdx < authInitIdx,
  'App.init awaits fetchServerSettings BEFORE Auth.init (eliminates race condition)'
);

// App.navigate must call refreshBrandLogos
const normalizedAppJs = appJsContent.replace(/\r\n/g, '\n');
assert(
  normalizedAppJs.includes('this.currentView = viewName;\n    this.refreshBrandLogos();'),
  'App.navigate calls refreshBrandLogos on view transitions'
);

// getLogoForBackground must check custom logos first
const getLogoFunc = appJsContent.substring(
  appJsContent.indexOf('getLogoForBackground(bgType)'),
  appJsContent.indexOf('refreshBrandLogos()')
);
assert(
  getLogoFunc.includes('isCustomWhite') && getLogoFunc.includes('isCustomColored'),
  'getLogoForBackground defines explicit custom logo checks'
);
assert(
  getLogoFunc.indexOf('if (isCustomColored)') < getLogoFunc.indexOf('DEFAULT_COLORED_LOGO_DATA_URI'),
  'getLogoForBackground prioritizes custom colored logo over default SVG data URI'
);
assert(
  getLogoFunc.indexOf('if (isCustomWhite)') < getLogoFunc.indexOf('DEFAULT_WHITE_LOGO_DATA_URI'),
  'getLogoForBackground prioritizes custom white logo over default SVG data URI'
);

// db.js loadData must not force default SVGs when custom logos exist
const loadDataSection = dbJsContent.substring(
  dbJsContent.indexOf('loadData() {'),
  dbJsContent.indexOf('getDefaultData() {')
);
assert(
  loadDataSection.includes('hasCustomColoredLogo') && loadDataSection.includes('hasCustomWhiteLogo'),
  'db.js loadData checks hasCustomColoredLogo and hasCustomWhiteLogo before assigning fallback data URIs'
);

// auth.js renderGlobalUiSection must calculate resolvedColoredSrc and resolvedWhiteSrc
assert(
  authJsContent.includes('resolvedColoredSrc') && authJsContent.includes('resolvedWhiteSrc'),
  'auth.js renderGlobalUiSection defines resolvedColoredSrc and resolvedWhiteSrc'
);
assert(
  authJsContent.includes('id="preview-colored-img" src="${resolvedColoredSrc}"'),
  'preview-colored-img uses resolvedColoredSrc'
);
assert(
  authJsContent.includes('id="preview-white-img" src="${resolvedWhiteSrc}"'),
  'preview-white-img uses resolvedWhiteSrc'
);
assert(
  authJsContent.includes('id="prev-sidebar-logo"') && authJsContent.includes('${resolvedWhiteSrc}'),
  'prev-sidebar-logo uses resolvedWhiteSrc'
);
assert(
  authJsContent.includes('id="prev-receipt-logo" src="${resolvedColoredSrc}"'),
  'prev-receipt-logo uses resolvedColoredSrc'
);
assert(
  authJsContent.includes('id="prev-login-logo" src="${resolvedColoredSrc}"'),
  'prev-login-logo uses resolvedColoredSrc'
);

// --------------------------------------------------------------------
// Section 2: Browser Runtime Environment Simulation (VM)
// --------------------------------------------------------------------
console.log('\n--- [Test Group 2] Authoritative Server Branding vs Local Defaults ---');

function createMockBrowserContext(initialLocalStorage = {}, mockServerSettings = null) {
  const store = new Map(Object.entries(initialLocalStorage));

  const mockLocalStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, val) => store.set(key, String(val)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
    get length() { return store.size; },
  };

  const elements = new Map();
  function getOrCreateElement(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        tagName: 'DIV',
        attributes: {},
        style: {},
        classList: {
          add: () => {},
          remove: () => {},
          toggle: () => {},
          contains: () => false,
        },
        innerHTML: '',
        textContent: '',
        src: '',
        alt: '',
        value: '',
        checked: false,
        addEventListener: () => {},
        setAttribute: function(k, v) { this.attributes[k] = v; if (k === 'src') this.src = v; },
        getAttribute: function(k) { return this.attributes[k] || (k === 'src' ? this.src : null); },
        querySelector: () => null,
        querySelectorAll: () => [],
      });
    }
    return elements.get(id);
  }

  const mockDocument = {
    documentElement: {
      style: {
        setProperty: () => {},
        getPropertyValue: () => '',
      },
    },
    getElementById: (id) => getOrCreateElement(id),
    querySelector: (sel) => {
      if (sel.startsWith('#')) return getOrCreateElement(sel.slice(1));
      if (sel === '.brand-icon') return getOrCreateElement('mock-sidebar-brand-icon');
      if (sel === '.brand-text h1') return getOrCreateElement('mock-brand-title');
      if (sel === '.brand-text p') return getOrCreateElement('mock-brand-p');
      if (sel === '#login-box .brand-icon') return getOrCreateElement('mock-login-brand-icon');
      if (sel === '#login-logo-img') return getOrCreateElement('mock-login-logo-img');
      return getOrCreateElement('elem-' + Math.random().toString(36).slice(2, 6));
    },
    querySelectorAll: (sel) => {
      if (sel === '.brand-icon' || sel === '.app-brand-logo' || sel === '.auth-brand-logo') {
        return [getOrCreateElement('logo-node-1'), getOrCreateElement('logo-node-2')];
      }
      return [];
    },
    createElement: (tag) => {
      const elem = getOrCreateElement('created-' + Math.random().toString(36).slice(2, 6));
      elem.tagName = tag.toUpperCase();
      return elem;
    },
    head: { appendChild: () => {} },
    body: { classList: { add: () => {}, remove: () => {} } },
    addEventListener: () => {},
  };

  const mockFetch = async (url) => {
    if (url.includes('/api/settings') || url.includes('/api/branding')) {
      if (mockServerSettings === null) {
        throw new Error('Network error: server unreachable');
      }
      if (mockServerSettings === 500) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ status: 'error', message: 'Internal Server Error' }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          settings: mockServerSettings,
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const ctx = {
    window: {},
    document: mockDocument,
    localStorage: mockLocalStorage,
    fetch: mockFetch,
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1024,
    console: {
      log: () => {},
      warn: () => {},
      error: () => {},
      info: () => {},
    },
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout: (id) => clearTimeout(id),
    getIcon: () => '<svg></svg>',
    POS: { init: () => {} },
    Products: { init: () => {} },
    Suppliers: { init: () => {} },
    Inventory: { init: () => {} },
    Customers: { init: () => {} },
    Accounting: { init: () => {} },
    Audit: { init: () => {} },
    Staff: { init: () => {} },
    Users: { init: () => {} },
    Reports: { init: () => {} },
    Returns: { init: () => {} },
    Damage: { init: () => {} },
    Settings: { init: () => {} },
    Orders: { init: () => {} },
    Expenses: { init: () => {} },
    Prescriptions: { init: () => {} },
    Purchases: { init: () => {} },
    Discounts: { init: () => {} },
    Payments: { init: () => {} },
    Shortcuts: { init: () => {} },
    OfflineSync: { init: () => {} },
    Auth: {
      init: async () => {},
      showLogin: () => {},
      isLoggedIn: () => false,
      isDeveloper: () => false,
      hasPermission: () => false,
      currentUser: null,
      renderGlobalUiSection: null, // assigned from auth.js
    },
  };
  ctx.window = ctx;

  vm.createContext(ctx);
  return { ctx, store, elements };
}

// Subtest 2.1: Server branding wins over stale SVG in localStorage
{
  const STALE_SVG = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmc=';
  const SERVER_COLORED = '/website_images/products/logo_bmh_admin-1795772725737-5cf209fa.webp';
  const SERVER_WHITE = '/website_images/products/logo_bmh_white-1795772739159-201683f0.webp';

  const { ctx, store } = createMockBrowserContext(
    {
      bmh_active_logo_colored: STALE_SVG,
      bmh_active_logo_white: STALE_SVG,
    },
    {
      pharmacyName: 'Bagan Medical Hall Staging',
      logoColored: SERVER_COLORED,
      logoWhite: SERVER_WHITE,
    }
  );

  // Load db.js
  vm.runInContext(dbJsContent, ctx);
  // Instantiate pharmacyDB
  vm.runInContext('const pharmacyDB = new PharmacyDatabase();', ctx);

  // Load app.js
  vm.runInContext(appJsContent, ctx);

  // Run fetchServerSettings
  const promise = vm.runInContext('App.fetchServerSettings();', ctx);
  await promise;

  const coloredLogo = vm.runInContext('App.getLogoForBackground("light");', ctx);
  const whiteLogo = vm.runInContext('App.getLogoForBackground("dark");', ctx);

  assert(
    coloredLogo.type === 'image' && coloredLogo.src === SERVER_COLORED,
    'Authoritative server colored logo overrides stale localStorage SVG'
  );
  assert(
    whiteLogo.type === 'image' && whiteLogo.src === SERVER_WHITE,
    'Authoritative server white logo overrides stale localStorage SVG'
  );
  assert(
    store.get('bmh_active_logo_colored') !== STALE_SVG,
    'Stale colored SVG data URI is purged from localStorage'
  );
  assert(
    store.get('bmh_active_logo_white') !== STALE_SVG,
    'Stale white SVG data URI is purged from localStorage'
  );
}

// --------------------------------------------------------------------
// Section 3: Page Refresh Simulation (No Reversion to Defaults)
// --------------------------------------------------------------------
console.log('\n--- [Test Group 3] Page Refresh Simulation (Persistence Across Reloads) ---');

{
  const SERVER_COLORED = '/website_images/products/logo_bmh_admin-1795772725737-5cf209fa.webp';
  const SERVER_WHITE = '/website_images/products/logo_bmh_white-1795772739159-201683f0.webp';

  const { ctx } = createMockBrowserContext(
    {},
    {
      pharmacyName: 'Bagan Medical Hall Staging',
      logoColored: SERVER_COLORED,
      logoWhite: SERVER_WHITE,
    }
  );

  // 1. Initial page session before reload: instantiate DB and update settings
  vm.runInContext(dbJsContent, ctx);
  vm.runInContext('let pharmacyDB = new PharmacyDatabase();', ctx);
  vm.runInContext(`
    pharmacyDB.updateGlobalSettings({
      name: 'Bagan Medical Hall Staging',
      logoColored: "${SERVER_COLORED}",
      logoWhite: "${SERVER_WHITE}",
    });
  `, ctx);

  // 2. Simulate page reload: new PharmacyDatabase instance loading persisted state from localStorage
  vm.runInContext('pharmacyDB = new PharmacyDatabase();', ctx);

  // Verify that loadData did NOT corrupt logoColoredData with default SVG
  const gAfterLoad = vm.runInContext('pharmacyDB.data.globalSettings;', ctx);
  assert(
    gAfterLoad.logoColored === SERVER_COLORED,
    'Page refresh preserves custom logoColored in globalSettings'
  );
  assert(
    gAfterLoad.logoColoredData === '',
    'loadData does not inject DEFAULT_COLORED_LOGO_DATA_URI over custom logo'
  );
  assert(
    gAfterLoad.logoWhiteData === '',
    'loadData does not inject DEFAULT_WHITE_LOGO_DATA_URI over custom logo'
  );

  // 3. Load app.js and call getLogoForBackground BEFORE server fetch finishes
  vm.runInContext(appJsContent, ctx);
  const immediateColored = vm.runInContext('App.getLogoForBackground("light");', ctx);
  const immediateWhite = vm.runInContext('App.getLogoForBackground("dark");', ctx);

  assert(
    immediateColored.src === SERVER_COLORED,
    'Immediate rendering on refresh returns custom colored logo (zero flash of default logo)'
  );
  assert(
    immediateWhite.src === SERVER_WHITE,
    'Immediate rendering on refresh returns custom white logo (zero flash of default logo)'
  );

  // 4. Complete server fetch to re-verify
  await vm.runInContext('App.fetchServerSettings();', ctx);
  const postFetchColored = vm.runInContext('App.getLogoForBackground("light");', ctx);
  assert(
    postFetchColored.src === SERVER_COLORED,
    'Post-fetch rendering maintains server custom colored logo'
  );
}

// --------------------------------------------------------------------
// Section 4: Offline / Server Unavailability Fallback Safety
// --------------------------------------------------------------------
console.log('\n--- [Test Group 4] Server Offline & Graceful Fallback Handling ---');

{
  // 1. Network failure (fetch throws)
  const { ctx: ctxOffline } = createMockBrowserContext({}, null);
  vm.runInContext(dbJsContent, ctxOffline);
  vm.runInContext('const pharmacyDB = new PharmacyDatabase();', ctxOffline);
  vm.runInContext(appJsContent, ctxOffline);

  let fetchThrew = false;
  try {
    await vm.runInContext('App.fetchServerSettings();', ctxOffline);
  } catch (err) {
    fetchThrew = true;
  }
  assert(!fetchThrew, 'fetchServerSettings catches network errors without throwing unhandled exceptions');

  const fallbackColored = vm.runInContext('App.getLogoForBackground("light");', ctxOffline);
  assert(
    fallbackColored.type === 'image' && Boolean(fallbackColored.src),
    'Safe fallback colored logo returned when server is offline'
  );

  // 2. HTTP 500 server response
  const { ctx: ctx500 } = createMockBrowserContext({}, 500);
  vm.runInContext(dbJsContent, ctx500);
  vm.runInContext('const pharmacyDB = new PharmacyDatabase();', ctx500);
  vm.runInContext(appJsContent, ctx500);

  let errorStatusThrew = false;
  try {
    await vm.runInContext('App.fetchServerSettings();', ctx500);
  } catch (err) {
    errorStatusThrew = true;
  }
  assert(!errorStatusThrew, 'fetchServerSettings handles HTTP 500 error gracefully without crashing');
}

// --------------------------------------------------------------------
// Section 5: Clean Private/Incognito Browser Simulation
// --------------------------------------------------------------------
console.log('\n--- [Test Group 5] Clean Private / Incognito Browser Session ---');

{
  const SERVER_COLORED = '/website_images/products/logo_bmh_admin-1795772725737-5cf209fa.webp';
  const SERVER_WHITE = '/website_images/products/logo_bmh_white-1795772739159-201683f0.webp';

  // Brand-new incognito session: zero localStorage keys
  const { ctx, elements } = createMockBrowserContext(
    {}, // completely empty localStorage
    {
      pharmacyName: 'Bagan Medical Hall Staging',
      logoColored: SERVER_COLORED,
      logoWhite: SERVER_WHITE,
      primaryColor: '#059669',
      secondaryColor: '#0f766e',
    }
  );

  vm.runInContext(dbJsContent, ctx);
  vm.runInContext('const pharmacyDB = new PharmacyDatabase();', ctx);
  vm.runInContext(appJsContent, ctx);

  // Call App.init()
  await vm.runInContext('App.init();', ctx);

  const globalSettings = vm.runInContext('pharmacyDB.data.globalSettings;', ctx);
  assert(
    globalSettings.logoColored === SERVER_COLORED,
    'Incognito session hydrates logoColored from server into pharmacyDB'
  );
  assert(
    globalSettings.logoWhite === SERVER_WHITE,
    'Incognito session hydrates logoWhite from server into pharmacyDB'
  );

  const lightLogo = vm.runInContext('App.getLogoForBackground("light");', ctx);
  const darkLogo = vm.runInContext('App.getLogoForBackground("dark");', ctx);
  assert(lightLogo.src === SERVER_COLORED, 'Incognito session renders custom colored logo');
  assert(darkLogo.src === SERVER_WHITE, 'Incognito session renders custom white logo');
}

// --------------------------------------------------------------------
// Section 6: Developer Hub Previews & Admin Mutations
// --------------------------------------------------------------------
console.log('\n--- [Test Group 6] Developer Hub Previews & Admin Mutations ---');

{
  const SERVER_COLORED = '/website_images/products/logo_bmh_admin-1795772725737-5cf209fa.webp';
  const SERVER_WHITE = '/website_images/products/logo_bmh_white-1795772739159-201683f0.webp';

  const { ctx } = createMockBrowserContext(
    {},
    {
      pharmacyName: 'Bagan Medical Hall Staging',
      logoColored: SERVER_COLORED,
      logoWhite: SERVER_WHITE,
    }
  );

  vm.runInContext(dbJsContent, ctx);
  vm.runInContext('const pharmacyDB = new PharmacyDatabase();', ctx);
  vm.runInContext(appJsContent, ctx);
  vm.runInContext(authJsContent, ctx);

  // Populate globalSettings with custom logos and stale default SVG data URIs
  vm.runInContext(`
    pharmacyDB.data.globalSettings.logoColored = "${SERVER_COLORED}";
    pharmacyDB.data.globalSettings.logoColoredData = App.DEFAULT_COLORED_LOGO_DATA_URI;
    pharmacyDB.data.globalSettings.logoWhite = "${SERVER_WHITE}";
    pharmacyDB.data.globalSettings.logoWhiteData = App.DEFAULT_WHITE_LOGO_DATA_URI;
  `, ctx);

  // Render Developer Hub global UI section
  const html = vm.runInContext('Auth.renderGlobalUiSection();', ctx);

  // Previews must use custom server URLs despite stale default SVG data URIs
  assert(
    html.includes(`id="preview-colored-img" src="${SERVER_COLORED}"`),
    'Developer Hub preview-colored-img renders server custom logo path'
  );
  assert(
    html.includes(`id="preview-white-img" src="${SERVER_WHITE}"`),
    'Developer Hub preview-white-img renders server custom logo path'
  );
  assert(
    html.includes(`id="prev-sidebar-logo"`) && html.includes(SERVER_WHITE),
    'Developer Hub prev-sidebar-logo renders server custom white logo path'
  );
  assert(
    html.includes(`id="prev-receipt-logo" src="${SERVER_COLORED}"`),
    'Developer Hub prev-receipt-logo renders server custom colored logo path'
  );
  assert(
    html.includes(`id="prev-login-logo" src="${SERVER_COLORED}"`),
    'Developer Hub prev-login-logo renders server custom colored logo path'
  );

  // Admin resets to default SVG: updateGlobalSettings
  vm.runInContext(`
    pharmacyDB.updateGlobalSettings({
      logoColored: 'website_images/default-logo-colored.svg',
      logoWhite: 'website_images/default-logo-white.svg',
    });
  `, ctx);

  const resetColored = vm.runInContext('App.getLogoForBackground("light");', ctx);
  const resetWhite = vm.runInContext('App.getLogoForBackground("dark");', ctx);

  assert(
    resetColored.src.includes('default-logo-colored.svg') || resetColored.src.startsWith('data:image/svg'),
    'Admin reset correctly restores default colored SVG'
  );
  assert(
    resetWhite.src.includes('default-logo-white.svg') || resetWhite.src.startsWith('data:image/svg'),
    'Admin reset correctly restores default white SVG'
  );
}

// --------------------------------------------------------------------
// Summary
// --------------------------------------------------------------------
console.log('\n======================================================================');
console.log(` RESULTS: ${passed} Passed, ${failed} Failed`);
console.log('======================================================================\n');

if (failed > 0) {
  process.exit(1);
}
