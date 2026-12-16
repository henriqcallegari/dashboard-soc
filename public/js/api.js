// Cliente da API do próprio domínio (Cloudflare Pages Functions).
// O navegador NUNCA fala diretamente com o SharePoint/Microsoft Graph:
// credenciais e tokens ficam no backend. Mesma origem => sem CORS.

export const INCIDENTS_URL = '/api/incidents';

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Busca os incidentes em GET /api/incidents.
 *
 * Opções:
 * - refresh: true adiciona ?refresh=1 (botão manual ignora o cache de
 *   60s do backend; a atualização automática de 10 min não passa isto).
 * - timeoutMs: timeout total via AbortController.
 * - fetchFn: injetável para testes.
 *
 * Retorna o envelope { success, count, lastUpdated, source, stale, data }.
 * Lança Error com .status/.code quando a API responde erro.
 */
export async function fetchIncidents({
  refresh = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchFn = (...args) => fetch(...args),
} = {}) {
  const url = refresh ? `${INCIDENTS_URL}?refresh=1` : INCIDENTS_URL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetchFn(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      const timeoutError = new Error(
        'Tempo esgotado ao consultar a API de incidentes.',
      );
      timeoutError.code = 'REQUEST_TIMEOUT';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok || payload?.success !== true) {
    const message =
      payload?.error?.message ||
      `API de incidentes indisponível (HTTP ${response.status}).`;
    const error = new Error(message);
    error.status = response.status;
    error.code = payload?.error?.code || 'API_ERROR';
    throw error;
  }

  if (!Array.isArray(payload.data)) {
    const error = new Error(
      'Resposta da API em formato inesperado (data não é um array).',
    );
    error.code = 'INVALID_RESPONSE';
    throw error;
  }

  return payload;
}
