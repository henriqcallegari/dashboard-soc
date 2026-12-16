// Leitura do soc_data.json no SharePoint via Microsoft Graph:
//
//   GET /sites/{hostname}:{sitePath}                              -> siteId
//   GET /sites/{siteId}/drives                                    -> drives
//   GET /drives/{driveId}/root:/{filePath}:/content               -> arquivo
//
// A biblioteca é localizada pelo NOME retornado pelo Graph
// (config.driveName, padrão "Documentos Compartilhados") — nunca se assume
// que o primeiro drive da lista é o correto. Com Sites.Selected, o Graph
// só enxerga os sites explicitamente concedidos ao aplicativo.

import { AppError, ErrorCodes } from './errors.js';
import { logInfo, logWarn } from './logger.js';

const MAX_DRIVE_PAGES = 10;

function encodePathSegments(path) {
  return String(path)
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function normalizeName(name) {
  return String(name ?? '')
    .trim()
    .toLocaleLowerCase('pt-BR');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Valida a estrutura do JSON de incidentes, preservando os objetos
 * originais. Aceita array direto ou { value: [...] } (forma tolerante);
 * qualquer outra forma é erro. Itens não-objeto são descartados e contados.
 */
export function validateIncidentsPayload(payload) {
  let list = null;
  if (Array.isArray(payload)) {
    list = payload;
  } else if (Array.isArray(payload?.value)) {
    list = payload.value;
  }
  if (!list) {
    throw new AppError(
      ErrorCodes.INVALID_JSON_SHAPE,
      'O arquivo de incidentes não contém um array válido.',
      { status: 502 },
    );
  }
  const data = list.filter(isPlainObject);
  return { data, droppedCount: list.length - data.length };
}

export function createSharePointService({
  config,
  graphClient,
  siteCache,
  incidentsCache,
  nowFn = () => Date.now(),
}) {
  async function fetchAllDrives(siteId) {
    const drives = [];
    let nextUrl = `/sites/${encodeURIComponent(siteId)}/drives`;
    for (let page = 0; page < MAX_DRIVE_PAGES && nextUrl; page += 1) {
      const payload = await graphClient.getJson(nextUrl);
      if (!Array.isArray(payload?.value)) {
        throw new AppError(
          ErrorCodes.GRAPH_UPSTREAM_ERROR,
          'Resposta inesperada ao listar bibliotecas do site.',
          { status: 502 },
        );
      }
      drives.push(...payload.value.filter(isPlainObject));
      nextUrl = payload['@odata.nextLink'] || null;
    }
    return drives;
  }

  async function resolveSiteAndDrive() {
    const cached = siteCache?.get();
    if (cached?.value?.siteId && cached?.value?.driveId && siteCache.isFresh(cached)) {
      return cached.value;
    }

    let siteId = config.siteId;
    if (!siteId) {
      const sitePath = encodePathSegments(config.sitePath);
      let site;
      try {
        site = await graphClient.getJson(
          `/sites/${encodeURIComponent(config.siteHostname)}:/${sitePath}`,
        );
      } catch (error) {
        if (error instanceof AppError && error.code === ErrorCodes.GRAPH_NOT_FOUND) {
          throw new AppError(
            ErrorCodes.SITE_NOT_FOUND,
            'Site NUMAD não localizado.',
            { status: 502, upstreamStatus: 404 },
          );
        }
        throw error;
      }
      if (typeof site?.id !== 'string' || !site.id) {
        throw new AppError(
          ErrorCodes.SITE_NOT_FOUND,
          'Site NUMAD não localizado.',
          { status: 502 },
        );
      }
      siteId = site.id;
    }

    const drives = await fetchAllDrives(siteId);
    const wanted = normalizeName(config.driveName);
    const drive = drives.find((d) => normalizeName(d.name) === wanted);
    if (!drive?.id) {
      logWarn('sharepoint_drive_nao_encontrado', { driveCount: drives.length });
      throw new AppError(
        ErrorCodes.DRIVE_NOT_FOUND,
        'Biblioteca não localizada no site NUMAD.',
        { status: 502 },
      );
    }

    const resolved = { siteId, driveId: String(drive.id) };
    siteCache?.set(resolved);
    logInfo('sharepoint_site_drive_resolvidos', { driveCount: drives.length });
    return resolved;
  }

  async function readIncidentsFromSharePoint() {
    const { driveId } = await resolveSiteAndDrive();
    const filePath = encodePathSegments(config.filePath);

    let response;
    try {
      response = await graphClient.getContent(
        `/drives/${encodeURIComponent(driveId)}/root:/${filePath}:/content`,
      );
    } catch (error) {
      if (error instanceof AppError && error.code === ErrorCodes.GRAPH_NOT_FOUND) {
        throw new AppError(
          ErrorCodes.FILE_NOT_FOUND,
          'Arquivo soc_data.json não localizado.',
          { status: 502, upstreamStatus: 404 },
        );
      }
      throw error;
    }

    const text = await response.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new AppError(
        ErrorCodes.INVALID_JSON,
        'O arquivo de incidentes contém JSON inválido.',
        { status: 502 },
      );
    }
    return validateIncidentsPayload(payload);
  }

  return {
    resolveSiteAndDrive,
    readIncidentsFromSharePoint,

    /**
     * Incidentes com cache (TTL da configuração) e fallback sinalizado:
     * - fresco:            { source: 'cache',          stale: false }
     * - lido do SharePoint:{ source: 'sharepoint',     stale: false }
     * - falha + cache velho:{ source: 'stale-cache',   stale: true  }
     * `fetchedAt` é sempre o instante em que os dados foram efetivamente
     * lidos do SharePoint — nunca "agora" em caso de cache.
     */
    async getIncidents({ forceRefresh = false } = {}) {
      const cached = incidentsCache?.get();
      const cachedEntry = cached?.value
        ? {
            value: cached.value,
            fresh:
              !forceRefresh &&
              nowFn() - cached.fetchedAtMs < config.cacheTtlMs,
          }
        : null;

      if (cachedEntry?.fresh) {
        return {
          data: cached.value.data,
          source: 'cache',
          stale: false,
          fetchedAt: new Date(cached.fetchedAtMs),
        };
      }

      try {
        const { data, droppedCount } = await readIncidentsFromSharePoint();
        const entry = incidentsCache?.set(
          { data, droppedCount },
          config.cacheTtlMs,
        );
        return {
          data,
          source: 'sharepoint',
          stale: false,
          fetchedAt: new Date(entry?.fetchedAtMs ?? nowFn()),
        };
      } catch (error) {
        if (cached?.value) {
          logWarn('incidents_fallback_stale_cache', {
            code: error instanceof AppError ? error.code : 'UNKNOWN',
            stale: true,
            count: cached.value.data?.length ?? 0,
          });
          return {
            data: cached.value.data,
            source: 'stale-cache',
            stale: true,
            fetchedAt: new Date(cached.fetchedAtMs),
            warningCode: error instanceof AppError ? error.code : 'UNKNOWN',
          };
        }
        throw error;
      }
    },

    /** Diagnóstico do /api/health (deep): apenas booleanos, sem valores. */
    async checkGraphAccess() {
      const { driveId } = await resolveSiteAndDrive();
      return { siteReachable: true, driveFound: Boolean(driveId) };
    },
  };
}
