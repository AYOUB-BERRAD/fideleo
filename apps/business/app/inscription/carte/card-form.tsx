'use client';

import { useState, type FormEvent } from 'react';
import { pointLimits, POINTS_PER_VISIT, stampLimits, type CardMode } from '../_lib/signup';
import styles from '../inscription.module.css';

function monogram(name: string): string {
  return (
    name
      .split(/\s+/u)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0]?.toUpperCase() ?? '')
      .join('') || 'F'
  );
}

/** Formulaire de l'écran 3 : tampons ou points, nombre pour une récompense, aperçu de la carte. */
export function CardFormView({
  tenantId,
  businessName,
}: {
  tenantId: string;
  businessName: string;
}) {
  const [mode, setMode] = useState<CardMode>('STAMPS');
  const [stamps, setStamps] = useState<number>(stampLimits.initial);
  const [points, setPoints] = useState<number>(pointLimits.initial);
  const [rewardName, setRewardName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const count = mode === 'STAMPS' ? stamps : points;
  const limits = mode === 'STAMPS' ? stampLimits : pointLimits;
  const step = mode === 'STAMPS' ? 1 : pointLimits.step;

  function change(delta: number) {
    const next = Math.min(limits.max, Math.max(limits.min, count + delta * step));
    if (mode === 'STAMPS') setStamps(next);
    else setPoints(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/inscription/api/carte', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId, mode, count, rewardName }),
      });
      const body = (await response.json().catch(() => ({}))) as { detail?: string };
      if (!response.ok) {
        setMessage(body.detail ?? 'Impossible de mettre ta carte en ligne. Réessaie.');
        return;
      }
      window.location.assign(`/inscription/prete?tenantId=${encodeURIComponent(tenantId)}`);
    } catch {
      setMessage('Connexion perdue. Vérifie ton réseau et réessaie.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.body} style={{ padding: 0 }} onSubmit={submit}>
      <div className={styles.segment} role="group" aria-label="Type de carte">
        <button type="button" aria-pressed={mode === 'STAMPS'} onClick={() => setMode('STAMPS')}>
          Tampons
        </button>
        <button type="button" aria-pressed={mode === 'POINTS'} onClick={() => setMode('POINTS')}>
          Points
        </button>
      </div>
      <div className={styles.counter}>
        <span id="count-label">
          {mode === 'STAMPS' ? 'Tampons pour 1 récompense' : 'Points pour 1 récompense'}
        </span>
        <div className={styles.counterControls}>
          <button
            type="button"
            className={styles.round}
            aria-label="Moins"
            disabled={count <= limits.min}
            onClick={() => change(-1)}
          >
            −
          </button>
          <output className={styles.count} aria-labelledby="count-label" aria-live="polite">
            {count}
          </output>
          <button
            type="button"
            className={styles.roundDark}
            aria-label="Plus"
            disabled={count >= limits.max}
            onClick={() => change(1)}
          >
            +
          </button>
        </div>
      </div>
      {mode === 'POINTS' ? (
        <p className={styles.small} style={{ textAlign: 'left', margin: 0 }}>
          Chaque passage rapporte {POINTS_PER_VISIT} points.
        </p>
      ) : null}
      <label className={styles.field}>
        La récompense
        <input
          className={styles.input}
          name="rewardName"
          required
          maxLength={120}
          placeholder="Un café offert"
          value={rewardName}
          onChange={(event) => setRewardName(event.target.value)}
        />
      </label>
      <div className={styles.progress}>
        <span className={styles.previewLabel}>Aperçu de la carte</span>
        <div className={styles.card} aria-hidden="true">
          <div className={styles.cardHead}>
            <span className={styles.monogram}>{monogram(businessName)}</span>
            <span className={styles.cardName}>{businessName}</span>
            <span className={styles.cardKind}>{mode === 'STAMPS' ? 'TAMPONS' : 'POINTS'}</span>
          </div>
          {mode === 'STAMPS' ? (
            <div
              className={styles.stamps}
              style={{ gridTemplateColumns: `repeat(${Math.min(count, 10)}, minmax(0, 1fr))` }}
            >
              {Array.from({ length: count }, (_, index) => (
                <span key={index} className={index < 3 ? styles.stampOn : styles.stamp} />
              ))}
            </div>
          ) : (
            <div className={styles.points}>
              <span>
                <strong>30</strong> / {count} points
              </span>
              <span>{rewardName || 'Ta récompense'}</span>
            </div>
          )}
        </div>
      </div>
      {message ? (
        <p role="alert" className={styles.error}>
          {message}
        </p>
      ) : null}
      <div className={styles.spacer} />
      <button type="submit" className={styles.button} disabled={busy}>
        {busy ? 'Mise en ligne…' : 'Créer ma carte →'}
      </button>
    </form>
  );
}
