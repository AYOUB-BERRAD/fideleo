import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Crée ton espace commerçant · Fideleoo',
  description: 'Ta carte de fidélité en ligne en 5 minutes et 4 étapes.',
  referrer: 'no-referrer',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#00838F' };

/** Polices du kit Essaouira : Anton (titres), Inter (texte), Caveat (étiquettes). */
export default function SignupLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      <link
        rel="stylesheet"
        precedence="default"
        href="https://fonts.googleapis.com/css2?family=Anton&family=Caveat:wght@700&family=Inter:wght@400;500;600;700&display=swap"
      />
      {children}
    </>
  );
}
