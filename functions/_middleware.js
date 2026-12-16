// Middleware global do Pages Functions: garante os cabeçalhos de
// segurança (CSP etc.) também nas respostas das Functions. Os assets
// estáticos recebem o mesmo conjunto via public/_headers.

import { applySecurityHeaders } from './_lib/security.js';

export async function onRequest(context) {
  const response = await context.next();
  const headers = new Headers(response.headers);
  const isApi = new URL(context.request.url).pathname.startsWith('/api/');
  applySecurityHeaders(headers, { api: isApi });
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
