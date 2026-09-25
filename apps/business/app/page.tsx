import { signOut, withAuth } from '@workos-inc/authkit-nextjs';
import Link from 'next/link';

export default async function Page() {
  const { user } = await withAuth({ ensureSignedIn: true });
  async function logout() {
    'use server';
    await signOut();
  }

  return (
    <main>
      <h1>Fideleo Business</h1>
      <p>Session Staff AuthKit active pour {user.firstName ?? user.email}.</p>
      <p>
        <Link href="/operations">Ouvrir le poste d’opérations magasin</Link>
        <Link href="/rewards">Administrer le catalogue de récompenses</Link>
        <Link href="/settings">Paramètres et confidentialité</Link>
        <Link href="/integrations/pos">Intégrations POS</Link>
        <Link href="/onboarding">Configurer mon enseigne</Link>
      </p>
      <form action={logout}>
        <button type="submit">Se déconnecter</button>
      </form>
    </main>
  );
}
