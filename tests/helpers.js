// Helpers de teste: Response falsas e um KV fake em memória com a mesma
// assinatura usada pelo store (get(key, {type:'text'}) / put(key, value)).
// Nenhum teste usa rede ou credenciais reais.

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

/** KV fake: guarda texto por chave, como o Cloudflare KV em modo text. */
export function createFakeKv() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async put(key, value) {
      map.set(key, String(value));
    },
  };
}

export const FAKE_SECRET = 'segredo-de-teste-sync';

export function fakeEnv(kv, extra = {}) {
  return { SYNC_SECRET: FAKE_SECRET, INCIDENTS_KV: kv, ...extra };
}
