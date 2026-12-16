// Erro de aplicação com código estável para logs e para a API.
// Nunca carregue mensagens do upstream (Microsoft Graph/SharePoint)
// que possam conter detalhes internos ou dados sensíveis.

export class AppError extends Error {
  /**
   * @param {string} code Código estável (ex.: "GRAPH_FORBIDDEN").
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
  AUTH_FAILED: 'AUTH_FAILED',
  AUTH_INVALID_RESPONSE: 'AUTH_INVALID_RESPONSE',
  GRAPH_FORBIDDEN: 'GRAPH_FORBIDDEN',
  GRAPH_NOT_FOUND: 'GRAPH_NOT_FOUND',
  GRAPH_RATE_LIMITED: 'GRAPH_RATE_LIMITED',
  GRAPH_UPSTREAM_ERROR: 'GRAPH_UPSTREAM_ERROR',
  NETWORK_ERROR: 'NETWORK_ERROR',
  REQUEST_TIMEOUT: 'REQUEST_TIMEOUT',
  SITE_NOT_FOUND: 'SITE_NOT_FOUND',
  DRIVE_NOT_FOUND: 'DRIVE_NOT_FOUND',
  FILE_NOT_FOUND: 'FILE_NOT_FOUND',
  INVALID_JSON: 'INVALID_JSON',
  INVALID_JSON_SHAPE: 'INVALID_JSON_SHAPE',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

/** Mensagens seguras (em português) devolvidas ao frontend por código. */
export const publicErrorMessage = Object.freeze({
  [ErrorCodes.CONFIGURATION_ERROR]:
    'Serviço temporariamente indisponível: configuração incompleta no servidor.',
  [ErrorCodes.AUTH_FAILED]:
    'Falha de autenticação com o Microsoft Graph. Verifique o registro do aplicativo no Entra ID.',
  [ErrorCodes.AUTH_INVALID_RESPONSE]:
    'Resposta inesperada do serviço de autenticação.',
  [ErrorCodes.GRAPH_FORBIDDEN]:
    'Sem permissão para acessar o site NUMAD no SharePoint. Verifique a permissão Sites.Selected.',
  [ErrorCodes.GRAPH_NOT_FOUND]:
    'Arquivo de incidentes não localizado no SharePoint.',
  [ErrorCodes.GRAPH_RATE_LIMITED]:
    'O Microsoft Graph limitou temporariamente as requisições. Tente novamente em instantes.',
  [ErrorCodes.GRAPH_UPSTREAM_ERROR]:
    'O Microsoft Graph retornou um erro inesperado. Tente novamente em instantes.',
  [ErrorCodes.NETWORK_ERROR]:
    'Falha de conexão com o Microsoft Graph.',
  [ErrorCodes.REQUEST_TIMEOUT]:
    'Tempo esgotado ao consultar o Microsoft Graph.',
  [ErrorCodes.SITE_NOT_FOUND]:
    'Site NUMAD não localizado no SharePoint.',
  [ErrorCodes.DRIVE_NOT_FOUND]:
    'Biblioteca “Documentos Compartilhados” não localizada no site NUMAD.',
  [ErrorCodes.FILE_NOT_FOUND]:
    'Arquivo soc_data.json não localizado na pasta DashboardSOC.',
  [ErrorCodes.INVALID_JSON]:
    'O arquivo de incidentes contém JSON inválido.',
  [ErrorCodes.INVALID_JSON_SHAPE]:
    'O arquivo de incidentes não contém um array de incidentes válido.',
  [ErrorCodes.METHOD_NOT_ALLOWED]: 'Método não permitido. Use GET.',
  [ErrorCodes.INTERNAL_ERROR]: 'Erro interno ao carregar os incidentes.',
});
