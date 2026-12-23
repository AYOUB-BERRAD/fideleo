'use client';
import { useEffect, useRef, useState } from 'react';
import {
  directorySettingsSchema,
  type DirectorySettings,
  type DirectoryStoreInput,
} from '@fideleo/contracts';
import { categoryLabels } from '../discover/public-directory';
const empty: DirectoryStoreInput = {
  published: false,
  category: 'OTHER',
  city: '',
  address: '',
  benefits: '',
  latitude: null,
  longitude: null,
  visibility: 'ALWAYS',
};
export function DirectorySettingsConsole({
  tenantId,
  initialStoreId = '',
}: {
  tenantId: string;
  initialStoreId?: string;
}) {
  const [data, setData] = useState<DirectorySettings | null>(null),
    [tenantPublished, setTenantPublished] = useState(false),
    [store, setStore] = useState(''),
    [draft, setDraft] = useState<DirectoryStoreInput>(empty),
    [latitude, setLatitude] = useState(''),
    [longitude, setLongitude] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const generation = useRef(0);
  const base = `/directory-settings/api?tenantId=${encodeURIComponent(tenantId)}`;
  function choose(id: string, settings = data) {
    setStore(id);
    const value = settings?.stores.find((s) => s.id === id)?.publication ?? empty;
    setDraft(value);
    setLatitude(value.latitude === null ? '' : String(value.latitude));
    setLongitude(value.longitude === null ? '' : String(value.longitude));
  }
  async function load(selected = store) {
    const current = ++generation.current;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(base, { cache: 'no-store' });
      if (current !== generation.current) return;
      if (!response.ok) {
        if ([401, 403, 404].includes(response.status)) {
          setData(null);
          setDraft(empty);
          setLatitude('');
          setLongitude('');
        }
        throw new Error(
          response.status === 403
            ? 'Seul le propriétaire du commerce peut gérer la publication.'
            : 'Configuration indisponible.',
        );
      }
      const value = directorySettingsSchema.parse(await response.json());
      if (current !== generation.current) return;
      setData(value);
      setTenantPublished(value.published);
      choose(
        value.stores.some((s) => s.id === selected) ? selected : (value.stores[0]?.id ?? ''),
        value,
      );
    } catch (e) {
      if (current === generation.current)
        setError(e instanceof Error ? e.message : 'Configuration indisponible.');
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  useEffect(() => {
    setData(null);
    void load(initialStoreId);
    return () => {
      generation.current++;
    };
  }, [tenantId]);
  async function save(kind: 'tenant' | 'store') {
    if (!data) return;
    const current = ++generation.current;
    setBusy(true);
    setError('');
    setMessage('');
    const selected = data.stores.find((s) => s.id === store);
    try {
      if (kind === 'store' && (!selected || (latitude === '') !== (longitude === '')))
        throw new Error('Renseignez les deux coordonnées ou laissez-les vides.');
      const body =
        kind === 'tenant'
          ? { version: data.version, published: tenantPublished }
          : {
              version: selected!.version,
              publication: {
                ...draft,
                latitude: latitude === '' ? null : Number(latitude),
                longitude: longitude === '' ? null : Number(longitude),
              },
            };
      const response = await fetch(
        kind === 'tenant'
          ? base
          : `/directory-settings/api/stores/${store}?tenantId=${encodeURIComponent(tenantId)}`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      if (current !== generation.current) return;
      if (!response.ok) {
        if ([401, 403, 404].includes(response.status)) {
          setData(null);
          setDraft(empty);
          setLatitude('');
          setLongitude('');
        }
        throw new Error(
          response.status === 412
            ? 'La configuration a changé. Rechargez avant de réessayer.'
            : response.status === 422
              ? 'Vérifiez les champs et les coordonnées.'
              : 'Enregistrement refusé ou indisponible.',
        );
      }
      setMessage('Configuration enregistrée.');
      await load(store);
    } catch (e) {
      if (current === generation.current)
        setError(e instanceof Error ? e.message : 'Enregistrement indisponible.');
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  return (
    <section aria-label="Publication dans l’annuaire">
      <p>
        Seules les informations choisies ci-dessous deviennent publiques. L’enseigne et chaque
        magasin doivent autoriser leur publication.
      </p>
      {busy && <p role="status">Chargement…</p>}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <button disabled={busy} onClick={() => void load()}>
        Recharger la configuration
      </button>
      {data && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save('tenant');
            }}
          >
            <h2>Visibilité de l’enseigne</h2>
            <label>
              <input
                type="checkbox"
                checked={tenantPublished}
                disabled={busy}
                onChange={(e) => setTenantPublished(e.target.checked)}
              />
              J’autorise la publication de mon enseigne dans l’annuaire public
            </label>
            <p>
              Retirer cette autorisation masque tous ses magasins. Les adhésions existantes sont
              conservées.
            </p>
            <button disabled={busy}>Enregistrer la visibilité de l’enseigne</button>
          </form>
          <hr />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save('store');
            }}
            className="context-form"
          >
            <h2>Fiche publique du magasin</h2>
            <label>
              Magasin
              <select value={store} disabled={busy} onChange={(e) => choose(e.target.value)}>
                {data.stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.status === 'ACTIVE' ? 'Actif' : 'Suspendu'}
                  </option>
                ))}
              </select>
            </label>
            {store ? (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.published}
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, published: e.target.checked })}
                  />
                  J’autorise la publication de cette fiche, de son adresse et de sa position
                </label>
                <label>
                  Catégorie
                  <select
                    disabled={busy}
                    value={draft.category}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        category: e.target.value as DirectoryStoreInput['category'],
                      })
                    }
                  >
                    {Object.entries(categoryLabels).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Ville
                  <input
                    disabled={busy}
                    required
                    maxLength={80}
                    value={draft.city}
                    onChange={(e) => setDraft({ ...draft, city: e.target.value })}
                  />
                </label>
                <label>
                  Adresse publique
                  <input
                    disabled={busy}
                    required
                    maxLength={240}
                    value={draft.address}
                    onChange={(e) => setDraft({ ...draft, address: e.target.value })}
                  />
                </label>
                <label>
                  Avantages présentés au public
                  <textarea
                    disabled={busy}
                    required
                    maxLength={500}
                    value={draft.benefits}
                    onChange={(e) => setDraft({ ...draft, benefits: e.target.value })}
                  />
                </label>
                <label>
                  Latitude facultative
                  <input
                    disabled={busy}
                    type="number"
                    min={-90}
                    max={90}
                    step="any"
                    value={latitude}
                    onChange={(e) => setLatitude(e.target.value)}
                  />
                </label>
                <label>
                  Longitude facultative
                  <input
                    disabled={busy}
                    type="number"
                    min={-180}
                    max={180}
                    step="any"
                    value={longitude}
                    onChange={(e) => setLongitude(e.target.value)}
                  />
                </label>
                <p>
                  Sans coordonnées, le magasin reste trouvable dans la liste, sans recherche de
                  proximité ni position sur la carte.
                </p>
                <p>
                  Avec coordonnées, la carte Google Wallet de vos clients leur envoie une
                  notification quand ils passent près de ce magasin, même s&apos;il n&apos;est pas
                  publié dans l&apos;annuaire.
                </p>
                <label>
                  Visibilité hors horaires
                  <select
                    disabled={busy}
                    value={draft.visibility}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        visibility: e.target.value as DirectoryStoreInput['visibility'],
                      })
                    }
                  >
                    <option value="ALWAYS">Visible, avec indication fermé</option>
                    <option value="OPEN_ONLY">
                      Visible uniquement pendant les horaires d’ouverture
                    </option>
                  </select>
                </label>
                <p>
                  Les horaires et le fuseau proviennent de la configuration du magasin. Une
                  suspension ou l’absence de programme publié masque toujours la fiche.
                </p>
                <button disabled={busy}>Enregistrer la fiche publique</button>
                <a href={`/discover/stores/${store}`} target="_blank" rel="noreferrer">
                  Consulter la fiche publique
                </a>
              </>
            ) : (
              <p>Aucun magasin disponible.</p>
            )}
          </form>
        </>
      )}
    </section>
  );
}
