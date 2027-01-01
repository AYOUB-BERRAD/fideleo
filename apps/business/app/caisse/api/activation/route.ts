import { NextResponse } from 'next/server';
import {
  activateTerminal,
  parseActivationInput,
  TERMINAL_COOKIE,
  terminalCookieOptions,
} from '../../_lib/terminal';

const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

function refused(status: number) {
  return NextResponse.json(
    { code: 'STORE_TERMINAL_ACTIVATION_INVALID', detail: 'Ce lien ou ce code ne marche pas.' },
    { status, headers: { 'cache-control': 'no-store' } },
  );
}

/** Active cette caisse et garde son identifiant dans un cookie httpOnly (FID-80). */
export async function POST(request: Request) {
  const input = parseActivationInput(await request.json().catch(() => null));
  if (!input) return refused(422);
  let activated;
  try {
    activated = await activateTerminal(apiBase, input);
  } catch {
    return NextResponse.json(
      { code: 'UNAVAILABLE', detail: 'Fideleoo ne répond pas, réessaie dans un instant.' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }
  if (!activated) return refused(409);
  const response = NextResponse.json(
    { label: activated.label, tenantName: activated.tenantName, storeName: activated.storeName },
    { headers: { 'cache-control': 'no-store' } },
  );
  response.cookies.set(
    TERMINAL_COOKIE,
    activated.credential,
    // Derrière le proxy TLS, l'application reçoit la requête en http (FID-99).
    terminalCookieOptions(
      new URL(request.url).protocol === 'https:' ||
        request.headers.get('x-forwarded-proto') === 'https',
    ),
  );
  return response;
}
