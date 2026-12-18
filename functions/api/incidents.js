// GET /api/incidents — incidentes do snapshot no Cloudflare KV.
//
// Duas fontes alimentam o KV (a leitura é sempre do KV):
//   1. Push: POST /api/sync (agente no PC do SOC ou fluxo Premium).
//   2. Pull: se DROPBOX_FILE_URL estiver configurada, um GET nela (link
//      compartilhado do Dropbox, dl=1) atualiza o KV quando o snapshot
//      tem mais de 60s ou quando ?refresh=1 é pedido pelo botão manual.
// Sem fonte configurada e sem snapshot: 503 DATA_NOT_SYNCED.
//
// `lastUpdated` é o instante do arquivo de origem (Last-Modified do
// Dropbox ou instante do push); `stale:true` quando esse instante está
// além de SYNC_STALE_AFTER_MINUTES, ou quando o pull falhou e servimos
// o snapshot anterior (com `warningCode`, nunca silenciosamente).

import {
  getConfig,
  normalizeSourceUrl,
  requireKvBinding,
} from '../_lib/config.js';
import { AppError, ErrorCodes } from '../_lib/errors.js';
import { errorResponse, jsonResponse, readTextWithLimit } from '../_lib/http.js';
import { logError, logInfo, logWarn } from '../_lib/logger.js';
import {
  createIncidentsStore,
  MAX_SYNC_BODY_CHARS,
  validateIncidentsPayload,
} from '../_lib/store.js';

const PULL_CACHE_MS = 60_000;
// Cooldown anti-abuso: mesmo com ?refresh=1, pulls repetidos dentro desta
// janela servem o snapshot — evita martelar Dropbox/KV via spam de requests.
const MIN_PULL_INTERVAL_MS = 15_000;

/** Baixa e valida o JSON da URL de origem (Dropbox dl=1). */
async function pullFromSource(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'follow',
      signal: controller.signal,
    });
  } catch (error) {
    const timedOut = error?.name === 'AbortError' || error?.name === 'TimeoutError';
    throw new AppError(
      timedOut ? ErrorCodes.REQUEST_TIMEOUT : ErrorCodes.DROPBOX_FETCH_FAILED,
      timedOut ? 'Tempo esgotado ao buscar o arquivo.' : 'Falha ao buscar o arquivo de incidentes.',
      { status: 502, retryable: true },
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    logWarn('incidents_pull_http_error', { status: response.status });
    throw new AppError(
      ErrorCodes.DROPBOX_FETCH_FAILED,
      'Falha ao buscar o arquivo de incidentes.',
      { status: 502, upstreamStatus: response.status, retryable: response.status >= 500 },
    );
  }

  const text = await readTextWithLimit(response, MAX_SYNC_BODY_CHARS);

  let payload;
  try {
    payload = JSON.parse(text);
    if (typeof payload === 'string') payload = JSON.parse(payload);
  } catch {
    logWarn('incidents_pull_invalid_json', {
      contentType: response.headers.get('content-type') ?? undefined,
    });
    throw new AppError(
      ErrorCodes.DROPBOX_FETCH_FAILED,
      'O arquivo de incidentes não é um JSON válido.',
      { status: 502 },
    );
  }

  const { data, droppedCount } = validateIncidentsPayload(payload);
  const lastModified = response.headers.get('last-modified');
  const lmDate = lastModified ? new Date(lastModified) : null;
  return {
    data,
    droppedCount,
    updatedAtDate:
      lmDate && !Number.isNaN(lmDate.getTime()) ? lmDate : new Date(),
  };
}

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
    const url = new URL(request.url);
    const forceRefresh =
      url.searchParams.get('refresh') === '1' ||
      url.searchParams.get('refresh') === 'true';

    let record = await store.getRecord();
    let source = 'kv';
    let warningCode = null;

    const cacheFresh =
      record && Date.now() - record.fetchedAtDate.getTime() < PULL_CACHE_MS;
    const pullDue =
      !record ||
      Date.now() - record.fetchedAtDate.getTime() >= MIN_PULL_INTERVAL_MS;

    if (config.dropboxConfigured && pullDue && (!cacheFresh || forceRefresh)) {
      try {
        const pulled = await pullFromSource(
          normalizeSourceUrl(config.dropboxFileUrl),
          config.requestTimeoutMs,
        );
        record = await store.putIncidents(pulled.data, {
          updatedAtDate: pulled.updatedAtDate,
        });
        source = 'dropbox';
        logInfo('api_incidents_pull_ok', {
          status: 200,
          count: record.count,
          droppedCount: pulled.droppedCount,
        });
      } catch (error) {
        warningCode =
          error instanceof AppError ? error.code : ErrorCodes.DROPBOX_FETCH_FAILED;
        logWarn('api_incidents_pull_failed', {
          code: warningCode,
          upstreamStatus:
            error instanceof AppError ? error.upstreamStatus ?? undefined : undefined,
        });
        if (!record) throw error;
        // Serve o snapshot anterior sinalizado pelo chamador (stale).
      }
    }

    if (!record) {
      throw new AppError(
        ErrorCodes.DATA_NOT_SYNCED,
        'Nenhum dado sincronizado ainda. Verifique a sincronização (agente no PC do SOC ou arquivo no Dropbox).',
        { status: 503 },
      );
    }

    const ageMs = Date.now() - record.updatedAtDate.getTime();
    const stale =
      Boolean(warningCode) ||
      (config.staleAfterMs > 0 && ageMs > config.staleAfterMs);

    logInfo('api_incidents_ok', {
      status: 200,
      durationMs: Date.now() - startedAt,
      count: record.count,
      source,
      stale,
    });

    return jsonResponse({
      success: true,
      count: record.count,
      lastUpdated: record.updatedAt,
      source,
      stale,
      ...(warningCode ? { warningCode } : {}),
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
