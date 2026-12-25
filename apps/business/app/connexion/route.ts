import { withAuth } from '@workos-inc/authkit-nextjs';
import { redirect } from 'next/navigation';
import { isPlatformOperator } from '../_lib/platform-operator';

export const dynamic = 'force-dynamic';

/**
 * Entrée unique du bouton « Connexion » (FID-101). Sans session, le proxy passe par AuthKit puis
 * revient ici. Un opérateur va à la console, tout autre compte à l'espace commerçant, qui propose
 * l'inscription quand il n'a aucun commerce. Les deux destinations sont fixes : aucune adresse de
 * retour n'est lue dans la requête.
 */
export async function GET() {
  const { accessToken } = await withAuth({ ensureSignedIn: true });
  redirect((await isPlatformOperator(accessToken)) ? '/admin' : '/');
}
