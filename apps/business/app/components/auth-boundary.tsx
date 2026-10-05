'use client';
import { AuthKitProvider } from '@workos-inc/authkit-nextjs/components';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
export function AuthBoundary({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return pathname === '/discover' || pathname.startsWith('/discover/') ? (
    children
  ) : (
    <AuthKitProvider>{children}</AuthKitProvider>
  );
}
