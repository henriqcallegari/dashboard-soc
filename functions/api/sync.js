// POST /api/sync — recebimento do JSON de incidentes pelo Power Automate.
//
// Autenticação máquina-a-máquina: cabeçalho X-Sync-Secret comparado ao
// secret SYNC_SECRET da Cloudflare (tempo constante). Esta rota NÃO deve
// ficar atrás de login interativo de usuário no Cloudflare Access — no
// painel, crie uma política Bypass separada apenas para /api/sync
// (ver README). O dashboard em si continua protegido pelo Access.
//
// Body: array de incidentes (o conteúdo do soc_data.json).
// Efeito: valida, grava no KV com o instante do sync e responde 200.

import { requireSyncConfig } from '../_lib/config.js';
import { AppError, ErrorCodes } from '../_lib/errors.js';
import { errorResponse, jsonResponse, secretMatches } from '../_lib/http.js';
import { logError, logInfo } from '../_lib/logger.js';
import {
  createIncidentsStore,
  MAX_SYNC_BODY_CHARS,
  validateIncidentsPayload,
} from '../_lib/store.js';

export async function onRequest(context) {
  const startedAt = Date.now();
  const request = context.request;

  if (request.method !== 'POST') {
    return jsonResponse(
      {
        success: false,
        error: {
          code: ErrorCodes.METHOD_NOT_ALLOWED,
          message: 'Método não permitido. Use POST.',
        },
      },
      { status: 405, headers: { Allow: 'POST' } },
    );
  }

  try {
    const config = requireSyncConfig(context.env);

    const providedSecret = request.headers.get('x-sync-secret');
    if (!secretMatches(providedSecret, config.syncSecret)) {
      logError('api_sync_unauthorized', { status: 401 });
      return errorResponse(
        new AppError(ErrorCodes.UNAUTHORIZED, 'Não autorizado.', { status: 401 }),
      );
    }

    const declaredLength = Number(request.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_SYNC_BODY_CHARS) {
      return errorResponse(
        new AppError(ErrorCodes.PAYLOAD_TOO_LARGE, 'JSON excede o tamanho máximo.', {
          status: 413,
        }),
      );
    }

    const text = await request.text();
    if (text.length > MAX_SYNC_BODY_CHARS) {
      return errorResponse(
        new AppError(ErrorCodes.PAYLOAD_TOO_LARGE, 'JSON excede o tamanho máximo.', {
          status: 413,
        }),
      );
    }

    let payload;
    try {
      payload = JSON.parse(text);
      // O Power Automate pode enviar o conteúdo do arquivo como string
      // JSON dentro de uma string JSON (duplamente codificado). Aceita
      // uma única camada extra para não depender da configuração do fluxo.
      if (typeof payload === 'string') {
        payload = JSON.parse(payload);
      }
    } catch {
      return errorResponse(
        new AppError(ErrorCodes.INVALID_JSON, 'O corpo não é um JSON válido.', {
          status: 400,
        }),
      );
    }

    const { data, droppedCount } = validateIncidentsPayload(payload);
    const store = createIncidentsStore({ kv: context.env.INCIDENTS_KV });
    const record = await store.putIncidents(data);

    logInfo('api_sync_ok', {
      status: 200,
      durationMs: Date.now() - startedAt,
      count: record.count,
      droppedCount,
    });

    return jsonResponse({
      success: true,
      count: record.count,
      lastUpdated: record.updatedAt,
      source: 'kv',
    });
  } catch (error) {
    const appError =
      error instanceof AppError
        ? error
        : new AppError(ErrorCodes.INTERNAL_ERROR, 'Erro interno.', { status: 500 });

    logError('api_sync_error', {
      code: appError.code,
      status: appError.status,
      durationMs: Date.now() - startedAt,
      missingConfig: appError.missingConfig,
    });

    return errorResponse(appError);
  }
}
