import { NextResponse, type NextRequest } from 'next/server';
import { listProducts } from '@/lib/catalog';
import { guard, isFailure } from '@/lib/guard';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const result = await guard();

  if (isFailure(result)) return result.response;

  const params = request.nextUrl.searchParams;

  const data = await listProducts(
    result.session.user.tenantId,
    result.session.user.id,
    {
      search: params.get('q') ?? '',
      onlyActive: params.get('active') !== '0',
      lowStock: params.get('low') === '1',
      limit: Number(params.get('limit') ?? 50),
      offset: Number(params.get('offset') ?? 0),
    },
  );

  return NextResponse.json(data);
}
