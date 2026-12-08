import { NextResponse, type NextRequest } from 'next/server';
import {
  SESSION_COOKIE,
  revokeSession,
  sessionCookieOptions,
} from '@/lib/session';

export async function POST(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;

  if (token) {
    await revokeSession(token);
  }

  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE, '', sessionCookieOptions(0));

  return response;
}
