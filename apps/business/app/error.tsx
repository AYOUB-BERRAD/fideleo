'use client';

import { StatusPage } from './components/status-page';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <StatusPage
      title="Cette page n’a pas pu s’afficher"
      text="Un problème est survenu de notre côté. Réessaie ; si cela continue, reviens dans quelques minutes."
      action={
        <button type="button" onClick={reset}>
          Réessayer
        </button>
      }
    />
  );
}
