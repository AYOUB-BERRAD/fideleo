import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { isStoreId } from '../../_lib/api';
import { readJoinConfig } from '../../_lib/config';
import { monogram } from '../../_lib/monogram';
import { joinedCardCookie, type JoinedCard } from '../../_lib/oauth';
import { unseal } from '../../_lib/seal';
import styles from '../../join.module.css';

export const dynamic = 'force-dynamic';

interface Props {
  params: Promise<{ storeId: string }>;
}

/** Écran « Ta carte est prête » : ajout au Wallet, et code à montrer en caisse. */
export default async function JoinedCardPage({ params }: Props) {
  const { storeId } = await params;
  if (!isStoreId(storeId)) notFound();
  const config = readJoinConfig();
  const card = config
    ? unseal<JoinedCard>(
        (await cookies()).get(joinedCardCookie)?.value,
        config.cookieSecret,
        new Date(),
      )
    : null;
  if (!card || card.storeId !== storeId) redirect(`/join/${storeId}`);

  return (
    <main className={`${styles.screen} ${styles.ready}`}>
      <div>
        <span className={styles.tag}>bienvenue</span>
      </div>
      <h1 className={styles.title}>
        Ta carte
        <br />
        est prête
      </h1>
      <p className={styles.lead}>
        Ajoute-la à ton téléphone. Montre-la en caisse à chaque passage, même sans internet.
      </p>
      <div className={styles.card}>
        <div className={styles.cardHead}>
          <span
            className={styles.monogram}
            style={{ width: 32, height: 32, fontSize: 14 }}
            aria-hidden="true"
          >
            {monogram(card.tenantName)}
          </span>
          <span>{card.tenantName}</span>
        </div>
        <div className={styles.cardCode}>
          CODE CARTE
          <strong>{card.code}</strong>
        </div>
      </div>
      <div className={styles.spacer} />
      {card.googleWalletSaveUrl ? (
        <a className={styles.primary} href={card.googleWalletSaveUrl} rel="noreferrer">
          Ajouter à Google Wallet
        </a>
      ) : (
        <p className={styles.alert}>
          L&apos;ajout au Wallet arrive bientôt. En attendant, garde ce code : le caissier peut le
          saisir.
        </p>
      )}
      <p className={styles.muted}>Apple Wallet : bientôt disponible.</p>
      <div className={styles.brand}>
        fideleo<span>•</span>
      </div>
    </main>
  );
}
