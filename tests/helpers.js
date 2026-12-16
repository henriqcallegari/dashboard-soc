// Helpers de teste: Response falsas e um roteador fake de
// Entra ID + Microsoft Graph. Nenhum teste usa rede ou credenciais reais.

export function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function textResponse(text, status = 200, headers = {}) {
  return new Response(text, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers },
  });
}

/**
 * Roteador fake. Cada handler recebe (call) e retorna uma Response
 * (ou lança para simular falha de rede). `call` = {url, options, count}.
 * Contadores por rota ficam em `counts`.
 */
export function createFakeMicrosoft({
  incidents = [],
  tokenExpiresIn = 3600,
  tokenHandler,
  siteHandler,
  drivesHandler,
  fileHandler,
} = {}) {
  const calls = [];
  const counts = { token: 0, site: 0, drives: 0, file: 0 };

  const defaultToken = () =>
    jsonResponse({ access_token: 'fake-access-token', expires_in: tokenExpiresIn });
  const defaultSite = () => jsonResponse({ id: 'site-numad-123' });
  const defaultDrives = () =>
    jsonResponse({
      value: [
        { id: 'drive-outro', name: 'Biblioteca de outra equipe' },
        { id: 'drive-documentos', name: 'Documentos Compartilhados' },
      ],
    });
  const defaultFile = () => textResponse(JSON.stringify(incidents));

  async function fetchFn(url, options = {}) {
    const call = { url: String(url), options };
    calls.push(call);

    if (call.url.includes('login.microsoftonline.com')) {
      counts.token += 1;
      return (tokenHandler || defaultToken)({ ...call, count: counts.token });
    }
    if (call.url.endsWith(':/content')) {
      counts.file += 1;
      return (fileHandler || defaultFile)({ ...call, count: counts.file });
    }
    if (/\/drives$/.test(call.url) || call.url.includes('/drives?')) {
      counts.drives += 1;
      return (drivesHandler || defaultDrives)({ ...call, count: counts.drives });
    }
    if (call.url.includes('/sites/')) {
      counts.site += 1;
      return (siteHandler || defaultSite)({ ...call, count: counts.site });
    }
    throw new Error(`URL inesperada no teste: ${call.url}`);
  }

  return { fetchFn, calls, counts };
}

/** sleepFn instantâneo que registra os atrasos pedidos. */
export function createFakeSleep() {
  const delays = [];
  const sleepFn = async (ms) => {
    delays.push(ms);
  };
  return { sleepFn, delays };
}
