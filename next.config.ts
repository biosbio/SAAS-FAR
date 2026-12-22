import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV === 'development';

// CSP estática (sem nonce): bloqueia origens externas, objetos e framing.
// 'unsafe-inline' é necessário para os scripts/estilos inline do Next;
// 'unsafe-eval' só em desenvolvimento (React usa-o para debugging).
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ['upgrade-insecure-requests']),
].join('; ');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ['pg'],
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'Content-Security-Policy', value: contentSecurityPolicy },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains',
          },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(self), microphone=(), geolocation=()',
          },
        ],
      },
      // Defesa em profundidade (checklist: rotas admin previsíveis).
      // Esconder a rota NÃO é proteção — a autorização real é verificada
      // no servidor em cada pedido; isto só impede indexação/cache por
      // motores de busca e proxies das áreas autenticadas e da API.
      ...['/dashboard/:path*', '/login', '/mfa', '/api/:path*'].map(
        (source) => ({
          source,
          headers: [
            {
              key: 'X-Robots-Tag',
              value: 'noindex, nofollow, noarchive',
            },
            { key: 'Cache-Control', value: 'no-store' },
          ],
        }),
      ),
    ];
  },
};

export default nextConfig;
