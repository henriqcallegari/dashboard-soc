// Logs estruturados (JSON, uma linha por evento) para o Cloudflare Workers
// Logs / `wrangler pages dev`.
//
// REGRA DE SEGURANÇA: apenas campos de uma lista permitida são registrados.
// Credenciais, tokens, cabeçalhos de autorização e dados de incidentes
// nunca devem ser passados a este logger.

const ALLOWED_FIELDS = new Set([
  'code',
  'status',
  'upstreamStatus',
  'durationMs',
  'attempt',
  'maxRetries',
  'retryable',
  'count',
  'droppedCount',
  'driveCount',
  'source',
  'stale',
  'missingConfig',
  'errorName',
  'path',
  'contentType',
]);

function sanitize(fields = {}) {
  const safe = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!ALLOWED_FIELDS.has(key)) continue;
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      Array.isArray(value)
    ) {
      safe[key] = value;
    }
  }
  return safe;
}

export function logEvent(level, event, fields = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...sanitize(fields),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logInfo = (event, fields) => logEvent('info', event, fields);
export const logWarn = (event, fields) => logEvent('warn', event, fields);
export const logError = (event, fields) => logEvent('error', event, fields);
