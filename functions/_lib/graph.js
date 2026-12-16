// Cliente mínimo do Microsoft Graph: GET autenticado com tratamento de
// 401 (renova o token uma vez), 403, 404, 429 e 5xx, delegando timeout e
// retry/backoff para http.js (fetchWithRetry).

import { AppError, ErrorCodes } from './errors.js';
import { fetchWithRetry } from './http.js';
import { logWarn } from './logger.js';

const GRAPH_ORIGIN = 'https://graph.microsoft.com';

function upstreamError(response) {
  const status = response.status;
  if (status === 403) {
    return new AppError(
      ErrorCodes.GRAPH_FORBIDDEN,
      'Sem permissão para acessar o recurso no Microsoft Graph.',
      { status: 502, upstreamStatus: status },
    );
  }
  if (status === 404) {
    return new AppError(
      ErrorCodes.GRAPH_NOT_FOUND,
      'Recurso não localizado no Microsoft Graph.',
      { status: 502, upstreamStatus: status },
    );
  }
  if (status === 429) {
    return new AppError(
      ErrorCodes.GRAPH_RATE_LIMITED,
      'Microsoft Graph limitou temporariamente as requisições.',
      { status: 502, upstreamStatus: status, retryable: true },
    );
  }
  return new AppError(
    ErrorCodes.GRAPH_UPSTREAM_ERROR,
    'Erro inesperado do Microsoft Graph.',
    { status: 502, upstreamStatus: status, retryable: status >= 500 },
  );
}

export function createGraphClient({ config, tokenProvider, fetchFn, sleepFn }) {
  async function rawRequest(url, { accept = 'application/json' } = {}) {
    let token = await tokenProvider.getToken();
    let response = await fetchWithRetry(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: accept,
      },
      fetchFn,
      sleepFn,
      timeoutMs: config.requestTimeoutMs,
      maxRetries: config.maxRetries,
      eventPrefix: 'graph',
    });

    if (response.status === 401) {
      // Token expirado/revogado no meio do caminho: invalida, obtém um novo
      // e tenta exatamente mais uma vez.
      logWarn('graph_401_retry_com_token_novo', { status: 401 });
      tokenProvider.invalidate();
      token = await tokenProvider.getToken({ forceRefresh: true });
      response = await fetchWithRetry(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: accept,
        },
        fetchFn,
        sleepFn,
        timeoutMs: config.requestTimeoutMs,
        maxRetries: config.maxRetries,
        eventPrefix: 'graph',
      });
    }

    if (!response.ok) throw upstreamError(response);
    return response;
  }

  function toAbsoluteUrl(pathOrUrl) {
    if (/^https:\/\//i.test(pathOrUrl)) {
      // Defesa contra loops de paginação manipulados (SSRF): somente o
      // próprio host do Graph pode ser seguido.
      const url = new URL(pathOrUrl);
      if (url.origin !== GRAPH_ORIGIN) {
        throw new AppError(
          ErrorCodes.GRAPH_UPSTREAM_ERROR,
          'URL de paginação inesperada do Microsoft Graph.',
          { status: 502 },
        );
      }
      return url.href;
    }
    const base = config.graphBaseUrl.replace(/\/+$/, '');
    const path = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
    return `${base}${path}`;
  }

  return {
    /** GET JSON. Aceita caminho relativo ("/sites/...") ou URL absoluta do Graph. */
    async getJson(pathOrUrl) {
      const response = await rawRequest(toAbsoluteUrl(pathOrUrl));
      try {
        return await response.json();
      } catch {
        throw new AppError(
          ErrorCodes.GRAPH_UPSTREAM_ERROR,
          'Resposta JSON inválida do Microsoft Graph.',
          { status: 502 },
        );
      }
    },

    /**
     * GET de conteúdo binário/texto (arquivo do SharePoint).
     * Retorna a Response para o chamador consumir o corpo. Em erro de
     * status, lança AppError mapeado (403/404/429/5xx).
     */
    async getContent(path) {
      return rawRequest(toAbsoluteUrl(path), { accept: '*/*' });
    },
  };
}
