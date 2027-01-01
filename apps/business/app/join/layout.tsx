import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Ta carte fidélité · Fideleoo',
  robots: { index: false, follow: false },
  // « no-referrer » ferait envoyer `Origin: null` par le formulaire, refusé par /sign-in (FID-98).
  referrer: 'same-origin',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#00838F' };

/** Polices du kit Essaouira : Anton (titres), Inter (texte), Caveat (étiquettes),
 * Cairo pour l'arabe (FID-90). */
export default function JoinLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      <link
        rel="stylesheet"
        precedence="default"
        href="https://fonts.googleapis.com/css2?family=Anton&family=Cairo:wght@400;600;700&family=Caveat:wght@700&family=Inter:wght@400;500;600;700&display=swap"
      />
      {children}
    </>
  );
}
