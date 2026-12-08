import { NextResponse, type NextRequest } from 'next/server';

const SESSION_COOKIE = 'saasfar_session';

/**
 * Next.js 16: o antigo `middleware` chama-se agora `proxy`.
 * Verificação otimista apenas — a autorização real é feita em cada página
 * e rota com `getSession()`.
 */
export function proxy(request: NextRequest) {
  if (!request.cookies.get(SESSION_COOKIE)?.value) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/dashboard/:path*'],
};
