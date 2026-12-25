import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { QrCode } from '../../../inscription/_lib/qr';
import { isStoreId } from '../../_lib/api';
import { readJoinConfig } from '../../_lib/config';
import { isJoinLanguage, joinTexts } from '../../_lib/i18n';
import { monogram } from '../../_lib/monogram';
import { joinedCardCookie, type JoinedCard } from '../../_lib/oauth';
import { joinSealed, unseal } from '../../_lib/seal';
import styles from '../../join.module.css';

export const dynamic = 'force-dynamic';

interface Props {
  params: Promise<{ storeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Écran « Ta carte est prête » : ajout au Wallet, et code à montrer en caisse. */
export default async function JoinedCardPage({ params, searchParams }: Props) {
  const { storeId } = await params;
  if (!isStoreId(storeId)) notFound();
  const config = readJoinConfig();
  const jar = await cookies();
  const card = config
    ? unseal<JoinedCard>(
        joinSealed(joinedCardCookie, (name) => jar.get(name)?.value),
        config.cookieSecret,
        new Date(),
      )
    : null;
  if (!card || card.storeId !== storeId) redirect(`/join/${storeId}`);
  const requested = (await searchParams).langue;
  const language = isJoinLanguage(requested) ? requested : (card.language ?? 'fr');
  const t = joinTexts[language];
  const other = language === 'ar' ? 'fr' : 'ar';

  return (
    <main className={`${styles.screen} ${styles.ready}`} lang={language} dir={t.direction}>
      <a
        className={styles.language}
        href={`/join/${storeId}/carte?langue=${other}`}
        lang={other}
        hrefLang={other}
      >
        {t.switchLabel}
      </a>
      <div>
        <span className={styles.tag}>{t.welcome}</span>
      </div>
      <h1 className={styles.title}>
        {t.readyTitle[0]}
        <br />
        {t.readyTitle[1]}
      </h1>
      <p className={styles.lead}>{t.readyLead}</p>
      {card.consentWithdrawn ? (
        <p className={styles.muted} role="status">
          {t.withdrawn}
        </p>
      ) : null}
      <div className={styles.card}>
        <div className={styles.cardHead}>
          <span
            className={styles.monogram}
            style={{ width: 32, height: 32, fontSize: 14 }}
            aria-hidden="true"
          >
            {monogram(card.tenantName)}
          </span>
          <bdi>{card.tenantName}</bdi>
        </div>
        <div className={styles.cardQr}>
          <QrCode value={card.code} label={t.cardCode} />
        </div>
        <div className={styles.cardCode}>
          {t.cardCode}
          <strong dir="ltr">{card.code}</strong>
        </div>
      </div>
      <div className={styles.spacer} />
      {card.appleWalletSaveUrl ? (
        <a className={styles.primary} href={card.appleWalletSaveUrl} rel="noreferrer">
          {t.addApple}
        </a>
      ) : null}
      {card.googleWalletSaveUrl ? (
        <a className={styles.primary} href={card.googleWalletSaveUrl} rel="noreferrer">
          {t.addGoogle}
        </a>
      ) : null}
      {!card.appleWalletSaveUrl && !card.googleWalletSaveUrl ? (
        <p className={styles.alert}>{t.walletSoon}</p>
      ) : null}
      {card.appleWalletSaveUrl ? null : <p className={styles.muted}>{t.appleSoon}</p>}
      <div className={styles.brand} dir="ltr">
        fideleo<span>•</span>
      </div>
    </main>
  );
}
