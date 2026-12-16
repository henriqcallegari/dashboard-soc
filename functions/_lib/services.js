// Montagem (singleton por isolate) dos serviços do backend e o ponto de
// entrada usado pelas rotas /api/*. Os caches compartilhados vivem em
// cache.js, portanto recriar os serviços não perde token nem incidentes.

import { createTokenProvider } from './auth.js';
import { incidentsCache, siteCache, tokenCache } from './cache.js';
import { requireConfig } from './config.js';
import { createGraphClient } from './graph.js';
import { createSharePointService } from './sharepoint.js';

let singleton = null;

export function getServices(env = {}) {
  const config = requireConfig(env);
  if (!singleton) {
    const tokenProvider = createTokenProvider({ config, cache: tokenCache });
    const graphClient = createGraphClient({ config, tokenProvider });
    const sharePoint = createSharePointService({
      config,
      graphClient,
      siteCache,
      incidentsCache,
    });
    singleton = { config, tokenProvider, graphClient, sharePoint, incidents: sharePoint };
  }
  return singleton;
}

/** Somente para testes automatizados. */
export function resetServicesForTests() {
  singleton = null;
}
