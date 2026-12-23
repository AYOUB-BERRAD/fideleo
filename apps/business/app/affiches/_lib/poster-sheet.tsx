import { QrCode } from '../../inscription/_lib/qr';
import { PrintButton } from '../../inscription/prete/print-button';
import styles from '../affiches.module.css';
import { posterTexts, publishHref, type PosterStore } from './posters';

/** Affiche A4 d'un magasin (FID-92) : QR vers /join, textes en français et en arabe. */
export function PosterSheet({ store, url }: { store: PosterStore; url: string }) {
  return (
    <main className={styles.page}>
      <div className={styles.toolbar}>
        <a href="/affiches">← Toutes les affiches</a>
        <PrintButton className={styles.action} />
      </div>
      {store.published ? null : (
        <p className={`${styles.warning} ${styles.toolbar}`} role="alert">
          Ce magasin n’est pas encore visible dans l’annuaire : publiez-le avant d’imprimer, sinon
          le QR mènera à une page introuvable. <a href={publishHref(store)}>Publier le magasin</a>
        </p>
      )}
      <section className={styles.poster} aria-label={`Affiche de ${store.storeName}`}>
        <h1 className={styles.title}>
          {posterTexts.title.fr.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </h1>
        <p className={styles.arabic} lang="ar" dir="rtl">
          {posterTexts.title.ar}
        </p>
        <div className={styles.qr}>
          <QrCode value={url} label={`QR code de ${store.tenantName}`} />
        </div>
        <p className={styles.subtitle}>
          {posterTexts.subtitle.fr}
          <span lang="ar" dir="rtl">
            {posterTexts.subtitle.ar}
          </span>
        </p>
        <p className={styles.merchant}>
          <bdi>{store.tenantName}</bdi>
          <span>
            <bdi>{store.storeName}</bdi>
          </span>
        </p>
        {store.benefits ? <p className={styles.benefit}>{store.benefits}</p> : null}
        <p className={styles.brand}>
          fideleo<span>•</span>
        </p>
      </section>
    </main>
  );
}
