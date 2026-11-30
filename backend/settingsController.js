/**
 * backend/settingsController.js - Centralized System Settings & Branding Controller
 * Bagan Medical Hall Pharmacy POS & Accounting
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { query as defaultQuery, pool as defaultPool } from './db.js';

// Default system branding values
export const DEFAULT_PUBLIC_SETTINGS = {
  pharmacyName: 'Bagan Medical Hall',
  name: 'Bagan Medical Hall',
  tagline: 'Your Trusted Pharmacy & Clinical Dispensary',
  logoType: 'image',
  logoColored: 'website_images/default-logo-colored.svg',
  logoWhite: 'website_images/default-logo-white.svg',
  fallbackLogoImage: 'website_images/default-logo-fallback.svg',
  primaryColor: '#0284c7',
  secondaryColor: '#0f766e',
  contacts: '+1 (555) 342-8800 | admin.baganmedicalhall@gmail.com',
  phone: '+1 (555) 342-8800',
  email: 'admin.baganmedicalhall@gmail.com',
  address: '104 Healthcare Avenue, Medical District, Suite 101',
};

// Whitelist of public branding keys (Never expose sensitive internals)
export const PUBLIC_SETTINGS_WHITELIST = new Set([
  'pharmacyName',
  'name',
  'tagline',
  'logoType',
  'logoColored',
  'logoWhite',
  'fallbackLogoImage',
  'primaryColor',
  'secondaryColor',
  'contacts',
  'phone',
  'email',
  'address',
]);

// Protected built-in SVG fallback assets that always exist
const BUILTIN_DEFAULT_ASSETS = new Set([
  'website_images/default-logo-colored.svg',
  'website_images/default-logo-white.svg',
  'website_images/default-logo-fallback.svg',
  'default-logo-colored.svg',
  'default-logo-white.svg',
  'default-logo-fallback.svg',
]);

/**
 * Validates a logo asset path:
 * 1. Blocks path traversal (..)
 * 2. Blocks null bytes and invalid characters
 * 3. Blocks external URL schemes (http://, https://, //, ftp:, javascript:, data:)
 * 4. Verifies the referenced asset exists on disk or in the media_files database
 */
export async function validateLogoPath(rawPath, { uploadDir = null, pool = defaultPool } = {}) {
  if (!rawPath || typeof rawPath !== 'string') {
    return { ok: true, cleanPath: '' };
  }

  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { ok: true, cleanPath: '' };
  }

  // 1. Path traversal & control character check
  if (trimmed.includes('..') || trimmed.includes('\0') || trimmed.includes('\\')) {
    return {
      ok: false,
      code: 'INVALID_PATH',
      message: 'Path traversal or invalid characters detected in logo path.',
    };
  }

  // 2. Disallow external URLs and inline data schemes
  if (/^(https?:|\/\/|ftp:|javascript:|data:)/i.test(trimmed)) {
    return {
      ok: false,
      code: 'EXTERNAL_URL_NOT_ALLOWED',
      message: 'External URLs, protocols, or inline data URIs are not permitted for persistent server logos.',
    };
  }

  // Normalize path format
  const baseFilename = path.basename(trimmed);

  // 3. Built-in system assets always pass existence check
  if (BUILTIN_DEFAULT_ASSETS.has(trimmed) || BUILTIN_DEFAULT_ASSETS.has(baseFilename)) {
    return { ok: true, cleanPath: trimmed };
  }

  // 4. Check existence on filesystem
  const candidateDirs = [];
  if (uploadDir) candidateDirs.push(uploadDir);
  candidateDirs.push(path.join(process.cwd(), 'website_images'));
  if (process.env.MEDIA_STORAGE_DIR) candidateDirs.push(process.env.MEDIA_STORAGE_DIR);

  let fileExistsOnDisk = false;
  for (const dir of candidateDirs) {
    if (dir && fs.existsSync(path.join(dir, baseFilename))) {
      fileExistsOnDisk = true;
      break;
    }
  }

  // Also check direct relative workspace path
  if (!fileExistsOnDisk) {
    const directPath = path.resolve(process.cwd(), trimmed.replace(/^\//, ''));
    if (fs.existsSync(directPath)) {
      fileExistsOnDisk = true;
    }
  }

  if (fileExistsOnDisk) {
    return { ok: true, cleanPath: trimmed };
  }

  // 5. Check existence in PostgreSQL media_files table
  const queryFn = pool && typeof pool.query === 'function' ? pool.query.bind(pool) : defaultQuery;
  try {
    const res = await queryFn(
      `SELECT id FROM media_files WHERE filename = $1 OR original_filename = $1 LIMIT 1`,
      [baseFilename]
    );
    if (res && res.rows && res.rows.length > 0) {
      return { ok: true, cleanPath: trimmed };
    }
  } catch (dbErr) {
    // If table doesn't exist or DB is offline, log and proceed with disk verdict
    console.warn('[SETTINGS] media_files database check deferred:', dbErr.message);
  }

  return {
    ok: false,
    code: 'REFERENCED_FILE_NOT_FOUND',
    message: `Referenced media asset does not exist on server: ${baseFilename}`,
  };
}

/**
 * GET /api/settings and GET /api/branding
 * Public unauthenticated endpoint providing centralized branding and logo configurations.
 * Reads from PostgreSQL system_settings table with graceful filesystem fallback.
 */
export function createGetPublicSettings({ pool = defaultPool, uploadDir = null } = {}) {
  return async function getPublicSettings(req, res) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    const result = { ...DEFAULT_PUBLIC_SETTINGS };
    let dbSuccess = false;

    // 1. Try reading from PostgreSQL system_settings table
    const queryFn = pool && typeof pool.query === 'function' ? pool.query.bind(pool) : defaultQuery;
    try {
      const dbRes = await queryFn(
        `SELECT key, value FROM system_settings 
         WHERE key IN ('branding', 'logoColored', 'logoWhite', 'fallbackLogoImage', 
                       'pharmacyName', 'name', 'primaryColor', 'secondaryColor', 
                       'logoType', 'tagline', 'contacts', 'phone', 'email', 'address')`
      );

      if (dbRes && Array.isArray(dbRes.rows) && dbRes.rows.length > 0) {
        dbSuccess = true;
        // First unpack consolidated 'branding' if present
        const brandingRow = dbRes.rows.find(r => r.key === 'branding');
        if (brandingRow && brandingRow.value) {
          const parsed = typeof brandingRow.value === 'string' ? JSON.parse(brandingRow.value) : brandingRow.value;
          if (parsed && typeof parsed === 'object') {
            for (const [k, v] of Object.entries(parsed)) {
              if (PUBLIC_SETTINGS_WHITELIST.has(k) && v !== undefined && v !== null && v !== '') {
                result[k] = v;
              }
            }
          }
        }

        // Overlay specific keys
        for (const row of dbRes.rows) {
          if (row.key === 'branding') continue;
          if (PUBLIC_SETTINGS_WHITELIST.has(row.key) && row.value !== undefined && row.value !== null) {
            let val = row.value;
            if (typeof val === 'string') {
              try {
                // If it was stored as JSONB string like "\"value\""
                const unquoted = JSON.parse(val);
                if (typeof unquoted === 'string') val = unquoted;
              } catch (_) {}
            }
            if (val !== '') {
              result[row.key] = val;
            }
          }
        }
      }
    } catch (err) {
      console.warn('[SETTINGS] Public settings DB query deferred, using filesystem fallback:', err.message);
    }

    // 2. Filesystem fallback if DB had no settings
    if (!dbSuccess) {
      const candidateFiles = [
        uploadDir ? path.join(uploadDir, 'settings.json') : null,
        path.join(process.cwd(), 'website_images', 'settings.json'),
      ].filter(Boolean);

      for (const filePath of candidateFiles) {
        if (fs.existsSync(filePath)) {
          try {
            const raw = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
              for (const [k, v] of Object.entries(parsed)) {
                if (PUBLIC_SETTINGS_WHITELIST.has(k) && v !== undefined && v !== null && v !== '') {
                  result[k] = v;
                }
              }
              break;
            }
          } catch (fileErr) {
            console.warn('[SETTINGS] Error parsing settings.json:', fileErr.message);
          }
        }
      }
    }

    // Ensure name and pharmacyName are consistent
    if (result.pharmacyName && !result.name) result.name = result.pharmacyName;
    if (result.name && !result.pharmacyName) result.pharmacyName = result.name;

    return res.json({
      status: 'ok',
      success: true,
      settings: result,
      ...result,
    });
  };
}

/**
 * POST /api/settings and PUT /api/settings
 * Authenticated & CSRF-protected endpoint to persist system branding and logo configuration.
 * Persists authoritatively to PostgreSQL system_settings and atomically to filesystem settings.json.
 */
export function createUpdateSettings({ pool = defaultPool, uploadDir = null } = {}) {
  const targetDir = uploadDir || path.join(process.cwd(), 'website_images');

  return async function updateSettings(req, res) {
    if (!req.user) {
      return res.status(401).json({
        status: 'error',
        code: 'UNAUTHENTICATED',
        message: 'Authentication required before updating system settings.',
      });
    }

    const body = req.body || {};

    // 1. Validate logo paths
    const logoFields = ['logoColored', 'logoWhite', 'fallbackLogoImage'];
    for (const field of logoFields) {
      if (body[field]) {
        const valRes = await validateLogoPath(body[field], { uploadDir: targetDir, pool });
        if (!valRes.ok) {
          return res.status(400).json({
            status: 'error',
            code: valRes.code,
            message: valRes.message,
            field,
          });
        }
      }
    }

    // 2. Validate hex colors if provided
    const colorRegex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
    if (body.primaryColor && !colorRegex.test(body.primaryColor)) {
      return res.status(400).json({
        status: 'error',
        code: 'INVALID_COLOR',
        message: 'Primary color must be a valid hex color code (e.g. #0284c7).',
      });
    }
    if (body.secondaryColor && !colorRegex.test(body.secondaryColor)) {
      return res.status(400).json({
        status: 'error',
        code: 'INVALID_COLOR',
        message: 'Secondary color must be a valid hex color code (e.g. #0f766e).',
      });
    }

    // 3. Build sanitized update object
    const updatedSettings = {};
    for (const key of PUBLIC_SETTINGS_WHITELIST) {
      if (body[key] !== undefined) {
        updatedSettings[key] = body[key];
      }
    }

    // Ensure name / pharmacyName consistency
    if (updatedSettings.name && !updatedSettings.pharmacyName) {
      updatedSettings.pharmacyName = updatedSettings.name;
    } else if (updatedSettings.pharmacyName && !updatedSettings.name) {
      updatedSettings.name = updatedSettings.pharmacyName;
    }

    // 4. Authoritative persistence into PostgreSQL system_settings table
    const queryFn = pool && typeof pool.query === 'function' ? pool.query.bind(pool) : defaultQuery;
    const userId = req.user.id || null;

    try {
      // Upsert consolidated 'branding' entry
      await queryFn(
        `INSERT INTO system_settings (key, value, updated_by, updated_at)
         VALUES ($1, $2::jsonb, $3, NOW())
         ON CONFLICT (key) DO UPDATE
         SET value = EXCLUDED.value,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()`,
        ['branding', JSON.stringify(updatedSettings), userId]
      );

      // Upsert individual keys for direct reference and indexing
      for (const [k, v] of Object.entries(updatedSettings)) {
        await queryFn(
          `INSERT INTO system_settings (key, value, updated_by, updated_at)
           VALUES ($1, $2::jsonb, $3, NOW())
           ON CONFLICT (key) DO UPDATE
           SET value = EXCLUDED.value,
               updated_by = EXCLUDED.updated_by,
               updated_at = NOW()`,
          [k, JSON.stringify(v), userId]
        );
      }

      // Record administrative audit log
      try {
        const auditId = 'audit_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');
        await queryFn(
          `INSERT INTO permission_audit_logs (id, admin_user_id, target_user_id, action, details, created_at)
           VALUES ($1, $2, NULL, 'branding_update', $3::jsonb, NOW())`,
          [auditId, userId, JSON.stringify({ updatedKeys: Object.keys(updatedSettings) })]
        );
      } catch (auditErr) {
        console.warn('[SETTINGS] Audit log recording deferred:', auditErr.message);
      }
    } catch (dbErr) {
      console.error('[SETTINGS] Database persistence failed:', dbErr.message);
      return res.status(500).json({
        status: 'error',
        code: 'PERSISTENCE_FAILED',
        message: 'Failed to persist branding settings to the database.',
      });
    }

    // 5. Atomic persistence to filesystem settings.json (secondary synchronized copy)
    try {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }

      const settingsFilePath = path.join(targetDir, 'settings.json');
      let existingDiskSettings = {};
      if (fs.existsSync(settingsFilePath)) {
        try {
          existingDiskSettings = JSON.parse(fs.readFileSync(settingsFilePath, 'utf8'));
        } catch (_) {}
      }

      const mergedDiskSettings = { ...existingDiskSettings, ...updatedSettings };
      const tempPath = path.join(targetDir, `settings.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`);
      fs.writeFileSync(tempPath, JSON.stringify(mergedDiskSettings, null, 2), 'utf8');
      fs.renameSync(tempPath, settingsFilePath);
    } catch (fileErr) {
      console.error('[SETTINGS] Failed to save secondary settings copy to disk:', fileErr.message);
    }

    return res.json({
      status: 'ok',
      success: true,
      message: 'Branding and logo settings saved and synchronized successfully.',
      settings: updatedSettings,
      ...updatedSettings,
    });
  };
}

export const getPublicSettings = createGetPublicSettings();
export const updateSettings = createUpdateSettings();
