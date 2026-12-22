import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Liveness público e mínimo (84): NÃO consulta a base de dados, para um
 * flood não consumir o pool de serviço partilhado com login/sessões.
 * Não revela versão nem detalhes. A saúde da BD vê-se nos logs/alertas
 * do fornecedor, não neste endpoint.
 */
export async function GET() {
  return NextResponse.json(
    { ok: true },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
