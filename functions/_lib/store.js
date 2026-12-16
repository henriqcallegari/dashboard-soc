// Armazenamento dos incidentes no Cloudflare KV.
//
// O fluxo do Power Automate faz POST /api/sync com o array de incidentes;
// este módulo valida o payload, grava um único registro (chave fixa) com o
// instante do sync e lê esse registro para o GET /api/incidents.
//
// Nota: o KV tem consistência eventual global (propagação típica de até
// ~60s entre regiões). Para um painel atualizado a cada 10 min isso é
// irrelevante; está documentado no README.

import { AppError, ErrorCodes } from './errors.js';
import { logWarn } from './logger.js';

export const INCIDENTS_KEY = 'incidents:current';
export const MAX_SYNC_BODY_CHARS = 1_000_000;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Valida a estrutura do JSON de incidentes, preservando os objetos
 * originais. Aceita array direto, { value: [...] } ou { data: [...] }
 * (o que o Power Automate enviar); qualquer outra forma é erro. Itens
 * não-objeto são descartados e contados.
 */
export function validateIncidentsPayload(payload) {
  let list = null;
  if (Array.isArray(payload)) {
    list = payload;
  } else if (Array.isArray(payload?.value)) {
    list = payload.value;
  } else if (Array.isArray(payload?.data)) {
    list = payload.data;
  }
  if (!list) {
    throw new AppError(
      ErrorCodes.INVALID_JSON_SHAPE,
      'O JSON recebido não contém um array de incidentes válido.',
      { status: 400 },
    );
  }
  const data = list.filter(isPlainObject);
  return { data, droppedCount: list.length - data.length };
}

export function createIncidentsStore({ kv, nowFn = () => new Date() } = {}) {
  return {
    /** Registro atual { updatedAt (ISO), updatedAtDate, count, data } ou null. */
    async getRecord() {
      if (!kv) return null;
      const text = await kv.get(INCIDENTS_KEY, { type: 'text' });
      if (!text) return null;
      try {
        const record = JSON.parse(text);
        const { data } = validateIncidentsPayload(record?.data);
        const updatedAtDate = new Date(record.updatedAt);
        if (Number.isNaN(updatedAtDate.getTime())) {
          throw new Error('updatedAt inválido');
        }
        // fetchedAt = quando o registro foi gravado no KV (sync push ou
        // pull do Dropbox); registros antigos não têm o campo.
        const fetchedAtDate = record.fetchedAt
          ? new Date(record.fetchedAt)
          : updatedAtDate;
        return {
          updatedAt: updatedAtDate.toISOString(),
          updatedAtDate,
          fetchedAt: Number.isNaN(fetchedAtDate.getTime())
            ? updatedAtDate.toISOString()
            : fetchedAtDate.toISOString(),
          fetchedAtDate: Number.isNaN(fetchedAtDate.getTime())
            ? updatedAtDate
            : fetchedAtDate,
          count: data.length,
          data,
        };
      } catch (error) {
        // O registro só é escrito por /api/sync; se estiver corrompido,
        // tratamos como "nada sincronizado" e avisamos no log.
        logWarn('store_registro_corrompido', {
          code: error instanceof AppError ? error.code : 'PARSE_ERROR',
        });
        return null;
      }
    },

    /**
     * Grava o array validado. `updatedAtDate` permite usar o instante real
     * do arquivo de origem (ex.: Last-Modified do Dropbox) em vez do
     * instante da leitura; fetchedAt é sempre o instante da gravação.
     */
    async putIncidents(data, { updatedAtDate } = {}) {
      const fetchedDate = nowFn();
      const updatedDate = updatedAtDate ? new Date(updatedAtDate) : fetchedDate;
      const record = {
        updatedAt: updatedDate.toISOString(),
        fetchedAt: fetchedDate.toISOString(),
        count: data.length,
        data,
      };
      await kv.put(INCIDENTS_KEY, JSON.stringify(record));
      return { ...record, updatedAtDate: updatedDate, fetchedAtDate: fetchedDate };
    },
  };
}
