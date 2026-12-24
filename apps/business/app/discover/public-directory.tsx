'use client';
import { useEffect, useRef, useState } from 'react';
import {
  directoryCategorySchema,
  publicDirectoryPageSchema,
  publicStoreSchema,
  type DirectorySearch,
  type PublicDirectoryPage,
  type PublicStore,
} from '@fideleo/contracts';
import { DirectoryMap, DirectoryMapBoundary } from './directory-map';
import styles from './public-directory.module.css';
export const categoryLabels = {
  FOOD: 'Alimentation et restauration',
  RETAIL: 'Boutiques',
  BEAUTY: 'Beauté et bien-être',
  SERVICES: 'Services',
  OTHER: 'Autres commerces',
};
const days: Record<string, string> = {
  monday: 'Lundi',
  tuesday: 'Mardi',
  wednesday: 'Mercredi',
  thursday: 'Jeudi',
  friday: 'Vendredi',
  saturday: 'Samedi',
  sunday: 'Dimanche',
};
function StoreCard({
  store,
  index,
  detail,
}: {
  store: PublicStore;
  index: number;
  detail: boolean;
}) {
  // L'inscription crée le magasin sans horaires : ne pas l'annoncer fermé toute la semaine.
  const hasHours = Object.values(store.hours).some((intervals) => intervals.length > 0);
  return (
    <article id={`store-${store.id}`} className={styles.card} tabIndex={-1}>
      <p className={styles.eyebrow}>
        {index + 1} · {categoryLabels[store.category]} · {store.city}
      </p>
      <h2>{detail ? store.name : <a href={`/discover/stores/${store.id}`}>{store.name}</a>}</h2>
      <a href={`/discover/merchants/${store.tenantId}`}>{store.tenantName}</a>
      <p>{store.address}</p>
      <p>{store.benefits}</p>
      <p>
        <strong>{store.program.name}</strong> ·{' '}
        {store.program.mode === 'POINTS' ? 'Points' : 'Visites'} · version {store.program.version}
      </p>
      <p className={styles.status}>
        {!hasHours
          ? 'Horaires non renseignés'
          : store.isOpen
            ? 'Ouvert selon les horaires'
            : 'Fermé selon les horaires'}
        {store.distanceKm !== null ? ` · ${store.distanceKm.toFixed(1)} km à vol d’oiseau` : ''}
      </p>
      {hasHours ? (
        <details open={detail}>
          <summary>Horaires du magasin</summary>
          <p>Heure locale : {store.timezone}</p>
          <dl>
            {Object.entries(days).map(([key, label]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>
                  {store.hours[key]?.length
                    ? store.hours[key]!.map((i) => `${i.opensAt}–${i.closesAt}`).join(', ')
                    : 'Fermé'}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
      <a className={styles.join} href={`/join/${store.id}`}>
        Rejoindre et recevoir ma carte
      </a>
      <small>
        Sans appli : la carte s’ajoute à votre téléphone. Rien n’est créé avant votre connexion.
      </small>
    </article>
  );
}
export function PublicDirectory({ tenantId, storeId }: { tenantId?: string; storeId?: string }) {
  const [query, setQuery] = useState(''),
    [city, setCity] = useState(''),
    [category, setCategory] = useState('');
  const [nearby, setNearby] = useState<DirectorySearch['nearby']>(),
    [radius, setRadius] = useState(10),
    [geoMessage, setGeoMessage] = useState('');
  const [page, setPage] = useState<PublicDirectoryPage | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState('');
  const generation = useRef(0),
    geoGeneration = useRef(0),
    criteria = useRef<Record<string, unknown>>({ tenantId });
  async function load(input: Record<string, unknown>, cursor?: string) {
    const current = ++generation.current;
    setLoading(true);
    setError('');
    if (!cursor) setPage(null);
    try {
      const response = await fetch(
        storeId ? `/discover/api/stores/${encodeURIComponent(storeId)}` : '/discover/api/search',
        storeId
          ? { cache: 'no-store' }
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ...input, cursor }),
              cache: 'no-store',
            },
      );
      if (!response.ok)
        throw new Error(
          response.status === 404
            ? 'Cette fiche n’est plus publiée.'
            : 'L’annuaire est momentanément indisponible. Réessayez.',
        );
      const data = await response.json();
      const next = storeId
        ? {
            items: [publicStoreSchema.parse(data)],
            nextCursor: null,
            asOf: new Date().toISOString(),
          }
        : publicDirectoryPageSchema.parse(data);
      if (current !== generation.current) return;
      // Each page has its own current publication check; never relabel old rows as fresh.
      setPage(next);
    } catch (e) {
      if (current === generation.current) {
        setPage(null);
        setError(e instanceof Error ? e.message : 'Lecture indisponible.');
      }
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }
  useEffect(() => {
    criteria.current = { tenantId };
    void load(criteria.current);
    return () => {
      generation.current++;
      geoGeneration.current++;
    };
  }, [tenantId, storeId]);
  useEffect(() => {
    let disposed = false;
    let permission: PermissionStatus | undefined;
    const revoke = () => {
      if (disposed || permission?.state === 'granted' || !criteria.current.nearby) return;
      geoGeneration.current++;
      setNearby(undefined);
      setGeoMessage('Autorisation retirée. La recherche manuelle reste disponible.');
      criteria.current = { ...criteria.current, nearby: undefined };
      void load(criteria.current);
    };
    void navigator.permissions
      ?.query({ name: 'geolocation' })
      .then((value) => {
        if (disposed) return;
        permission = value;
        permission.addEventListener('change', revoke);
        revoke();
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      permission?.removeEventListener('change', revoke);
    };
  }, [tenantId, storeId]);
  function search(position: DirectorySearch['nearby'] | null = nearby ?? null) {
    criteria.current = {
      query,
      city,
      category: category || undefined,
      tenantId,
      nearby: position ?? undefined,
    };
    void load(criteria.current);
  }
  function locate() {
    const current = ++geoGeneration.current;
    setGeoMessage('Votre navigateur va demander votre accord.');
    if (!navigator.geolocation) {
      setGeoMessage('Localisation indisponible. Recherchez par ville ou catégorie.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (current !== geoGeneration.current) return;
        const value = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          radiusKm: radius,
          consent: true as const,
        };
        setNearby(value);
        setGeoMessage('Proximité activée pour cette recherche.');
        search(value);
      },
      () => {
        if (current !== geoGeneration.current) return;
        setNearby(undefined);
        setGeoMessage(
          'Localisation refusée ou indisponible. La recherche manuelle reste disponible.',
        );
        search(null);
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 0 },
    );
  }
  return (
    <main className={styles.page}>
      <nav>
        <a href="/fideleo" className={styles.brand}>
          Fideleo
        </a>
        <span>Des commerces à découvrir, des fidélités à choisir.</span>
        <a href="/discover">Tous les commerces</a>
      </nav>
      <header>
        <p className={styles.eyebrow}>Le réseau Fideleo</p>
        <h1>
          {storeId
            ? 'Votre prochain commerce'
            : tenantId
              ? (page?.items[0]?.tenantName ?? 'Les magasins de cette enseigne')
              : 'Découvrez les commerces près de vous'}
        </h1>
        <p>Consultez les enseignes et leurs programmes librement, sans créer de compte.</p>
      </header>
      {!storeId && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            search();
          }}
          className={styles.search}
          aria-label="Rechercher un commerce"
        >
          <label>
            Nom
            <input value={query} onChange={(e) => setQuery(e.target.value)} maxLength={120} />
          </label>
          <label>
            Ville
            <input value={city} onChange={(e) => setCity(e.target.value)} maxLength={80} />
          </label>
          <label>
            Catégorie
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">Toutes les catégories</option>
              {directoryCategorySchema.options.map((c) => (
                <option value={c} key={c}>
                  {categoryLabels[c]}
                </option>
              ))}
            </select>
          </label>
          <button disabled={loading}>Rechercher</button>
        </form>
      )}
      {!storeId && (
        <section className={styles.location} aria-label="Recherche à proximité">
          <p>
            Votre position est utilisée uniquement après votre accord, pour cette recherche sur
            Fideleo.
          </p>
          <label>
            Rayon
            <select
              value={radius}
              onChange={(e) => {
                const value = Number(e.target.value);
                setRadius(value);
                if (nearby) setNearby({ ...nearby, radiusKm: value });
              }}
            >
              {[5, 10, 25, 50, 100, 200].map((n) => (
                <option key={n} value={n}>
                  {n} km
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={locate}>
            Utiliser ma position
          </button>
          {nearby && (
            <button
              type="button"
              onClick={() => {
                geoGeneration.current++;
                setNearby(undefined);
                setGeoMessage('Position effacée.');
                search(null);
              }}
            >
              Effacer ma position
            </button>
          )}
          <p role="status">{geoMessage}</p>
        </section>
      )}
      {loading && <p role="status">Chargement des commerces…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button onClick={() => void load(criteria.current)}>Réessayer</button>
        </div>
      )}
      {page && (
        <>
          <p>
            {page.items.length} commerce{page.items.length > 1 ? 's' : ''} affiché
            {page.items.length > 1 ? 's' : ''} · vérifié le{' '}
            {new Date(page.asOf).toLocaleString('fr-FR')}
          </p>
          {page.items.length === 0 ? (
            <p role="status">Aucun commerce publié ne correspond à cette recherche.</p>
          ) : (
            <>
              <DirectoryMapBoundary>
                <DirectoryMap stores={page.items} />
              </DirectoryMapBoundary>
              <section
                className={styles.cards}
                aria-label="Liste complète des commerces de cette page"
              >
                {page.items.map((s, i) => (
                  <StoreCard key={s.id} store={s} index={i} detail={!!storeId} />
                ))}
              </section>
              {page.nextCursor && (
                <button
                  disabled={loading}
                  onClick={() => void load(criteria.current, page.nextCursor!)}
                >
                  Afficher les commerces suivants
                </button>
              )}
            </>
          )}
        </>
      )}
      <footer>
        <a href="/discover">Tous les commerces</a>
        <p>Les fidélités restent propres à chaque enseigne. Aucun transfert de points.</p>
        <button type="button" disabled={loading} onClick={() => void load(criteria.current)}>
          Actualiser les publications
        </button>
      </footer>
    </main>
  );
}
