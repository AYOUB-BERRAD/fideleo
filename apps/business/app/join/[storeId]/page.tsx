import { notFound } from 'next/navigation';
import { fetchJoinStore, isStoreId, type JoinStore } from '../_lib/api';
import { readJoinConfig } from '../_lib/config';
import { monogram } from '../_lib/monogram';
import styles from '../join.module.css';

const months = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];
const days = Array.from({ length: 31 }, (_, index) => index + 1);

export const dynamic = 'force-dynamic';

const errors: Record<string, string> = {
  connexion: 'La connexion a été annulée ou a expiré. Tu peux réessayer.',
  indisponible: 'Le service est momentanément indisponible. Réessaie dans un instant.',
  ferme: "Ce commerce n'accepte pas de nouvelles cartes pour le moment.",
};

interface Props {
  params: Promise<{ storeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Écran « Rejoindre la carte » (kit Essaouira) : le client scanne le QR du comptoir. */
export default async function JoinPage({ params, searchParams }: Props) {
  const { storeId } = await params;
  const query = await searchParams;
  if (!isStoreId(storeId)) notFound();
  const config = readJoinConfig();
  let store: JoinStore | null = null;
  let unavailable = !config;
  if (config) {
    try {
      store = await fetchJoinStore(config.apiUrl, storeId);
      if (!store) notFound();
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Directory unavailable'))
        unavailable = true;
      else throw error;
    }
  }
  const errorKey = typeof query.erreur === 'string' ? query.erreur : '';
  const message = unavailable ? errors.indisponible : errors[errorKey];
  const name = store?.tenantName ?? 'ce commerce';

  return (
    <main className={styles.screen}>
      <header className={styles.hero}>
        <div className={styles.merchant}>
          <div className={styles.monogram} aria-hidden="true">
            {monogram(name)}
          </div>
          <div>
            <div className={styles.merchantName}>{store?.tenantName ?? 'Fideleo'}</div>
            {store ? (
              <div className={styles.merchantPlace}>
                {[store.name, store.city].filter(Boolean).join(', ')}
              </div>
            ) : null}
          </div>
        </div>
        <span className={styles.tag}>sans appli, en quelques secondes</span>
        <h1 className={styles.title}>
          Ta carte
          <br />
          fidélité
          <br />
          {store?.tenantName ?? ''}
        </h1>
        {store?.benefits ? (
          <div className={styles.benefit}>
            <span className={styles.dots} aria-hidden="true">
              <span className={styles.dot} />
              <span className={styles.dot} />
              <span className={styles.dotEmpty} />
            </span>
            <span>{store.benefits}</span>
          </div>
        ) : null}
      </header>
      <section className={styles.body} aria-labelledby="join-actions">
        <p className={styles.lead} id="join-actions">
          Connecte-toi pour créer ta carte. Elle se retrouve sur n&apos;importe quel téléphone.
        </p>
        {message ? (
          <p className={styles.alert} role="alert">
            {message}
          </p>
        ) : null}
        {unavailable ? null : (
          <form className={styles.form} method="post" action={`/join/${storeId}/sign-in`}>
            <fieldset className={styles.optIn}>
              <legend className={styles.optInTitle}>Facultatif</legend>
              <label className={styles.check}>
                <input type="checkbox" name="wallet" value="oui" />
                <span>
                  J’accepte de recevoir sur ma carte Wallet les messages de ce commerçant, dont un
                  message pour mon anniversaire.
                </span>
              </label>
              <div className={styles.birthday}>
                <span>Mon anniversaire</span>
                <select name="jour" aria-label="Jour de mon anniversaire" defaultValue="">
                  <option value="">Jour</option>
                  {days.map((day) => (
                    <option key={day} value={day}>
                      {day}
                    </option>
                  ))}
                </select>
                <select name="mois" aria-label="Mois de mon anniversaire" defaultValue="">
                  <option value="">Mois</option>
                  {months.map((month, index) => (
                    <option key={month} value={index + 1}>
                      {month}
                    </option>
                  ))}
                </select>
              </div>
              <p className={styles.optInNote}>
                Gardé seulement avec ton accord, jamais montré au commerçant. Tu peux retirer ton
                accord à tout moment.
              </p>
            </fieldset>
            <button className={styles.primary} type="submit" name="avec" value="google">
              Continuer avec Google
            </button>
            <button className={styles.primary} type="submit" name="avec" value="apple">
              Continuer avec Apple
            </button>
            <button className={styles.secondary} type="submit" name="avec" value="email">
              Recevoir un code par e-mail
            </button>
          </form>
        )}
        <div className={styles.spacer} />
        <p className={styles.fine}>
          {`Tes données restent chez ${name}. Aucune offre sans ton accord.`}{' '}
          <a href="/fideleo#confidentialite">Confidentialité</a>
        </p>
        <div className={styles.brand}>
          fideleo<span>•</span>
        </div>
      </section>
    </main>
  );
}
