// GET /api/incidents — incidentes do último sync (Cloudflare KV).
//
// O JSON é gravado pelo Power Automate via POST /api/sync; aqui apenas
// lemos o registro mais recente. A mesma origem do frontend (Pages)
// mantém tudo sem CORS. A rota fica atrás do Cloudflare Access.
//
// Resposta: { success, count, lastUpdated, source, stale, data[] }
// `lastUpdated` é o instante do último sync bem-sucedido; `stale:true`
// quando esse instante está além de SYNC_STALE_AFTER_MINUTES.

import { getConfig, requireKvBinding } from '../_lib/config.js';
import { AppError, ErrorCodes } from '../_lib/errors.js';
import { errorResponse, jsonResponse } from '../_lib/http.js';
import { logError, logInfo } from '../_lib/logger.js';
import { createIncidentsStore } from '../_lib/store.js';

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
    const kv = requireKvBinding(context.env);
    const config = getConfig(context.env);
    const store = createIncidentsStore({ kv });
    const record = await store.getRecord();

    if (!record) {
      throw new AppError(
        ErrorCodes.DATA_NOT_SYNCED,
        'Nenhum dado sincronizado ainda. Verifique o fluxo do Power Automate.',
        { status: 503 },
      );
    }

    const ageMs = Date.now() - record.updatedAtDate.getTime();
    const stale = config.staleAfterMs > 0 && ageMs > config.staleAfterMs;

    logInfo('api_incidents_ok', {
      status: 200,
      durationMs: Date.now() - startedAt,
      count: record.count,
      source: 'kv',
      stale,
    });

    return jsonResponse({
      success: true,
      count: record.count,
      lastUpdated: record.updatedAt,
      source: 'kv',
      stale,
      data: record.data,
    });
  } catch (error) {
    const appError =
      error instanceof AppError
        ? error
        : new AppError(ErrorCodes.INTERNAL_ERROR, 'Erro interno.', { status: 500 });

    logError('api_incidents_error', {
      code: appError.code,
      status: appError.status,
      durationMs: Date.now() - startedAt,
      missingConfig: appError.missingConfig,
    });

    return errorResponse(appError);
  }
}
