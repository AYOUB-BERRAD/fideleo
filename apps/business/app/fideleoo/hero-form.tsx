'use client';

import { useState, type FormEvent } from 'react';
import { rememberBusinessName } from '../inscription/_lib/remembered-business';

/**
 * « Le nom de ton commerce » → inscription. Le nom reste dans l'onglet pour préremplir l'écran 2 ;
 * il n'est ni envoyé ni placé dans l'adresse.
 */
export function HeroForm({
  go = (path: string) => window.location.assign(path),
}: {
  go?: (path: string) => void;
}) {
  const [name, setName] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    rememberBusinessName(name);
    go('/inscription');
  }
  return (
    <form className="site-hero__form" onSubmit={submit}>
      <input
        aria-label="Le nom de ton commerce"
        placeholder="Le nom de ton commerce"
        autoComplete="organization"
        maxLength={120}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <button className="site-button" type="submit">
        Créer ma carte <span aria-hidden="true">→</span>
      </button>
    </form>
  );
}
