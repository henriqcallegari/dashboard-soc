// Erro de aplicação com código estável para logs e para a API.
// Nunca carregue mensagens de terceiros que possam conter detalhes
// internos ou dados sensíveis.

export class AppError extends Error {
  /**
   * @param {string} code Código estável (ex.: "DATA_NOT_SYNCED").
   * @param {string} message Mensagem genérica e segura para o cliente.
   * @param {{status?: number, upstreamStatus?: number, retryable?: boolean}} [options]
   */
  constructor(code, message, options = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = options.status ?? 502;
    this.upstreamStatus = options.upstreamStatus ?? null;
    this.retryable = options.retryable ?? false;
  }
}

export const ErrorCodes = Object.freeze({
  CONFIGURATION_ERROR: 'CONFIGURATION_ERROR',
  DATA_NOT_SYNCED: 'DATA_NOT_SYNCED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_JSON: 'INVALID_JSON',
  INVALID_JSON_SHAPE: 'INVALID_JSON_SHAPE',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

/** Mensagens seguras (em português) devolvidas ao frontend por código. */
export const publicErrorMessage = Object.freeze({
  [ErrorCodes.CONFIGURATION_ERROR]:
    'Serviço temporariamente indisponível: configuração incompleta no servidor.',
  [ErrorCodes.DATA_NOT_SYNCED]:
    'Nenhum dado sincronizado ainda. Verifique se o agente de sincronização (soc-sync-agent.ps1) executou o envio para /api/sync.',
  [ErrorCodes.UNAUTHORIZED]: 'Não autorizado.',
  [ErrorCodes.INVALID_JSON]: 'O corpo da requisição não é um JSON válido.',
  [ErrorCodes.INVALID_JSON_SHAPE]:
    'O JSON recebido não contém um array de incidentes válido.',
  [ErrorCodes.PAYLOAD_TOO_LARGE]: 'O JSON recebido excede o tamanho máximo permitido.',
  [ErrorCodes.METHOD_NOT_ALLOWED]: 'Método não permitido.',
  [ErrorCodes.INTERNAL_ERROR]: 'Erro interno ao carregar os incidentes.',
});
