import { NextResponse } from 'next/server';
import { getTenantLogo } from '@/lib/branding';
import { guard, isFailure } from '@/lib/guard';

export const dynamic = 'force-dynamic';

/** Logo da própria farmácia (sessão do tenant; nunca de outra). */
export async function GET() {
  const result = await guard();
  if (isFailure(result)) return result.response;
  const logo = await getTenantLogo(
    result.session.user.tenantId,
    result.session.user.id,
  );
  if (!logo) return new NextResponse(null, { status: 404 });
  return new NextResponse(new Uint8Array(logo.content), {
    headers: {
      'Content-Type': logo.mime,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=300',
    },
  });
}
