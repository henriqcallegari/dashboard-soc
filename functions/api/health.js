// GET /api/health — saúde da aplicação, sem dados sensíveis.
//
// Nunca retorna SYNC_SECRET, nem dados de incidentes. Retorna apenas
// booleanos/códigos e o instante do último sync.
//
// ?deep=1 lê o KV e informa se já existe dado sincronizado e quando foi.

import {
  getConfig,
  missingConfiguration,
  normalizeSourceUrl,
} from '../_lib/config.js';
import { ErrorCodes } from '../_lib/errors.js';
import { jsonResponse } from '../_lib/http.js';
import { logInfo, logWarn } from '../_lib/logger.js';
import { createIncidentsStore } from '../_lib/store.js';

export async function onRequest(context) {
  const request = context.request;

  if (request.method !== 'GET') {
    return jsonResponse(
      {
        success: false,
        error: {
          code: ErrorCodes.METHOD_NOT_ALLOWED,
          message: 'Método não permitido. Use GET.',
        },
      },
      { status: 405, headers: { Allow: 'GET' } },
    );
  }

  const env = context.env || {};
  const missing = missingConfiguration(env);
  const config = getConfig(env);

  const url = new URL(request.url);
  const deepRequested = url.searchParams.get('deep') === '1';

  const checks = {
    configuration: { ok: missing.length === 0, missing },
    storage: { bindingPresent: config.hasKvBinding },
  };

  let ok = missing.length === 0;

  if (deepRequested && config.hasKvBinding) {
    try {
      const store = createIncidentsStore({ kv: env.INCIDENTS_KV });
      const record = await store.getRecord();
      checks.storage.hasData = Boolean(record);
      checks.storage.updatedAt = record ? record.updatedAt : null;
      checks.storage.ok = Boolean(record);
      if (!record && config.dropboxConfigured) {
        // Sem snapshot ainda, mas a origem Dropbox pode estar acessível:
        // a primeira leitura de /api/incidents fará o pull e gravará o KV.
        const probe = await fetch(normalizeSourceUrl(config.dropboxFileUrl), {
          method: 'GET',
          headers: { Accept: 'application/json' },
          redirect: 'follow',
        });
        checks.storage.ok = probe.ok;
        checks.storage.viaDropbox = probe.ok;
        try {
          await probe.body?.cancel?.();
        } catch {
          /* ignore */
        }
        if (!probe.ok) {
          ok = false;
          checks.storage.code = ErrorCodes.DROPBOX_FETCH_FAILED;
        }
      } else if (!record) {
        ok = false;
        checks.storage.code = ErrorCodes.DATA_NOT_SYNCED;
      }
    } catch (error) {
      ok = false;
      checks.storage.ok = false;
      checks.storage.code = error?.code || 'UNKNOWN';
      logWarn('health_deep_check_failed', { code: error?.code });
    }
  }

  const body = {
    success: true,
    status: ok ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    version: config.appVersion,
    checks,
  };

  logInfo('api_health', { status: ok ? 200 : 503 });
  return jsonResponse(body, { status: ok ? 200 : 503 });
}
