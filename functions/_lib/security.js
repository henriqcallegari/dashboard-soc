// Cabeçalhos de segurança compartilhados entre _middleware.js, as rotas
// /api/* e public/_headers (aplicado aos assets estáticos).
//
// CSP: frontend e API têm a MESMA origem (Cloudflare Pages), por isso
// connect-src 'self' é suficiente — nada de `connect-src *` nem chamadas
// diretas do navegador ao SharePoint/Graph.
//
// 'unsafe-inline' aparece apenas em style-src: o Chart.js manipula estilos
// inline em canvas após o carregamento. Scripts permanecem estritos
// ('self', sem 'unsafe-inline' e sem 'unsafe-eval') e todo o JavaScript do
// dashboard vive em arquivos externos — não há script inline no HTML.

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  'upgrade-insecure-requests',
].join('; ');

/** Aplica (sobrescrevendo) os cabeçalhos de segurança em `headers`. */
export function applySecurityHeaders(headers, { api = false } = {}) {
  headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  headers.set('X-Permitted-Cross-Domain-Policies', 'none');
  headers.set('Referrer-Policy', 'same-origin');
  headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=()',
  );
  headers.set(
    'Strict-Transport-Security',
    'max-age=31536000; includeSubDomains',
  );
  if (api) {
    // Respostas da API contêm dados operacionais atrás do Cloudflare
    // Access: nada de cache compartilhado por proxies/CDN.
    headers.set('Cache-Control', 'no-store');
  }
  return headers;
}
