// GET /api/health — saúde da aplicação, sem dados sensíveis.
//
// Nunca retorna Tenant ID, Client ID, Client Secret, tokens, Site ID,
// nomes de analistas ou incidentes. Retorna apenas booleanos/códigos.
//
// ?deep=1 (ou HEALTH_DEEP_CHECK=true) tenta, adicionalmente, resolver o
// site e a biblioteca no Graph — útil no roteiro de validação pós-deploy.
// Deve ficar atrás do Cloudflare Access junto com o restante de /api/*.

import { incidentsCache } from '../_lib/cache.js';
import { getConfig, missingSecrets } from '../_lib/config.js';
import { ErrorCodes } from '../_lib/errors.js';
import { jsonResponse } from '../_lib/http.js';
import { logInfo, logWarn } from '../_lib/logger.js';
import { getServices } from '../_lib/services.js';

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
  const missing = missingSecrets(env);
  const config = getConfig(env);
  const cached = incidentsCache.get();

  const url = new URL(request.url);
  const deepRequested =
    url.searchParams.get('deep') === '1' || config.healthDeepCheck;

  const checks = {
    configuration: { ok: missing.length === 0, missing },
    cache: {
      hasIncidents: Boolean(cached?.value),
      fetchedAt: cached ? new Date(cached.fetchedAtMs).toISOString() : null,
    },
  };

  let ok = missing.length === 0;

  if (deepRequested && ok) {
    try {
      const { sharePoint } = getServices(env);
      const graph = await sharePoint.checkGraphAccess();
      checks.graph = { ok: true, ...graph };
    } catch (error) {
      ok = false;
      checks.graph = {
        ok: false,
        siteReachable: false,
        driveFound: false,
        code: error?.code || 'UNKNOWN',
      };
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
