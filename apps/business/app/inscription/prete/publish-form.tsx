'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { recallBusiness } from '../_lib/remembered-business';
import { categoryFor, storeCategories, type StoreCategory } from '../_lib/signup';
import styles from '../inscription.module.css';

/** Dernière action de l'inscription : sans elle, le QR de l'affiche ne mène nulle part. */
export function PublishForm({ tenantId }: { tenantId: string }) {
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [category, setCategory] = useState<StoreCategory>('OTHER');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const business = recallBusiness();
    if (business.city) setCity(business.city);
    if (business.address) setAddress(business.address);
    setCategory(categoryFor(business.activity));
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/inscription/api/publication', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenantId, city, address, category, consent }),
      });
      if (response.ok) {
        window.location.reload();
        return;
      }
      const body = (await response.json().catch(() => ({}))) as { detail?: string };
      setMessage(body.detail ?? 'Impossible de mettre ta carte en ligne. Réessaie.');
    } catch {
      setMessage('Connexion perdue. Vérifie ton réseau et réessaie.');
    }
    setBusy(false);
  }

  return (
    <form className={styles.body} style={{ padding: 0 }} onSubmit={submit}>
      <label className={styles.field}>
        Ville
        <input
          className={styles.input}
          name="city"
          required
          maxLength={80}
          autoComplete="address-level2"
          value={city}
          onChange={(event) => setCity(event.target.value)}
        />
      </label>
      <label className={styles.field}>
        Adresse du commerce
        <input
          className={styles.input}
          name="address"
          required
          maxLength={240}
          autoComplete="street-address"
          placeholder="12 rue du Parc"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
      </label>
      <label className={styles.field}>
        Catégorie
        <select
          className={styles.input}
          name="category"
          value={category}
          onChange={(event) => setCategory(event.target.value as StoreCategory)}
        >
          {storeCategories.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.consent}>
        <input
          type="checkbox"
          name="consent"
          required
          checked={consent}
          onChange={(event) => setConsent(event.target.checked)}
        />
        <span>
          J’autorise Fideleoo à afficher publiquement le nom de mon commerce, ces informations et ma
          récompense. Je peux retirer cet accord dans « Annuaire public ».
        </span>
      </label>
      {message ? (
        <p role="alert" className={styles.error}>
          {message}
        </p>
      ) : null}
      <button type="submit" className={styles.buttonYellow} disabled={busy}>
        {busy ? 'Mise en ligne…' : 'Mettre ma carte en ligne'}
      </button>
    </form>
  );
}
