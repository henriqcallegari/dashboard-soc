// Utilidades HTTP do backend: resposta JSON padronizada, timeout com
// AbortController e retry com backoff para 429/5xx e falhas de rede.

import { AppError, ErrorCodes } from './errors.js';
import { logWarn } from './logger.js';
import { applySecurityHeaders } from './security.js';

export const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Response JSON com cabeçalhos de segurança. `api=true` força no-store. */
export function jsonResponse(body, { status = 200, headers = {}, api = true } = {}) {
  const finalHeaders = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    ...headers,
  });
  applySecurityHeaders(finalHeaders, { api });
  return new Response(JSON.stringify(body), {
    status,
    headers: finalHeaders,
  });
}

/** Envelope de erro padronizado: { success:false, error:{code,message} }. */
export function errorResponse(appError) {
  const err =
    appError instanceof AppError
      ? appError
      : new AppError(ErrorCodes.INTERNAL_ERROR, 'Erro interno.', { status: 500 });
  return jsonResponse(
    {
      success: false,
      error: { code: err.code, message: err.message },
    },
    { status: err.status },
  );
}

export function parseRetryAfterMs(response, capMs = 10_000) {
  const raw =
    typeof response?.headers?.get === 'function'
      ? response.headers.get('Retry-After')
      : null;
  if (!raw) return null;
  const seconds = Number.parseInt(raw, 10);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, capMs);
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(dateMs - Date.now(), capMs));
  }
  return null;
}

function backoffMs(attempt, retryAfterHeaderMs) {
  if (retryAfterHeaderMs !== null && retryAfterHeaderMs !== undefined) {
    return retryAfterHeaderMs;
  }
  const exponential = 300 * 2 ** attempt;
  const jitter = Math.floor(Math.random() * 150);
  return exponential + jitter;
}

/**
 * Executa uma chamada HTTP com timeout e retry.
 *
 * Contrato:
 * - Retorna a Response final para qualquer status HTTP (inclusive erros),
 *   após esgotar os retries nos status retryable. Quem chama interpreta
 *   401/403/404 etc.
 * - Lança AppError apenas para falha de rede/timeout após os retries.
 */
export async function fetchWithRetry(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    fetchFn = (...args) => fetch(...args),
    timeoutMs = 15_000,
    maxRetries = 3,
    sleepFn = defaultSleep,
    eventPrefix = 'http',
  } = options;

  let lastNetworkError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response;
    try {
      response = await fetchFn(url, {
        method,
        headers,
        body,
        signal: controller.signal,
        redirect: 'error',
      });
    } catch (error) {
      clearTimeout(timer);
      lastNetworkError = error;
      const timedOut =
        error?.name === 'AbortError' || error?.name === 'TimeoutError';
      const code = timedOut
        ? ErrorCodes.REQUEST_TIMEOUT
        : ErrorCodes.NETWORK_ERROR;

      if (attempt < maxRetries) {
        const delayMs = backoffMs(attempt, null);
        logWarn(`${eventPrefix}_retry`, {
          attempt: attempt + 1,
          maxRetries,
          errorName: error?.name || 'Error',
        });
        await sleepFn(delayMs);
        continue;
      }
      throw new AppError(code, timedOut ? 'Tempo esgotado.' : 'Falha de conexão.', {
        status: 502,
        retryable: true,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!RETRYABLE_STATUSES.has(response.status) || attempt >= maxRetries) {
      return response;
    }

    const delayMs = backoffMs(attempt, parseRetryAfterMs(response));
    logWarn(`${eventPrefix}_retry`, {
      attempt: attempt + 1,
      maxRetries,
      status: response.status,
    });
    // Libera o corpo para não segurar conexão em retry.
    try {
      await response.body?.cancel?.();
    } catch {
      /* ignore */
    }
    await sleepFn(delayMs);
  }

  // Inalcançável na prática (o loop sempre retorna ou lança), mantido por
  // segurança para satisfazer analisadores estáticos.
  throw new AppError(ErrorCodes.NETWORK_ERROR, 'Falha de conexão.', {
    status: 502,
    retryable: true,
  });
}
