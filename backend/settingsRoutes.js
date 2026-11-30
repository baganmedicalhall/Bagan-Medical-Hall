/**
 * backend/settingsRoutes.js - Express Router for Centralized System Settings & Branding
 * Bagan Medical Hall Pharmacy POS & Accounting
 */

import { Router } from 'express';
import {
  createGetPublicSettings,
  createUpdateSettings,
  getPublicSettings as defaultGetPublicSettings,
  updateSettings as defaultUpdateSettings,
} from './settingsController.js';
import {
  requireAuth,
  requirePermission,
  validateCsrf,
} from './authMiddleware.js';

/**
 * Creates a configured Settings & Branding router.
 *
 * @param {object} [options]
 * @param {object} [options.pool] PostgreSQL connection pool
 * @param {string} [options.uploadDir] Directory for storing settings.json and media
 * @returns {Router} Configured Express router
 */
export function createSettingsRouter({ pool, uploadDir } = {}) {
  const router = Router();

  const getPublic = pool || uploadDir
    ? createGetPublicSettings({ pool, uploadDir })
    : defaultGetPublicSettings;

  const update = pool || uploadDir
    ? createUpdateSettings({ pool, uploadDir })
    : defaultUpdateSettings;

  // 1. Public Branding & Settings Endpoints (Unauthenticated)
  router.get(['/', '/branding'], getPublic);

  // 2. Authoritative Settings Mutation Endpoints (Authenticated + CSRF + Branding Permission)
  router.post(['/', '/branding'], requireAuth, requirePermission('branding'), validateCsrf, update);
  router.put(['/', '/branding'], requireAuth, requirePermission('branding'), validateCsrf, update);

  return router;
}

export const settingsRouter = createSettingsRouter();
export default settingsRouter;
