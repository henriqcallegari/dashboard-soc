// GET /api/incidents — incidentes do SharePoint via Microsoft Graph.
//
// Mesmo origem do frontend (Cloudflare Pages + Pages Functions), portanto
// nenhuma chamada direta do navegador ao SharePoint e nenhum CORS.
// A rota deve ficar atrás do Cloudflare Access (ver README.md).
//
// Resposta:
//   { success, count, lastUpdated, source, stale, data[] }
// `lastUpdated` é o instante em que os dados foram efetivamente lidos do
// SharePoint; `source` indica "sharepoint" | "cache" | "stale-cache".

import { AppError, ErrorCodes } from '../_lib/errors.js';
import { errorResponse, jsonResponse } from '../_lib/http.js';
import { logError, logInfo } from '../_lib/logger.js';
import { getServices } from '../_lib/services.js';

export async function onRequest(context) {
  const startedAt = Date.now();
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

  try {
    const { incidents } = getServices(context.env);
    const url = new URL(request.url);
    const refreshParam = url.searchParams.get('refresh');
    const forceRefresh = refreshParam === '1' || refreshParam === 'true';

    const result = await incidents.getIncidents({ forceRefresh });

    const durationMs = Date.now() - startedAt;
    logInfo('api_incidents_ok', {
      status: 200,
      durationMs,
      count: result.data.length,
      source: result.source,
      stale: result.stale,
    });

    return jsonResponse({
      success: true,
      count: result.data.length,
      lastUpdated: result.fetchedAt.toISOString(),
      source: result.source,
      stale: result.stale,
      ...(result.warningCode ? { warningCode: result.warningCode } : {}),
      data: result.data,
    });
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const appError =
      error instanceof AppError
        ? error
        : new AppError(ErrorCodes.INTERNAL_ERROR, 'Erro interno.', { status: 500 });

    logError('api_incidents_error', {
      code: appError.code,
      status: appError.status,
      upstreamStatus: appError.upstreamStatus ?? undefined,
      durationMs,
      missingConfig: appError.missingConfig,
    });

    return errorResponse(appError);
  }
}
