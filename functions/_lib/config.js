// Configuração do backend.
//
// SEGREDOS (Cloudflare Secrets — nunca versionados, nunca no frontend):
//   TENANT_ID, CLIENT_ID, CLIENT_SECRET
//
// Variáveis não secretas (wrangler.toml [vars] ou painel da Cloudflare):
//   SITE_HOSTNAME, SITE_PATH, DRIVE_NAME, FILE_PATH, GRAPH_SITE_ID (opcional),
//   CACHE_TTL_SECONDS, REQUEST_TIMEOUT_MS, GRAPH_MAX_RETRIES,
//   HEALTH_DEEP_CHECK, APP_VERSION

import { AppError, ErrorCodes } from './errors.js';

const REQUIRED_SECRETS = ['TENANT_ID', 'CLIENT_ID', 'CLIENT_SECRET'];

const GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0';

function parseIntInRange(raw, fallback, min, max) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseBoolean(raw, fallback = false) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  return ['true', '1', 'yes'].includes(String(raw).trim().toLowerCase());
}

function normalizeSitePath(raw) {
  const path = String(raw || '/sites/NUMAD').trim();
  const withSlash = path.startsWith('/') ? path : `/${path}`;
  return withSlash.replace(/\/+$/, '') || '/';
}

function normalizeFilePath(raw) {
  const clean = String(raw || 'DashboardSOC/soc_data.json')
    .trim()
    .replace(/^\/+/, '');
  if (clean.split('/').some((segment) => segment === '..')) {
    throw new AppError(
      ErrorCodes.CONFIGURATION_ERROR,
      'Configuração inválida: FILE_PATH não pode conter "..".',
      { status: 500 },
    );
  }
  return clean;
}

/**
 * Retorna apenas quais segredos estão faltando (nomes, nunca valores).
 * Usado pelo /api/health e pelos logs.
 */
export function missingSecrets(env = {}) {
  return REQUIRED_SECRETS.filter(
    (name) => !String(env[name] ?? '').trim(),
  );
}

/**
 * Monta a configuração efetiva. Não lança por segredo ausente — quem decide
 * é requireConfig(); aqui apenas normalizamos os valores.
 */
export function getConfig(env = {}) {
  const tenantId = String(env.TENANT_ID ?? '').trim();

  return {
    tenantId,
    clientId: String(env.CLIENT_ID ?? '').trim(),
    clientSecret: String(env.CLIENT_SECRET ?? ''),
    tokenUrl: tenantId
      ? `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`
      : '',
    graphBaseUrl: GRAPH_BASE_URL,
    siteHostname: String(env.SITE_HOSTNAME || 'tjdf.sharepoint.com').trim(),
    sitePath: normalizeSitePath(env.SITE_PATH),
    // Site ID opcional: se informado, a busca por hostname/caminho é pulada.
    siteId: String(env.GRAPH_SITE_ID ?? '').trim(),
    driveName: String(env.DRIVE_NAME || 'Documentos Compartilhados').trim(),
    filePath: normalizeFilePath(env.FILE_PATH),
    cacheTtlMs:
      parseIntInRange(env.CACHE_TTL_SECONDS, 60, 0, 3600) * 1000,
    requestTimeoutMs: parseIntInRange(env.REQUEST_TIMEOUT_MS, 15_000, 1000, 60_000),
    maxRetries: parseIntInRange(env.GRAPH_MAX_RETRIES, 3, 0, 5),
    healthDeepCheck: parseBoolean(env.HEALTH_DEEP_CHECK, false),
    appVersion: String(env.APP_VERSION || '1.0.0').trim() || '1.0.0',
  };
}

/** Configuração válida ou AppError CONFIGURATION_ERROR (sem vazar valores). */
export function requireConfig(env = {}) {
  const missing = missingSecrets(env);
  if (missing.length > 0) {
    const err = new AppError(
      ErrorCodes.CONFIGURATION_ERROR,
      'Configuração incompleta no servidor.',
      { status: 500 },
    );
    err.missingConfig = missing; // apenas nomes — seguro para log/health
    throw err;
  }
  const config = getConfig(env);
  if (
    config.tenantId.includes('/') ||
    config.tenantId.includes('\\') ||
    config.tenantId.includes('..')
  ) {
    throw new AppError(
      ErrorCodes.CONFIGURATION_ERROR,
      'Configuração inválida no servidor.',
      { status: 500 },
    );
  }
  return config;
}
