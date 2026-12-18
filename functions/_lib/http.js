// Respostas JSON padronizadas do backend, com cabeçalhos de segurança.

import { AppError, ErrorCodes } from './errors.js';
import { applySecurityHeaders } from './security.js';

/** Response JSON com cabeçalhos de segurança. `api=true` força no-store. */
export function jsonResponse(body, { status = 200, headers = {}, api = true } = {}) {
  const finalHeaders = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    ...headers,
  });
  applySecurityHeaders(finalHeaders, { api });
  return new Response(JSON.stringify(body), {
    status,
    headers: finalHeaders,
  });
}

/** Envelope de erro padronizado: { success:false, error:{code,message} }. */
export function errorResponse(appError) {
  const err =
    appError instanceof AppError
      ? appError
      : new AppError(ErrorCodes.INTERNAL_ERROR, 'Erro interno.', { status: 500 });
  return jsonResponse(
    {
      success: false,
      error: { code: err.code, message: err.message },
    },
    { status: err.status },
  );
}

/**
 * Lê um corpo (Response/Request) como texto impondo um limite durante a
 * leitura em streaming — nunca carrega um corpo arbitrário inteiro na
 * memória antes de rejeitar. Lança AppError PAYLOAD_TOO_LARGE (413).
 */
export async function readTextWithLimit(bodySource, maxChars) {
  const tooLarge = () =>
    new AppError(ErrorCodes.PAYLOAD_TOO_LARGE, 'Corpo excede o tamanho máximo permitido.', {
      status: 413,
    });

  if (!bodySource || typeof bodySource.getReader !== 'function') {
    const text = await bodySource.text();
    if (text.length > maxChars) throw tooLarge();
    return text;
  }

  const reader = bodySource.getReader();
  const decoder = new TextDecoder();
  let output = '';
  let totalBytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxChars) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      throw tooLarge();
    }
    output += decoder.decode(value, { stream: true });
  }
  output += decoder.decode();
  if (output.length > maxChars) throw tooLarge();
  return output;
}

/** Comparação de segredos em tempo aproximadamente constante. */
export function secretMatches(provided, expected) {
  const a = String(provided ?? '');
  const b = String(expected ?? '');
  if (!a || !b) return false;
  let mismatch = a.length === b.length ? 0 : 1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    mismatch |= ca ^ cb;
  }
  return mismatch === 0;
}
