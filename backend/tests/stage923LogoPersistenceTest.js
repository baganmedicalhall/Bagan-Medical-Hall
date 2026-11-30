/**
 * backend/tests/stage923LogoPersistenceTest.js - Centralized Logo Persistence & Settings Test Suite
 * Bagan Medical Hall Pharmacy POS & Accounting ERP - Stage 9.2.3
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import {
  validateLogoPath,
  createGetPublicSettings,
  createUpdateSettings,
  DEFAULT_PUBLIC_SETTINGS,
  PUBLIC_SETTINGS_WHITELIST,
} from '../settingsController.js';
import { checkMediaReferences } from '../mediaController.js';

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

// In-memory mock database pool
function createMockDbPool() {
  const systemSettings = new Map();
  const auditLogs = [];
  const mediaFiles = [
    { id: 'med-01', filename: 'existing-storefront.webp', original_filename: 'storefront.webp' },
    { id: 'med-02', filename: 'custom-brand-logo.webp', original_filename: 'logo.webp' },
  ];

  return {
    systemSettings,
    auditLogs,
    mediaFiles,
    query: async (sql, params = []) => {
      const lowerSql = sql.toLowerCase();

      // system_settings query
      if (lowerSql.includes('from system_settings')) {
        if (lowerSql.includes('select key, value from system_settings')) {
          if (lowerSql.includes('ilike')) {
            // checkMediaReferences query
            const pattern = (params[0] || '').replace(/%/g, '').toLowerCase();
            const rows = [];
            for (const [key, val] of systemSettings.entries()) {
              const valText = typeof val === 'object' ? JSON.stringify(val) : String(val);
              if (valText.toLowerCase().includes(pattern)) {
                rows.push({ key, value: val });
              }
            }
            return { rows };
          }

          // getPublicSettings query
          const rows = [];
          for (const [key, value] of systemSettings.entries()) {
            rows.push({ key, value });
          }
          return { rows };
        }
      }

      // system_settings upsert
      if (lowerSql.includes('insert into system_settings')) {
        const [key, valueJson] = params;
        let parsedVal = valueJson;
        try {
          parsedVal = JSON.parse(valueJson);
        } catch (_) {}
        systemSettings.set(key, parsedVal);
        return { rowCount: 1 };
      }

      // media_files existence query
      if (lowerSql.includes('from media_files')) {
        const queryFilename = params[0];
        const match = mediaFiles.find(
          m => m.filename === queryFilename || m.original_filename === queryFilename
        );
        return { rows: match ? [match] : [] };
      }

      // permission_audit_logs insert
      if (lowerSql.includes('insert into permission_audit_logs')) {
        auditLogs.push({ id: params[0], adminId: params[1], action: 'branding_update', details: params[2] });
        return { rowCount: 1 };
      }

      return { rows: [] };
    },
  };
}

// Mock Response Object
function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, val) {
      this.headers[name] = val;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

async function runTests() {
  console.log('======================================================================');
  console.log(' STAGE 9.2.3 — CENTRALIZED LOGO PERSISTENCE REGRESSION TESTS          ');
  console.log('======================================================================\n');

  const testTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bmh-settings-test-'));
  const testUploadDir = path.join(testTempDir, 'website_images');
  fs.mkdirSync(testUploadDir, { recursive: true });

  // Create mock files on disk
  fs.writeFileSync(path.join(testUploadDir, 'existing-disk-logo.webp'), 'fake-image-bytes');
  fs.writeFileSync(path.join(testUploadDir, 'default-logo-colored.svg'), '<svg>colored</svg>');

  const mockPool = createMockDbPool();

  try {
    // -----------------------------------------------------------------
    // TEST GROUP 1: Path Traversal, External URL & Asset Validation
    // -----------------------------------------------------------------
    console.log('--- [Test Group 1] Path Traversal, External URL & Asset Validation ---');

    // 1.1 Path Traversal
    const resTraversal1 = await validateLogoPath('../secret.webp', { uploadDir: testUploadDir, pool: mockPool });
    assert(!resTraversal1.ok && resTraversal1.code === 'INVALID_PATH', 'Path traversal with .. rejected with INVALID_PATH');

    const resTraversal2 = await validateLogoPath('subdir/../../etc/passwd', { uploadDir: testUploadDir, pool: mockPool });
    assert(!resTraversal2.ok && resTraversal2.code === 'INVALID_PATH', 'Deep path traversal rejected with INVALID_PATH');

    const resNullByte = await validateLogoPath('logo.webp\0.png', { uploadDir: testUploadDir, pool: mockPool });
    assert(!resNullByte.ok && resNullByte.code === 'INVALID_PATH', 'Null byte injection rejected with INVALID_PATH');

    const resBackslash = await validateLogoPath('folder\\logo.webp', { uploadDir: testUploadDir, pool: mockPool });
    assert(!resBackslash.ok && resBackslash.code === 'INVALID_PATH', 'Backslash path separator rejected with INVALID_PATH');

    // 1.2 Disallowed protocols & external URLs
    const resHttp = await validateLogoPath('http://malicious.com/logo.webp', { uploadDir: testUploadDir, pool: mockPool });
    assert(!resHttp.ok && resHttp.code === 'EXTERNAL_URL_NOT_ALLOWED', 'http:// external URL rejected with EXTERNAL_URL_NOT_ALLOWED');

    const resHttps = await validateLogoPath('https://evil.org/phish.png', { uploadDir: testUploadDir, pool: mockPool });
    assert(!resHttps.ok && resHttps.code === 'EXTERNAL_URL_NOT_ALLOWED', 'https:// external URL rejected with EXTERNAL_URL_NOT_ALLOWED');

    const resProtocolRelative = await validateLogoPath('//cdn.rogue.com/asset.webp', { uploadDir: testUploadDir, pool: mockPool });
    assert(!resProtocolRelative.ok && resProtocolRelative.code === 'EXTERNAL_URL_NOT_ALLOWED', 'Protocol-relative // URL rejected with EXTERNAL_URL_NOT_ALLOWED');

    const resDataUri = await validateLogoPath('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg', { uploadDir: testUploadDir, pool: mockPool });
    assert(!resDataUri.ok && resDataUri.code === 'EXTERNAL_URL_NOT_ALLOWED', 'Inline data: URI rejected with EXTERNAL_URL_NOT_ALLOWED');

    const resJsUri = await validateLogoPath('javascript:alert(1)', { uploadDir: testUploadDir, pool: mockPool });
    assert(!resJsUri.ok && resJsUri.code === 'EXTERNAL_URL_NOT_ALLOWED', 'javascript: URI rejected with EXTERNAL_URL_NOT_ALLOWED');

    // 1.3 Built-in SVGs always pass
    const resBuiltin1 = await validateLogoPath('website_images/default-logo-colored.svg', { uploadDir: testUploadDir, pool: mockPool });
    assert(resBuiltin1.ok, 'Built-in default-logo-colored.svg accepted');

    const resBuiltin2 = await validateLogoPath('website_images/default-logo-white.svg', { uploadDir: testUploadDir, pool: mockPool });
    assert(resBuiltin2.ok, 'Built-in default-logo-white.svg accepted');

    const resBuiltin3 = await validateLogoPath('default-logo-fallback.svg', { uploadDir: testUploadDir, pool: mockPool });
    assert(resBuiltin3.ok, 'Built-in default-logo-fallback.svg accepted');

    // 1.4 Existing disk asset
    const resDisk = await validateLogoPath('website_images/existing-disk-logo.webp', { uploadDir: testUploadDir, pool: mockPool });
    assert(resDisk.ok, 'Existing disk asset validated and accepted');

    // 1.5 Existing database media asset
    const resDbMedia = await validateLogoPath('custom-brand-logo.webp', { uploadDir: testUploadDir, pool: mockPool });
    assert(resDbMedia.ok, 'Existing database media_files asset accepted');

    // 1.6 Non-existent asset
    const resMissing = await validateLogoPath('non-existent-image-12345.webp', { uploadDir: testUploadDir, pool: mockPool });
    assert(!resMissing.ok && resMissing.code === 'REFERENCED_FILE_NOT_FOUND', 'Non-existent asset rejected with REFERENCED_FILE_NOT_FOUND');

    // -----------------------------------------------------------------
    // TEST GROUP 2: Public Settings Retrieval (Unauthenticated)
    // -----------------------------------------------------------------
    console.log('\n--- [Test Group 2] Public Settings Retrieval (Unauthenticated) ---');

    const getPublic = createGetPublicSettings({ pool: mockPool, uploadDir: testUploadDir });
    const reqPublic = {};
    const resPublic1 = createMockRes();

    await getPublic(reqPublic, resPublic1);

    assert(resPublic1.statusCode === 200, 'GET /api/settings succeeds with HTTP 200');
    assert(resPublic1.headers['Cache-Control'] === 'no-cache, no-store, must-revalidate', 'Cache-Control header is no-cache, no-store, must-revalidate');
    assert(resPublic1.headers['Pragma'] === 'no-cache', 'Pragma header is no-cache');
    assert(resPublic1.body.status === 'ok', 'Response status is "ok"');
    assert(resPublic1.body.pharmacyName === DEFAULT_PUBLIC_SETTINGS.pharmacyName, 'Default pharmacy name returned when unconfigured');
    assert(resPublic1.body.logoColored === DEFAULT_PUBLIC_SETTINGS.logoColored, 'Default colored logo returned');

    // Whitelist enforcement: verify no sensitive internals are exposed
    const bodyKeys = Object.keys(resPublic1.body);
    const exposedInternalKeys = bodyKeys.filter(
      k => ['password', 'password_hash', 'secret', 'token', 'csrf_hash', 'session_hash', 'database', 'user_id', 'id'].includes(k.toLowerCase())
    );
    assert(exposedInternalKeys.length === 0, 'No sensitive internal properties or credentials exposed');

    // -----------------------------------------------------------------
    // TEST GROUP 3: Settings Mutation & Centralized Persistence
    // -----------------------------------------------------------------
    console.log('\n--- [Test Group 3] Settings Mutation & Centralized Persistence ---');

    const updateSettings = createUpdateSettings({ pool: mockPool, uploadDir: testUploadDir });

    // 3.1 Unauthenticated rejection
    const unauthReq = { body: { pharmacyName: 'Hacked Pharmacy' }, user: null };
    const unauthRes = createMockRes();
    await updateSettings(unauthReq, unauthRes);
    assert(unauthRes.statusCode === 401 && unauthRes.body.code === 'UNAUTHENTICATED', 'Unauthenticated mutation rejected with HTTP 401 UNAUTHENTICATED');

    // 3.2 Path traversal in mutation body
    const traversalReq = {
      user: { id: 'usr-admin-1', isSuperAdmin: true },
      body: { logoColored: '../../etc/passwd' },
    };
    const traversalRes = createMockRes();
    await updateSettings(traversalReq, traversalRes);
    assert(traversalRes.statusCode === 400 && traversalRes.body.code === 'INVALID_PATH', 'Path traversal in logoColored rejected with HTTP 400 INVALID_PATH');

    // 3.3 External URL in mutation body
    const externalReq = {
      user: { id: 'usr-admin-1', isSuperAdmin: true },
      body: { logoColored: 'https://evil.org/fake-logo.webp' },
    };
    const externalRes = createMockRes();
    await updateSettings(externalReq, externalRes);
    assert(externalRes.statusCode === 400 && externalRes.body.code === 'EXTERNAL_URL_NOT_ALLOWED', 'External URL in logoColored rejected with HTTP 400 EXTERNAL_URL_NOT_ALLOWED');

    // 3.4 Non-existent file in mutation body
    const missingFileReq = {
      user: { id: 'usr-admin-1', isSuperAdmin: true },
      body: { logoColored: 'ghost-logo.webp' },
    };
    const missingFileRes = createMockRes();
    await updateSettings(missingFileReq, missingFileRes);
    assert(missingFileRes.statusCode === 400 && missingFileRes.body.code === 'REFERENCED_FILE_NOT_FOUND', 'Non-existent file in logoColored rejected with HTTP 400 REFERENCED_FILE_NOT_FOUND');

    // 3.5 Invalid hex color
    const invalidColorReq = {
      user: { id: 'usr-admin-1', isSuperAdmin: true },
      body: { primaryColor: 'rgb(255,0,0)' },
    };
    const invalidColorRes = createMockRes();
    await updateSettings(invalidColorReq, invalidColorRes);
    assert(invalidColorRes.statusCode === 400 && invalidColorRes.body.code === 'INVALID_COLOR', 'Non-hex primaryColor rejected with HTTP 400 INVALID_COLOR');

    // 3.6 Authorized Super Admin updates logo and branding
    const validUpdateReq = {
      user: { id: 'usr-admin-1', username: 'superadmin', isSuperAdmin: true },
      body: {
        pharmacyName: 'Bagan Medical Hall Staging',
        logoColored: 'website_images/existing-disk-logo.webp',
        logoWhite: 'website_images/existing-disk-logo.webp',
        primaryColor: '#0369a1',
        secondaryColor: '#0d9488',
        tagline: 'Precision Healthcare & POS',
      },
    };
    const validUpdateRes = createMockRes();
    await updateSettings(validUpdateReq, validUpdateRes);

    assert(validUpdateRes.statusCode === 200, 'Authorized settings update succeeds with HTTP 200');
    assert(validUpdateRes.body.status === 'ok', 'Update response status is "ok"');
    assert(validUpdateRes.body.settings.logoColored === 'website_images/existing-disk-logo.webp', 'Response includes updated logoColored');

    // Verify PostgreSQL system_settings table updated
    assert(mockPool.systemSettings.has('branding'), 'Database system_settings has consolidated "branding" row');
    assert(mockPool.systemSettings.has('logoColored'), 'Database system_settings has individual "logoColored" row');
    assert(mockPool.systemSettings.get('logoColored') === 'website_images/existing-disk-logo.webp', 'logoColored value stored in system_settings');
    assert(mockPool.systemSettings.get('pharmacyName') === 'Bagan Medical Hall Staging', 'pharmacyName value stored in system_settings');

    // Verify filesystem settings.json updated atomically
    const diskSettingsFile = path.join(testUploadDir, 'settings.json');
    assert(fs.existsSync(diskSettingsFile), 'settings.json written to upload directory');
    const diskContent = JSON.parse(fs.readFileSync(diskSettingsFile, 'utf8'));
    assert(diskContent.logoColored === 'website_images/existing-disk-logo.webp', 'settings.json on disk contains active logoColored');
    assert(diskContent.pharmacyName === 'Bagan Medical Hall Staging', 'settings.json on disk contains active pharmacyName');

    // Verify administrative audit log recorded
    assert(mockPool.auditLogs.length > 0, 'Administrative audit log recorded in permission_audit_logs');
    assert(mockPool.auditLogs[0].action === 'branding_update', 'Audit log action is "branding_update"');
    assert(mockPool.auditLogs[0].adminId === 'usr-admin-1', 'Audit log adminId matches authenticated admin');

    // 3.7 PostgreSQL failure returns HTTP 500 (Fail-Closed)
    const failingDbPool = {
      query: async (sql) => {
        if (sql.toLowerCase().includes('from media_files')) {
          return { rows: [{ id: 'med-01', filename: 'existing-disk-logo.webp' }] };
        }
        if (sql.toLowerCase().includes('insert into system_settings')) {
          throw new Error('connection to server at "postgres-staging.internal" (10.0.0.5) failed: Connection refused');
        }
        return { rows: [] };
      },
    };

    const failClosedUploadDir = path.join(testTempDir, 'fail_closed_test_dir');
    fs.mkdirSync(failClosedUploadDir, { recursive: true });
    const initialSettingsJson = { pharmacyName: 'Unchanged Baseline Pharmacy', logoColored: 'website_images/default-logo-colored.svg' };
    fs.writeFileSync(path.join(failClosedUploadDir, 'settings.json'), JSON.stringify(initialSettingsJson, null, 2), 'utf8');

    const failingUpdateSettings = createUpdateSettings({ pool: failingDbPool, uploadDir: failClosedUploadDir });
    const failingReq = {
      user: { id: 'usr-admin-1', username: 'superadmin', isSuperAdmin: true },
      body: {
        pharmacyName: 'Should Not Persist On Failure',
        logoColored: 'website_images/existing-disk-logo.webp',
      },
    };
    const failingRes = createMockRes();
    await failingUpdateSettings(failingReq, failingRes);

    assert(failingRes.statusCode === 500, 'PostgreSQL failure returns HTTP 500');
    assert(failingRes.body.status === 'error', 'PostgreSQL failure reports status "error"');
    assert(failingRes.body.code === 'PERSISTENCE_FAILED', 'PostgreSQL failure returns code "PERSISTENCE_FAILED"');
    assert(failingRes.body.message === 'Failed to persist branding settings to the database.', 'PostgreSQL failure returns safe client error message');
    assert(!JSON.stringify(failingRes.body).includes('postgres-staging.internal'), 'Raw database errors and hostnames are not exposed in response');

    // 3.8 PostgreSQL failure does NOT write or modify settings.json
    const diskContentAfterFailure = JSON.parse(fs.readFileSync(path.join(failClosedUploadDir, 'settings.json'), 'utf8'));
    assert(diskContentAfterFailure.pharmacyName === 'Unchanged Baseline Pharmacy', 'PostgreSQL failure preserves untouched settings.json on disk');
    assert(diskContentAfterFailure.pharmacyName !== 'Should Not Persist On Failure', 'Failed update was NOT written to filesystem settings.json');

    // -----------------------------------------------------------------
    // TEST GROUP 4: Multi-Browser & Incognito Simulation
    // -----------------------------------------------------------------
    console.log('\n--- [Test Group 4] Multi-Browser & Incognito Simulation ---');

    // A fresh browser or private/incognito window starts with NO cookies and NO localStorage.
    // It issues an unauthenticated GET /api/settings request.
    const incognitoReq = {};
    const incognitoRes = createMockRes();
    await getPublic(incognitoReq, incognitoRes);

    assert(incognitoRes.statusCode === 200, 'Incognito window fetches /api/settings with HTTP 200');
    assert(incognitoRes.body.logoColored === 'website_images/existing-disk-logo.webp', 'Incognito session retrieves server-authoritative colored logo');
    assert(incognitoRes.body.logoWhite === 'website_images/existing-disk-logo.webp', 'Incognito session retrieves server-authoritative white logo');
    assert(incognitoRes.body.pharmacyName === 'Bagan Medical Hall Staging', 'Incognito session retrieves server-authoritative pharmacy name');
    assert(incognitoRes.body.primaryColor === '#0369a1', 'Incognito session retrieves server-authoritative primary color');

    // -----------------------------------------------------------------
    // TEST GROUP 5: Media Deletion Reference Protection
    // -----------------------------------------------------------------
    console.log('\n--- [Test Group 5] Media Deletion Reference Protection ---');

    // 5.1 Active logo reference protection in system_settings
    // 'existing-disk-logo.webp' is currently active in system_settings
    const refResultActive = await checkMediaReferences('existing-disk-logo.webp', { pool: mockPool, uploadDir: testUploadDir });
    assert(refResultActive.isReferenced === true, 'Active logo is marked isReferenced: true by checkMediaReferences');
    assert(refResultActive.source && refResultActive.source.includes('settings'), 'Reference source identifies system settings');

    // 5.2 Unreferenced asset check
    const refResultUnreferenced = await checkMediaReferences('completely-unreferenced-image.webp', { pool: mockPool, uploadDir: testUploadDir });
    assert(refResultUnreferenced.isReferenced === false, 'Unreferenced media asset returns isReferenced: false');

    // 5.3 System core protected asset check
    const refResultCore = await checkMediaReferences('default-logo-colored.svg', { pool: mockPool, uploadDir: testUploadDir });
    assert(refResultCore.isReferenced === true, 'Permanent system asset default-logo-colored.svg is permanently protected');

    // -----------------------------------------------------------------
    // TEST GROUP 6: Express Router Declarations & Server Mounting
    // -----------------------------------------------------------------
    console.log('\n--- [Test Group 6] Express Router Declarations & Server Mounting ---');

    const routesSrc = fs.readFileSync(path.join(rootDir, 'backend', 'settingsRoutes.js'), 'utf8');
    assert(routesSrc.includes('createSettingsRouter'), 'settingsRoutes.js declares createSettingsRouter factory');
    assert(routesSrc.includes('requirePermission(\'branding\')'), 'settingsRoutes.js enforces branding permission check');
    assert(routesSrc.includes('validateCsrf'), 'settingsRoutes.js enforces validateCsrf anti-CSRF check');
    assert(routesSrc.includes('requireAuth'), 'settingsRoutes.js enforces requireAuth session check');
    assert(routesSrc.includes('router.get([\'/\', \'/branding\']'), 'settingsRoutes.js exposes public GET / and /branding routes');

    const serverSrc = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');
    assert(serverSrc.includes("app.use('/api/settings', settingsRouter)"), 'server.js mounts /api/settings');
    assert(serverSrc.includes("app.use('/api/branding', settingsRouter)"), 'server.js mounts /api/branding');

    const indexSrc = fs.readFileSync(path.join(rootDir, 'backend', 'index.js'), 'utf8');
    assert(indexSrc.includes('createSettingsRouter') && indexSrc.includes('settingsRouter'), 'backend/index.js exports settingsRouter');
    assert(indexSrc.includes('getPublicSettings') && indexSrc.includes('updateSettings'), 'backend/index.js exports settingsController methods');

  } finally {
    // Cleanup temporary directory
    try {
      fs.rmSync(testTempDir, { recursive: true, force: true });
    } catch (_) {}
  }

  console.log('\n======================================================================');
  console.log(` RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Unhandled test suite failure:', err);
  process.exit(1);
});
