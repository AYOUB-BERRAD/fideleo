import { signOut, withAuth } from '@workos-inc/authkit-nextjs';
import { AuthKitProvider } from '@workos-inc/authkit-nextjs/components';
import type { ReactNode } from 'react';
import {
  BusinessAppShellClient,
  type ShellUser,
  type ShellVariant,
} from './business-app-shell-client';

export async function BusinessAppShell({
  children,
  user: suppliedUser,
  variant = 'business',
}: {
  children: ReactNode;
  user?: ShellUser;
  variant?: ShellVariant;
}) {
  const user = suppliedUser ?? (await withAuth({ ensureSignedIn: true })).user;
  async function logout() {
    'use server';
    await signOut();
  }

  return (
    <AuthKitProvider>
      {/* Polices du kit Essaouira (FID-82) : Anton (titres), Inter (texte), Caveat (étiquettes). */}
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      <link
        rel="stylesheet"
        precedence="default"
        href="https://fonts.googleapis.com/css2?family=Anton&family=Caveat:wght@700&family=Inter:wght@400;500;600;700&display=swap"
      />
      <BusinessAppShellClient
        user={{
          firstName: user.firstName ?? null,
          lastName: user.lastName ?? null,
          email: user.email,
        }}
        logout={logout}
        variant={variant}
      >
        {children}
      </BusinessAppShellClient>
    </AuthKitProvider>
  );
}
