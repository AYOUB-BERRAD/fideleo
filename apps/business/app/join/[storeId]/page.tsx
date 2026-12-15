import { notFound } from 'next/navigation';
import { fetchJoinStore, isStoreId, type JoinStore } from '../_lib/api';
import { readJoinConfig } from '../_lib/config';
import { monogram } from '../_lib/monogram';
import styles from '../join.module.css';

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
  const signIn = (provider: string) => `/join/${storeId}/sign-in?avec=${provider}`;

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
          <>
            <a className={styles.primary} href={signIn('google')}>
              Continuer avec Google
            </a>
            <a className={styles.primary} href={signIn('apple')}>
              Continuer avec Apple
            </a>
            <a className={styles.secondary} href={signIn('email')}>
              Recevoir un code par e-mail
            </a>
          </>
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
