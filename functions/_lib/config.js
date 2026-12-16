// Configuração do backend (arquitetura Power Automate → KV).
//
// SECRET (Cloudflare Secret — nunca versionado, nunca no frontend):
//   SYNC_SECRET   — segredo compartilhado entre o fluxo do Power Automate
//                   (cabeçalho X-Sync-Secret) e o endpoint POST /api/sync.
//
// BINDING (não secreto): INCIDENTS_KV (Cloudflare KV, ver wrangler.toml).
//
// Variáveis não secretas:
//   SYNC_STALE_AFTER_MINUTES — idade máxima do último sync antes de a API
//                              marcar stale:true (padrão 1440 = 24h; 0 = nunca)
//   APP_VERSION

import { AppError, ErrorCodes } from './errors.js';

export const KV_BINDING_NAME = 'INCIDENTS_KV';

function parseIntInRange(raw, fallback, min, max) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** Nomes do que está faltando (nunca valores) — seguro para log/health. */
export function missingConfiguration(env = {}) {
  const missing = [];
  if (!String(env.SYNC_SECRET ?? '').trim()) missing.push('SYNC_SECRET');
  if (!env[KV_BINDING_NAME]) missing.push(KV_BINDING_NAME);
  return missing;
}

export function getConfig(env = {}) {
  return {
    syncSecret: String(env.SYNC_SECRET ?? ''),
    hasKvBinding: Boolean(env[KV_BINDING_NAME]),
    staleAfterMs:
      parseIntInRange(env.SYNC_STALE_AFTER_MINUTES, 1440, 0, 100_800) * 60_000,
    appVersion: String(env.APP_VERSION || '1.0.0').trim() || '1.0.0',
  };
}

function configurationError(missing) {
  const err = new AppError(
    ErrorCodes.CONFIGURATION_ERROR,
    'Configuração incompleta no servidor.',
    { status: 500 },
  );
  err.missingConfig = missing; // apenas nomes — seguro para log/health
  return err;
}

/** Exige segredo + KV (usado pelo POST /api/sync). */
export function requireSyncConfig(env = {}) {
  const missing = missingConfiguration(env);
  if (missing.length > 0) throw configurationError(missing);
  return getConfig(env);
}

/** Exige apenas o binding KV (usado pelo GET /api/incidents). */
export function requireKvBinding(env = {}) {
  if (!env[KV_BINDING_NAME]) {
    throw configurationError([KV_BINDING_NAME]);
  }
  return env[KV_BINDING_NAME];
}
