import type { MetadataRoute } from 'next';

/**
 * Defesa em profundidade apenas: dizer aos motores de busca para não
 * indexarem as áreas autenticadas/API. Isto NÃO esconde nem protege as
 * rotas (são previsíveis por desenho) — a proteção é a autenticação e a
 * autorização verificadas no servidor em cada pedido.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      disallow: ['/dashboard/', '/api/', '/login', '/mfa'],
    },
  };
}
