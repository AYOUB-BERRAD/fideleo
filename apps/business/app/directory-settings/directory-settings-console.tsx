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
type Place = 'load' | 'tenant' | 'store';
interface Feedback {
  place: Place;
  failed: boolean;
  text: string;
}
/** Champs que l'API exige, dans l'ordre de l'écran. */
const requiredFields = [
  ['city', 'Ville'],
  ['address', 'Adresse publique'],
  ['benefits', 'Avantages présentés au public'],
] as const;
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
    [busy, setBusy] = useState(false),
    [feedback, setFeedback] = useState<Feedback | null>(null);
  const generation = useRef(0);
  const base = `/directory-settings/api?tenantId=${encodeURIComponent(tenantId)}`;
  const fail = (place: Place, error: unknown, fallback: string) =>
    setFeedback({ place, failed: true, text: error instanceof Error ? error.message : fallback });
  function choose(id: string, settings = data) {
    setStore(id);
    const value = settings?.stores.find((s) => s.id === id)?.publication ?? empty;
    setDraft(value);
    setLatitude(value.latitude === null ? '' : String(value.latitude));
    setLongitude(value.longitude === null ? '' : String(value.longitude));
  }
  async function load(selected = store, saved: Feedback | null = null) {
    const current = ++generation.current;
    setBusy(true);
    setFeedback(saved);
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
      if (current === generation.current) fail('load', e, 'Configuration indisponible.');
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
    setFeedback(null);
    const selected = data.stores.find((s) => s.id === store);
    try {
      const missing = requiredFields
        .filter(([key]) => !draft[key].trim())
        .map(([, label]) => label);
      if (kind === 'store' && missing.length > 0)
        throw new Error(`Champs à remplir : ${missing.join(', ')}.`);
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
      const text =
        kind === 'tenant'
          ? tenantPublished
            ? 'Enseigne autorisée. Il reste à autoriser et enregistrer la fiche du magasin ci-dessous, si ce n’est pas déjà fait.'
            : 'Enregistré : l’enseigne et ses magasins sont masqués.'
          : !draft.published
            ? 'Fiche enregistrée. Le magasin n’est pas publié : cochez l’autorisation pour le rendre visible.'
            : data.published
              ? 'Fiche enregistrée, publication autorisée.'
              : 'Fiche enregistrée, mais l’enseigne n’est pas encore autorisée : cochez son autorisation en haut de page et enregistrez-la.';
      await load(store, { place: kind, failed: false, text });
    } catch (e) {
      if (current === generation.current) fail(kind, e, 'Enregistrement indisponible.');
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  // Près du bouton utilisé (FID-96) ; en haut si le formulaire a été retiré.
  const notice = (place: Place) =>
    feedback && (data ? feedback.place === place : place === 'load') ? (
      <p
        className={feedback.failed ? 'form-notice form-notice--error' : 'form-notice'}
        role={feedback.failed ? 'alert' : 'status'}
      >
        {feedback.text}
      </p>
    ) : null;
  return (
    <section aria-label="Publication dans l’annuaire">
      <p>
        Seules les informations choisies ci-dessous deviennent publiques. L’enseigne et chaque
        magasin doivent autoriser leur publication.
      </p>
      {busy && <p role="status">Chargement…</p>}
      {notice('load')}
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
            {notice('tenant')}
          </form>
          <hr />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save('store');
            }}
            className="stacked-form"
            noValidate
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
                {notice('store')}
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
