// Autenticação de aplicativo no Microsoft Entra ID (OAuth 2.0 Client
// Credentials) contra o Microsoft Graph.
//
// Permissão de aplicativo necessária: Sites.Selected (escopo efetivo
// https://graph.microsoft.com/.default), concedida somente ao site NUMAD
// por um administrador do Microsoft 365. Ver README.md, Etapa A.
//
// O token fica APENAS em memória do isolate (cache.js) e é renovado antes
// de vencer (margem de 60s). Nunca é exposto ao navegador.

import { AppError, ErrorCodes } from './errors.js';
import { fetchWithRetry } from './http.js';
import { logInfo, logWarn } from './logger.js';

const TOKEN_REFRESH_SKEW_MS = 60_000;

export function createTokenProvider({
  config,
  fetchFn,
  sleepFn,
  nowFn = () => Date.now(),
  cache,
}) {
  let inFlight = null; // Promise<string> — deduplica requisições simultâneas

  async function requestToken() {
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: config.clientId,
      client_secret: config.clientSecret,
      scope: 'https://graph.microsoft.com/.default',
    });

    const response = await fetchWithRetry(config.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      fetchFn,
      sleepFn,
      timeoutMs: config.requestTimeoutMs,
      maxRetries: config.maxRetries,
      eventPrefix: 'entra_token',
    });

    if (!response.ok) {
      // Não registramos corpo nem descrição do erro: apenas o status.
      logWarn('entra_token_failed', { status: response.status });
      throw new AppError(
        ErrorCodes.AUTH_FAILED,
        'Falha na autenticação com o Microsoft Entra ID.',
        { status: 502, upstreamStatus: response.status, retryable: response.status >= 500 || response.status === 429 },
      );
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new AppError(
        ErrorCodes.AUTH_INVALID_RESPONSE,
        'Resposta inválida do serviço de autenticação.',
        { status: 502 },
      );
    }

    const accessToken = payload?.access_token;
    const expiresInSeconds = Number(payload?.expires_in);
    if (typeof accessToken !== 'string' || !accessToken || !Number.isFinite(expiresInSeconds)) {
      throw new AppError(
        ErrorCodes.AUTH_INVALID_RESPONSE,
        'Resposta inválida do serviço de autenticação.',
        { status: 502 },
      );
    }

    const expiresAtMs = nowFn() + expiresInSeconds * 1000;
    cache?.set({ accessToken, expiresAtMs });
    logInfo('entra_token_obtido', { status: 200 });
    return accessToken;
  }

  return {
    async getToken({ forceRefresh = false } = {}) {
      if (!forceRefresh) {
        const cached = cache?.get();
        if (
          cached?.value?.accessToken &&
          cached.value.expiresAtMs - TOKEN_REFRESH_SKEW_MS > nowFn()
        ) {
          return cached.value.accessToken;
        }
      }
      if (!forceRefresh && inFlight) return inFlight;
      inFlight = requestToken().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    invalidate() {
      cache?.delete();
    },
  };
}
