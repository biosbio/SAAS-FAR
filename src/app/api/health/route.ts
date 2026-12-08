import { NextResponse } from 'next/server';
import { servicePool } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const startedAt = Date.now();

  try {
    const { rows } = await servicePool().query<{ version: string }>(
      'SELECT version() AS version',
    );

    return NextResponse.json({
      ok: true,
      db: true,
      latencyMs: Date.now() - startedAt,
      engine: rows[0]?.version.split(' ').slice(0, 2).join(' ') ?? null,
      time: new Date().toISOString(),
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        db: false,
        latencyMs: Date.now() - startedAt,
        error: 'base de dados indisponível',
      },
      { status: 503 },
    );
  }
}
