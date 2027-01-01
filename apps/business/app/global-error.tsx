'use client';

import ErrorPage from './error';

/** Remplace toute la page quand la mise en page racine elle-même échoue. */
export default function GlobalError(properties: { error: Error; reset: () => void }) {
  return (
    <html lang="fr">
      <body style={{ margin: 0 }}>
        <title>Problème momentané · Fideleoo</title>
        <ErrorPage {...properties} />
      </body>
    </html>
  );
}
