import { withAuth } from '@workos-inc/authkit-nextjs';
import { BusinessAppShell } from '../components/business-app-shell';
import { NoBusinessState } from '../components/no-business-state';
import { PageHeader } from '../components/page-header';
import { loadPosterStores, publishHref, type PosterStore } from './_lib/posters';
import styles from './affiches.module.css';

export const dynamic = 'force-dynamic';

const apiUrl = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

/** Affiches QR du comptoir (FID-92, lot B3) : une par magasin, à imprimer. */
export default async function PostersPage() {
  const { accessToken } = await withAuth({ ensureSignedIn: true });
  const stores: PosterStore[] | null = await loadPosterStores(apiUrl, accessToken).catch(
    () => null,
  );
  return (
    <BusinessAppShell>
      <div className="business-screen">
        <PageHeader
          eyebrow="Comptoir"
          title="Affiches QR"
          description="Imprimez l'affiche de chaque magasin et posez-la près de la caisse. Vos clients scannent et ajoutent leur carte, sans appli."
        />
        {stores === null ? (
          <p className={styles.alert} role="alert">
            Les magasins ne peuvent pas être chargés pour le moment. Réessayez dans un instant.
          </p>
        ) : stores.length === 0 ? (
          <NoBusinessState />
        ) : (
          <ul className={styles.list}>
            {stores.map((store) => (
              <li key={store.storeId} className={styles.item}>
                <div>
                  <strong>{store.storeName}</strong>
                  <span className={styles.meta}>
                    {[store.tenantName, store.city].filter(Boolean).join(' · ')}
                  </span>
                  {store.published ? null : (
                    <span className={styles.warning}>
                      Pas encore visible dans l’annuaire : le QR ne fonctionnera qu’après la
                      publication. <a href={publishHref(store)}>Publier le magasin</a>
                    </span>
                  )}
                </div>
                <a className={styles.action} href={`/affiches/${store.storeId}`}>
                  Voir l’affiche
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </BusinessAppShell>
  );
}
