import { signOut, withAuth } from '@workos-inc/authkit-nextjs';
import { AuthKitProvider } from '@workos-inc/authkit-nextjs/components';
import type { ReactNode } from 'react';
import { BusinessAppShellClient, type ShellUser } from './business-app-shell-client';

export async function BusinessAppShell({
  children,
  user: suppliedUser,
}: {
  children: ReactNode;
  user?: ShellUser;
}) {
  const user = suppliedUser ?? (await withAuth({ ensureSignedIn: true })).user;
  async function logout() {
    'use server';
    await signOut();
  }

  return (
    <AuthKitProvider>
      <BusinessAppShellClient
        user={{
          firstName: user.firstName ?? null,
          lastName: user.lastName ?? null,
          email: user.email,
        }}
        logout={logout}
      >
        {children}
      </BusinessAppShellClient>
    </AuthKitProvider>
  );
}
