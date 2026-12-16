// Cache em memória do isolate do Worker.
//
// Limitação conhecida (documentada no README): cada isolate/colocação da
// Cloudflare tem sua própria memória. Isso é suficiente para o TTL curto
// configurado (60s por padrão) e para o cache do token OAuth; não é um
// cache distribuído.

export function createTtlCache({ ttlMs = 60_000, now = () => Date.now() } = {}) {
  let entry = null; // { value, fetchedAtMs, expiresAtMs }

  return {
    /** Entrada atual (fresca ou expirada), ou null se nunca houve set(). */
    get() {
      return entry ? { ...entry } : null;
    },
    /** Define o valor. `ttlOverrideMs` permite TTL vindo da configuração. */
    set(value, ttlOverrideMs) {
      const nowMs = now();
      const ttl = typeof ttlOverrideMs === 'number' ? ttlOverrideMs : ttlMs;
      entry = { value, fetchedAtMs: nowMs, expiresAtMs: nowMs + ttl };
      return { ...entry };
    },
    isFresh(candidate) {
      return Boolean(candidate && candidate.expiresAtMs > now());
    },
    delete() {
      entry = null;
    },
    clear() {
      entry = null;
    },
    get ttlMs() {
      return ttlMs;
    },
  };
}

// Instâncias compartilhadas pelo isolate (token, resolução site/drive e
// incidentes). Os TTLs efetivos de uso são definidos na escrita/leitura
// pelos serviços, a partir da configuração do ambiente.
export const tokenCache = createTtlCache({ ttlMs: 55 * 60_000 });
export const siteCache = createTtlCache({ ttlMs: 5 * 60_000 });
export const incidentsCache = createTtlCache({ ttlMs: 60_000 });

/** Somente para testes automatizados: limpa todos os caches do isolate. */
export function resetAllCachesForTests() {
  tokenCache.clear();
  siteCache.clear();
  incidentsCache.clear();
}
