import { signOut, withAuth } from '@workos-inc/authkit-nextjs';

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
      <form action={logout}>
        <button type="submit">Se déconnecter</button>
      </form>
    </main>
  );
}
