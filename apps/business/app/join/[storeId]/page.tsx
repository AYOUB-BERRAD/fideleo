import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { fetchJoinStore, isStoreId, type JoinStore } from '../_lib/api';
import { readJoinConfig } from '../_lib/config';
import { joinTexts, pickJoinLanguage, withJoinLanguage } from '../_lib/i18n';
import { ExclusiveChoices } from '../exclusive-choices';
import { monogram } from '../_lib/monogram';
import styles from '../join.module.css';

const days = Array.from({ length: 31 }, (_, index) => index + 1);

export const dynamic = 'force-dynamic';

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
  const language = pickJoinLanguage(query.langue, (await headers()).get('accept-language'));
  const t = joinTexts[language];
  const errorKey = typeof query.erreur === 'string' ? query.erreur : '';
  const message = unavailable
    ? t.errors.indisponible
    : Object.hasOwn(t.errors, errorKey)
      ? t.errors[errorKey as keyof typeof t.errors]
      : undefined;
  const name = store?.tenantName ?? t.thisMerchant;
  const other = language === 'ar' ? 'fr' : 'ar';
  const switchHref = `/join/${storeId}?langue=${other}${errorKey ? `&erreur=${encodeURIComponent(errorKey)}` : ''}`;
  const title = t.title(store?.tenantName ?? '');

  return (
    <main className={styles.screen} lang={language} dir={t.direction}>
      <a className={styles.language} href={switchHref} lang={other} hrefLang={other}>
        {t.switchLabel}
      </a>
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
        <span className={styles.tag}>{t.tagline}</span>
        <h1 className={styles.title}>
          {title[0]}
          <br />
          {title[1]}
          <br />
          <bdi>{title[2]}</bdi>
        </h1>
        {store?.benefits ? (
          <div className={styles.benefit}>
            <span className={styles.dots} aria-hidden="true">
              <span className={styles.dot} />
              <span className={styles.dot} />
              <span className={styles.dotEmpty} />
            </span>
            {/* Texte saisi par le commerçant : son sens de lecture ne dépend pas de la page. */}
            <bdi>{store.benefits}</bdi>
          </div>
        ) : null}
      </header>
      <section className={styles.body} aria-labelledby="join-actions">
        <p className={styles.lead} id="join-actions">
          {t.lead}
        </p>
        {message ? (
          <p className={styles.alert} role="alert">
            {message}
          </p>
        ) : null}
        {unavailable ? null : (
          <form
            className={styles.form}
            method="post"
            action={withJoinLanguage(`/join/${storeId}/sign-in`, language)}
          >
            <input type="hidden" name="langue" value={language} />
            <ExclusiveChoices className={styles.optIn}>
              <legend className={styles.optInTitle}>{t.optional}</legend>
              <label className={styles.check}>
                <input type="checkbox" name="wallet" value="oui" />
                <span>{t.walletConsent}</span>
              </label>
              <div className={styles.birthday}>
                <span>{t.birthday}</span>
                <select name="jour" aria-label={t.dayLabel} defaultValue="">
                  <option value="">{t.day}</option>
                  {days.map((day) => (
                    <option key={day} value={day}>
                      {day}
                    </option>
                  ))}
                </select>
                <select name="mois" aria-label={t.monthLabel} defaultValue="">
                  <option value="">{t.month}</option>
                  {t.months.map((month, index) => (
                    <option key={month} value={index + 1}>
                      {month}
                    </option>
                  ))}
                </select>
              </div>
              <p className={styles.optInNote}>{t.optInNote}</p>
              <label className={styles.check}>
                <input type="checkbox" name="retrait" value="oui" />
                <span>{t.withdraw}</span>
              </label>
            </ExclusiveChoices>
            <button className={styles.primary} type="submit" name="avec" value="google">
              {t.google}
            </button>
            <button className={styles.primary} type="submit" name="avec" value="apple">
              {t.apple}
            </button>
            <button className={styles.secondary} type="submit" name="avec" value="email">
              {t.email}
            </button>
          </form>
        )}
        <div className={styles.spacer} />
        <p className={styles.fine}>
          {t.fine(name)} <a href="/confidentialite">{t.privacy}</a>
        </p>
        <div className={styles.brand} dir="ltr">
          fideleo<span>•</span>
        </div>
      </section>
    </main>
  );
}
