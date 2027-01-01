import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'Les commerces · Fideleoo' };

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#00838F' };

/** Polices du kit Essaouira : Anton (titres), Inter (texte). */
export default function DiscoverLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      <link
        rel="stylesheet"
        precedence="default"
        href="https://fonts.googleapis.com/css2?family=Anton&family=Inter:wght@400;500;600;700&display=swap"
      />
      {children}
    </>
  );
}
