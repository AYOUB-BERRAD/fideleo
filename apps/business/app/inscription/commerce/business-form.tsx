'use client';

import type { BusinessActivity } from '@fideleo/contracts';
import { useEffect, useState, type FormEvent } from 'react';
import { recallBusinessName, rememberBusiness } from '../_lib/remembered-business';
import { activities, isMoroccanPhone } from '../_lib/signup';
import styles from '../inscription.module.css';

/**
 * Formulaire de l'écran 2. Si une inscription attend déjà son magasin (`resumeName`), le bouton la
 * termine sans créer de seconde enseigne.
 */
export function BusinessFormView({ resumeName }: { resumeName: string | null }) {
  const [businessName, setBusinessName] = useState(resumeName ?? '');
  const [activity, setActivity] = useState<BusinessActivity>('CAFE');
  const [city, setCity] = useState('');
  const [whatsappPhone, setWhatsappPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  // Nom saisi sur la page publique (FID-108) ; lu après l'affichage, car il vit dans l'onglet.
  useEffect(() => {
    if (resumeName === null) setBusinessName((current) => current || recallBusinessName());
  }, [resumeName]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isMoroccanPhone(whatsappPhone)) {
      setMessage('Saisis un numéro marocain, par exemple 6 12 34 56 78.');
      return;
    }
    const [town, ...rest] = city.split(',');
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/inscription/api/commerce', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          businessName,
          activity,
          city: town?.trim() ?? '',
          district: rest.join(',').trim(),
          whatsappPhone,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        tenantId?: string;
        detail?: string;
      };
      if (!response.ok || !body.tenantId) {
        setMessage(body.detail ?? 'Impossible de créer ton espace. Réessaie dans un instant.');
        return;
      }
      rememberBusiness({ activity, address: city.trim(), city: town?.trim() ?? '' });
      window.location.assign(`/inscription/carte?tenantId=${encodeURIComponent(body.tenantId)}`);
    } catch {
      setMessage('Connexion perdue. Vérifie ton réseau et réessaie.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.body} style={{ padding: 0 }} onSubmit={submit}>
      {resumeName ? (
        <p className={styles.small} style={{ textAlign: 'left' }}>
          Ton espace « {resumeName} » est déjà créé : on termine l’ouverture de ton magasin.
        </p>
      ) : null}
      <label className={styles.field}>
        Nom du commerce
        <input
          className={styles.input}
          name="businessName"
          required
          maxLength={120}
          autoComplete="organization"
          placeholder="Café Atlas"
          value={businessName}
          readOnly={resumeName !== null}
          onChange={(event) => setBusinessName(event.target.value)}
        />
      </label>
      <fieldset className={styles.chips}>
        <legend>Ton métier</legend>
        {activities.map((item) => (
          <button
            key={item.id}
            type="button"
            className={styles.chip}
            aria-pressed={activity === item.id}
            onClick={() => setActivity(item.id)}
          >
            {item.label}
          </button>
        ))}
      </fieldset>
      <label className={styles.field}>
        Ville et quartier
        <input
          className={styles.input}
          name="city"
          required
          maxLength={160}
          autoComplete="address-level2"
          placeholder="Casablanca, Maârif"
          value={city}
          onChange={(event) => setCity(event.target.value)}
        />
      </label>
      <label className={styles.field}>
        WhatsApp du commerce
        <span className={styles.phone}>
          <span className={styles.prefix} aria-hidden="true">
            +212
          </span>
          <input
            className={styles.input}
            style={{ flex: 1 }}
            name="whatsappPhone"
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            required
            placeholder="6 12 34 56 78"
            aria-label="WhatsApp du commerce, après +212"
            value={whatsappPhone}
            onChange={(event) => setWhatsappPhone(event.target.value)}
          />
        </span>
      </label>
      {message ? (
        <p role="alert" className={styles.error}>
          {message}
        </p>
      ) : null}
      <div className={styles.spacer} />
      <button type="submit" className={styles.button} disabled={busy}>
        {busy ? 'Création de ton espace…' : 'Continuer →'}
      </button>
    </form>
  );
}
