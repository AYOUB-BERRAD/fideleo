import { NextResponse } from 'next/server';
import { TERMINAL_COOKIE } from '../../_lib/terminal';

/** « Oublier cette caisse » : efface l'identifiant de l'appareil (le propriétaire peut aussi révoquer). */
export function POST() {
  // Adresse relative : `request.url` peut porter un autre hôte que celui de la page (FID-97).
  const response = new NextResponse(null, {
    status: 303,
    headers: { location: '/caisse/activer' },
  });
  response.cookies.set(TERMINAL_COOKIE, '', { path: '/', maxAge: 0 });
  return response;
}
