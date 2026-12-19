import type { ReactNode } from 'react';

/** Polices du kit Essaouira pour l'affiche : Anton (titres), Inter (texte), Cairo (arabe). */
export default function PosterLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      <link
        rel="stylesheet"
        precedence="default"
        href="https://fonts.googleapis.com/css2?family=Anton&family=Cairo:wght@600;700&family=Inter:wght@500;600;700&display=swap"
      />
      {children}
    </>
  );
}
