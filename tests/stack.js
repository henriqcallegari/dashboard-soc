// Monta a stack do backend com relógio e caches controláveis (testes).
import { createTokenProvider } from '../functions/_lib/auth.js';
import { createTtlCache } from '../functions/_lib/cache.js';
import { getConfig } from '../functions/_lib/config.js';
import { createGraphClient } from '../functions/_lib/graph.js';
import { createSharePointService } from '../functions/_lib/sharepoint.js';
import { createFakeSleep } from './helpers.js';

export const FAKE_ENV = {
  TENANT_ID: 'tenant-teste',
  CLIENT_ID: 'client-teste',
  CLIENT_SECRET: 'secret-teste-nao-e-real',
};

/**
 * @param {Function} fetchFn fetch fake (createFakeMicrosoft)
 * @param {object} [options] envExtras, cacheTtlSeconds, startNowMs
 */
export function makeStack(fetchFn, options = {}) {
  const clock = { now: options.startNowMs ?? 1_700_000_000_000 };
  const nowFn = () => clock.now;
  const { sleepFn, delays } = createFakeSleep();

  const config = getConfig({
    ...FAKE_ENV,
    CACHE_TTL_SECONDS: String(options.cacheTtlSeconds ?? 60),
    GRAPH_MAX_RETRIES: String(options.maxRetries ?? 0),
    ...(options.envExtras || {}),
  });

  const tokenCache = createTtlCache({ now: nowFn });
  const siteCache = createTtlCache({ now: nowFn });
  const incidentsCache = createTtlCache({ now: nowFn });

  const tokenProvider = createTokenProvider({
    config,
    fetchFn,
    sleepFn,
    nowFn,
    cache: tokenCache,
  });
  const graphClient = createGraphClient({ config, tokenProvider, fetchFn, sleepFn });
  const sharePoint = createSharePointService({
    config,
    graphClient,
    siteCache,
    incidentsCache,
    nowFn,
  });

  return {
    config,
    tokenProvider,
    graphClient,
    sharePoint,
    tokenCache,
    siteCache,
    incidentsCache,
    delays,
    advanceClock(ms) {
      clock.now += ms;
    },
    now() {
      return clock.now;
    },
  };
}
