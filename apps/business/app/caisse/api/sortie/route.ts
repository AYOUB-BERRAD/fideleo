import { NextResponse } from 'next/server';
import { TERMINAL_COOKIE } from '../../_lib/terminal';

/** « Oublier cette caisse » : efface l'identifiant de l'appareil (le propriétaire peut aussi révoquer). */
export function POST(request: Request) {
  const response = NextResponse.redirect(new URL('/caisse/activer', request.url), 303);
  response.cookies.set(TERMINAL_COOKIE, '', { path: '/', maxAge: 0 });
  return response;
}
