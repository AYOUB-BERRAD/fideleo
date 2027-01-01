'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { activationTokenFromHash } from '../_lib/terminal';
import styles from '../caisse.module.css';

type Body = { activationToken: string } | { activationCode: string };

async function activate(body: Body): Promise<string | null> {
  const response = await fetch('/caisse/api/activation', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (response.ok) return null;
  const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
  return payload?.detail ?? 'Ce lien ou ce code ne marche pas.';
}

export function ActivationForm() {
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const started = useRef(false);

  async function run(body: Body) {
    setPending(true);
    setError('');
    const failure = await activate(body).catch(() => 'Fideleoo ne répond pas, réessaie.');
    if (failure === null) {
      window.location.replace('/caisse');
      return;
    }
    setError(failure);
    setPending(false);
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const linkSecret = activationTokenFromHash(window.location.hash);
    // Le jeton ne reste pas dans l'historique ni dans la barre d'adresse.
    if (window.location.hash) window.history.replaceState(null, '', '/caisse/activer');
    if (linkSecret) void run({ activationToken: linkSecret });
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (code.trim().length < 8) {
      setError('Le code a 8 caractères, par exemple AB7K-2QX9.');
      return;
    }
    void run({ activationCode: code });
  }

  return (
    <form className={styles.sheet} onSubmit={submit} noValidate>
      <label className={styles.label}>
        Code d&apos;activation
        <input
          className={styles.input}
          name="code"
          inputMode="text"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={12}
          placeholder="AB7K-2QX9"
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      <button type="submit" className={styles.primary} disabled={pending}>
        {pending ? 'Activation…' : 'Activer cette caisse'}
      </button>
      <p role="status" aria-live="polite" className={error ? styles.error : styles.message}>
        {error || 'Le lien et le code valent 24 h et ne servent qu’une fois.'}
      </p>
    </form>
  );
}
