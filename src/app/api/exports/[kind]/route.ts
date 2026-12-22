import { NextResponse, type NextRequest } from 'next/server';
import { buildExport, ExportError, type ExportKind } from '@/lib/exports';
import { guard, isFailure } from '@/lib/guard';

export const dynamic = 'force-dynamic';

const KINDS: ExportKind[] = ['vendas', 'stock', 'caixa'];

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ kind: string }> },
) {
  const result = await guard('reports.view');

  if (isFailure(result)) return result.response;

  const { kind } = await context.params;

  if (!KINDS.includes(kind as ExportKind)) {
    return NextResponse.json({ error: 'Exportação desconhecida.' }, { status: 404 });
  }

  const params = request.nextUrl.searchParams;

  try {
    const { filename, csv, rows } = await buildExport(
      kind as ExportKind,
      result.session.user.tenantId,
      result.session.user.id,
      {
        from: params.get('from') ?? undefined,
        to: params.get('to') ?? undefined,
      },
    );

    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Export-Rows': String(rows),
      },
    });
  } catch (error) {
    if (error instanceof ExportError) {
      return NextResponse.json(
        { error: error.message },
        {
          status: error.status,
          headers: error.retryAfterSeconds
            ? { 'Retry-After': String(error.retryAfterSeconds) }
            : undefined,
        },
      );
    }
    console.error('[exports] falha', kind, error);
    return NextResponse.json(
      { error: 'Não foi possível gerar o ficheiro.' },
      { status: 500 },
    );
  }
}
