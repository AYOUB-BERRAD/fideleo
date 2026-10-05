'use client';
import { useEffect, useRef, useState } from 'react';
import type {
  Segment,
  SegmentCapabilities,
  SegmentDefinition,
  SegmentList,
  SegmentPreview,
  SegmentRule,
} from '@fideleo/contracts';
class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new RequestError(response.status, String(error.code ?? ''));
  }
  return response.json() as Promise<T>;
}
function message(error: unknown) {
  if (error instanceof RequestError) {
    if (error.status === 403)
      return 'Accès interdit pour votre rôle ou votre périmètre. Rechargez vos accès.';
    if (error.code === 'SEGMENT_PREVIEW_CHANGED')
      return 'Les résultats ont changé. Relancez la prévisualisation.';
    if (error.status === 412)
      return 'Une autre personne a modifié ce segment. Votre saisie est conservée ; rechargez la version avant de réessayer.';
    if (error.status === 409) return 'Ce nom de segment existe déjà. Choisissez un autre nom.';
    if (error.status === 404) return 'Segment introuvable ou devenu inaccessible.';
    if (error.status === 422)
      return 'Vérifiez les critères, dates, fenêtres et magasins sélectionnés.';
    if (error.status === 503)
      return 'Prévisualisation indisponible. Réessayez avec un périmètre plus précis.';
  }
  return 'Connexion indisponible. Votre saisie est conservée ; réessayez.';
}
const empty: SegmentDefinition = { version: 1, storeIds: null, rules: [] };
const date = (value: string) => new Date(value).toLocaleString('fr-FR');
export function SegmentsConsole({ tenantId }: { tenantId: string }) {
  const [cap, setCap] = useState<SegmentCapabilities | null>(null),
    [list, setList] = useState<SegmentList | null>(null);
  const [definition, setDefinition] = useState<SegmentDefinition>(empty),
    [name, setName] = useState('');
  const [selected, setSelected] = useState<Segment | null>(null),
    [preview, setPreview] = useState<SegmentPreview | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const generation = useRef(0);
  const base = `/segments/api`,
    tenant = `tenantId=${encodeURIComponent(tenantId)}`;
  const url = (suffix = '') => `${base}${suffix}?${tenant}`;
  function invalidate() {
    generation.current++;
    setPreview(null);
    setError('');
    setNotice('');
    setBusy(false);
  }
  function change(next: SegmentDefinition) {
    invalidate();
    setDefinition(next);
  }
  function rule(field: SegmentRule['field'], value: SegmentRule | null) {
    change({
      ...definition,
      rules: [
        ...definition.rules.filter((item) => item.field !== field),
        ...(value ? [value] : []),
      ],
    });
  }
  async function perform(action: () => Promise<void>) {
    const current = ++generation.current;
    setBusy(true);
    setError('');
    setNotice('');
    setPreview(null);
    // Async actions return their writes through apply(), ignoring responses from old criteria/tenant.
    try {
      await action();
    } catch (cause) {
      if (current === generation.current) {
        setError(message(cause));
        if (cause instanceof RequestError && [401, 403, 404].includes(cause.status)) {
          setCap(null);
          setList(null);
          setSelected(null);
          setDefinition(empty);
          setName('');
        }
      }
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  const current = () => generation.current;
  function apply(token: number, write: () => void) {
    if (token === generation.current) write();
  }
  async function reload() {
    await perform(async () => {
      const token = current();
      const [access, segments] = await Promise.all([
        read<SegmentCapabilities>(url('/capabilities')),
        read<SegmentList>(url()),
      ]);
      apply(token, () => {
        setCap(access);
        setList(segments);
        setSelected(null);
        setDefinition({
          ...empty,
          storeIds: access.allStores ? null : access.stores.map((store) => store.id).slice(0, 50),
        });
      });
    });
  }
  useEffect(() => {
    void reload();
    return () => {
      generation.current++;
    };
  }, [tenantId]);
  async function load(id: string) {
    await perform(async () => {
      const token = current(),
        value = await read<Segment>(url('/' + id));
      apply(token, () => {
        setSelected(value);
        setName(value.name);
        setDefinition(value.definition);
      });
    });
  }
  async function evaluate(cursor?: string) {
    await perform(async () => {
      const token = current();
      const value = await read<SegmentPreview>(url('/preview'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ definition, limit: 20, ...(cursor ? { cursor } : {}) }),
      });
      apply(token, () => setPreview(value));
    });
  }
  async function save() {
    await perform(async () => {
      const token = current();
      const value = await read<Segment>(url(selected ? '/' + selected.id : ''), {
        method: selected ? 'PUT' : 'POST',
        headers: {
          'content-type': 'application/json',
          ...(selected ? { 'if-match': `"${selected.version}"` } : {}),
        },
        body: JSON.stringify({ name, definition }),
      });
      apply(token, () => {
        setSelected(value);
        setName(value.name);
        setNotice(`Segment enregistré · version ${value.version}`);
        setList((old) =>
          old
            ? { ...old, items: [value, ...old.items.filter((item) => item.id !== value.id)] }
            : null,
        );
      });
    });
  }
  const status = definition.rules.find((r) => r.field === 'status');
  const joined = definition.rules.find((r) => r.field === 'joinedAt');
  const recency = definition.rules.find((r) => r.field === 'recency');
  const frequency = definition.rules.find((r) => r.field === 'frequency');
  const tier = definition.rules.find((r) => r.field === 'tier');
  const consent = definition.rules.find((r) => r.field === 'consent');
  return (
    <section className="segments-console" aria-label="Segments clients" aria-busy={busy}>
      {busy ? <p role="status">Chargement…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {!cap ? (
        <button onClick={() => void reload()} disabled={busy}>
          Recharger les accès
        </button>
      ) : (
        <>
          <div className="segment-heading">
            <div>
              <h2>Construire un segment</h2>
              <p>Les critères se cumulent. La prévisualisation n’envoie aucun message.</p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                invalidate();
                setSelected(null);
                setName('');
                setDefinition({
                  ...empty,
                  storeIds: cap.allStores ? null : cap.stores.map((s) => s.id).slice(0, 50),
                });
              }}
            >
              Nouveau segment
            </button>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void evaluate();
            }}
          >
            <fieldset className="segment-panel">
              <legend>Périmètre</legend>
              {cap.allStores ? (
                <label>
                  <input
                    type="checkbox"
                    checked={definition.storeIds === null}
                    onChange={(event) =>
                      change({ ...definition, storeIds: event.target.checked ? null : [] })
                    }
                  />
                  Toute l’enseigne
                </label>
              ) : null}
              {definition.storeIds !== null ? (
                <div className="segment-stores">
                  {cap.stores.map((store) => (
                    <label key={store.id}>
                      <input
                        type="checkbox"
                        checked={definition.storeIds?.includes(store.id) ?? false}
                        onChange={(event) =>
                          change({
                            ...definition,
                            storeIds: event.target.checked
                              ? [...(definition.storeIds ?? []), store.id]
                              : (definition.storeIds ?? []).filter((id) => id !== store.id),
                          })
                        }
                      />
                      {store.name}
                    </label>
                  ))}
                </div>
              ) : null}
              <p>
                Dans les magasins sélectionnés : clients ayant une activité qualifiante sur les 365
                derniers jours. Les fenêtres ci-dessous restent indépendantes.
              </p>
            </fieldset>
            <fieldset className="segment-panel">
              <legend>Adhésion</legend>
              <div className="segment-fields">
                <fieldset>
                  <legend>Statuts d’adhésion</legend>
                  {(['ACTIVE', 'SUSPENDED', 'CLOSED'] as const).map((value) => (
                    <label key={value}>
                      <input
                        type="checkbox"
                        checked={!status || status.values.includes(value)}
                        onChange={(event) => {
                          const values =
                            status?.values ?? (['ACTIVE', 'SUSPENDED', 'CLOSED'] as const);
                          const next = event.target.checked
                            ? [...values, value]
                            : values.filter((item) => item !== value);
                          rule(
                            'status',
                            next.length === 3 ? null : { field: 'status', values: next },
                          );
                        }}
                      />
                      {{ ACTIVE: 'Active', SUSPENDED: 'Suspendue', CLOSED: 'Fermée' }[value]}
                    </label>
                  ))}
                </fieldset>
                <label>
                  <input
                    type="checkbox"
                    checked={Boolean(joined)}
                    onChange={(event) =>
                      rule(
                        'joinedAt',
                        event.target.checked
                          ? {
                              field: 'joinedAt',
                              from: '2020-01-01T00:00:00.000Z',
                              to: new Date().toISOString(),
                            }
                          : null,
                      )
                    }
                  />
                  Filtrer la date d’adhésion
                </label>
                {joined ? (
                  <>
                    <label>
                      Adhésion depuis (UTC)
                      <input
                        type="datetime-local"
                        required
                        value={joined.from ? new Date(joined.from).toISOString().slice(0, 16) : ''}
                        onChange={(event) =>
                          rule('joinedAt', {
                            ...joined,
                            from: event.target.value ? event.target.value + ':00.000Z' : '',
                          })
                        }
                      />
                    </label>
                    <label>
                      Adhésion jusqu’au (UTC)
                      <input
                        type="datetime-local"
                        required
                        value={joined.to ? new Date(joined.to).toISOString().slice(0, 16) : ''}
                        onChange={(event) =>
                          rule('joinedAt', {
                            ...joined,
                            to: event.target.value ? event.target.value + ':00.000Z' : '',
                          })
                        }
                      />
                    </label>
                  </>
                ) : null}
              </div>
            </fieldset>
            <fieldset className="segment-panel">
              <legend>Activité dans le périmètre</legend>
              <div className="segment-fields">
                <label>
                  Récence
                  <select
                    value={recency?.mode ?? ''}
                    onChange={(event) =>
                      rule(
                        'recency',
                        event.target.value
                          ? {
                              field: 'recency',
                              mode: event.target.value as 'WITHIN' | 'NOT_WITHIN',
                              days: recency?.days ?? 30,
                            }
                          : null,
                      )
                    }
                  >
                    <option value="">Sans filtre de récence</option>
                    <option value="WITHIN">Au moins une activité récente</option>
                    <option value="NOT_WITHIN">Aucune activité récente</option>
                  </select>
                </label>
                {recency ? (
                  <label>
                    Fenêtre de récence (jours)
                    <input
                      type="number"
                      min={1}
                      max={3650}
                      required
                      value={recency.days}
                      onChange={(event) =>
                        rule('recency', { ...recency, days: Number(event.target.value) })
                      }
                    />
                  </label>
                ) : null}
                <label>
                  <input
                    type="checkbox"
                    checked={Boolean(frequency)}
                    onChange={(event) =>
                      rule(
                        'frequency',
                        event.target.checked
                          ? { field: 'frequency', days: 30, min: 0, max: 5 }
                          : null,
                      )
                    }
                  />
                  Filtrer la fréquence
                </label>
                {frequency ? (
                  <>
                    <label>
                      Fenêtre de fréquence (jours)
                      <input
                        type="number"
                        min={1}
                        max={3650}
                        required
                        value={frequency.days}
                        onChange={(event) =>
                          rule('frequency', { ...frequency, days: Number(event.target.value) })
                        }
                      />
                    </label>
                    <label>
                      Nombre minimum
                      <input
                        type="number"
                        min={0}
                        max={1000000}
                        required
                        value={frequency.min}
                        onChange={(event) =>
                          rule('frequency', { ...frequency, min: Number(event.target.value) })
                        }
                      />
                    </label>
                    <label>
                      Nombre maximum
                      <input
                        type="number"
                        min={0}
                        max={1000000}
                        required
                        value={frequency.max}
                        onChange={(event) =>
                          rule('frequency', { ...frequency, max: Number(event.target.value) })
                        }
                      />
                    </label>
                  </>
                ) : null}
              </div>
              <p>
                Une activité partiellement corrigée compte une fois ; une activité entièrement
                annulée ne compte plus.
              </p>
            </fieldset>
            {cap.canFilterTenantFacts ? (
              <fieldset className="segment-panel">
                <legend>Critères à l’échelle de l’enseigne</legend>
                <div className="segment-fields">
                  <label>
                    Niveau de fidélité
                    <select
                      value={tier ? (tier.tierDefinitionId ?? 'NONE') : ''}
                      onChange={(event) =>
                        rule(
                          'tier',
                          event.target.value
                            ? {
                                field: 'tier',
                                tierDefinitionId:
                                  event.target.value === 'NONE' ? null : event.target.value,
                              }
                            : null,
                        )
                      }
                    >
                      <option value="">Tous les niveaux</option>
                      <option value="NONE">Sans niveau dans le programme courant</option>
                      {tier?.tierDefinitionId &&
                      !cap.tierDefinitions.some((item) => item.id === tier.tierDefinitionId) ? (
                        <option value={tier.tierDefinitionId}>
                          Niveau absent du catalogue courant
                        </option>
                      ) : null}
                      {cap.tierDefinitions.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <fieldset>
                    <legend>Consentement email</legend>
                    {(['GRANTED', 'DENIED', 'UNSET'] as const).map((value) => (
                      <label key={value}>
                        <input
                          type="checkbox"
                          checked={!consent || consent.values.includes(value)}
                          onChange={(event) => {
                            const values =
                              consent?.values ?? (['GRANTED', 'DENIED', 'UNSET'] as const);
                            const next = event.target.checked
                              ? [...values, value]
                              : values.filter((item) => item !== value);
                            rule(
                              'consent',
                              next.length === 3 ? null : { field: 'consent', values: next },
                            );
                          }}
                        />
                        {{ GRANTED: 'Accordé', DENIED: 'Refusé', UNSET: 'Aucune décision' }[value]}
                      </label>
                    ))}
                  </fieldset>
                </div>
                <p>
                  Le niveau et le consentement concernent l’enseigne. Ils ne constituent pas une
                  autorisation d’envoi.
                </p>
              </fieldset>
            ) : null}
            <div className="segment-actions">
              <button type="submit" disabled={busy}>
                Prévisualiser
              </button>
              <label>
                Nom du segment
                <input
                  value={name}
                  maxLength={80}
                  onChange={(event) => {
                    invalidate();
                    setName(event.target.value);
                  }}
                />
              </label>
              <button type="button" disabled={busy || !name.trim()} onClick={() => void save()}>
                {selected ? 'Enregistrer une nouvelle version' : 'Enregistrer le segment'}
              </button>
              {selected && cap?.access !== 'AGGREGATE' && (
                <a
                  href={`/audit?tenantId=${encodeURIComponent(tenantId)}&segmentId=${selected.id}&segmentVersion=${selected.version}`}
                >
                  Exporter la version {selected.version} enregistrée
                </a>
              )}
              {selected ? (
                <button type="button" disabled={busy} onClick={() => void load(selected.id)}>
                  Recharger la version {selected.version}
                </button>
              ) : null}
            </div>
          </form>
          {preview ? (
            <section className="segment-panel" aria-label="Prévisualisation">
              <h2>
                {preview.total === null
                  ? 'Estimation indisponible'
                  : `${preview.total} membre${preview.total === 1 ? '' : 's'} correspondant${preview.total === 1 ? '' : 's'}`}
              </h2>
              <p>
                {preview.freshness.status === 'UNAVAILABLE'
                  ? 'Programme indisponible'
                  : preview.freshness.status === 'STALE'
                    ? 'Projection en retard'
                    : 'Calcul vérifié'}{' '}
                · Au {date(preview.freshness.asOf)}
              </p>
              <p>
                Fenêtres d’activité arrêtées au {date(preview.windowAsOf)}. Les accès, statuts et
                consentements sont vérifiés à chaque page.
              </p>
              {preview.freshness.sourceAsOf &&
              preview.freshness.sourceAsOf !== preview.freshness.asOf ? (
                <p>Source au {date(preview.freshness.sourceAsOf)}</p>
              ) : null}
              {preview.access === 'AGGREGATE' ? (
                <p>Vue agrégée : aucune donnée individuelle n’est affichée.</p>
              ) : preview.total === 0 ? (
                <p>Aucun membre ne correspond. Ce segment peut être enregistré.</p>
              ) : (
                <ul>
                  {preview.items.map((item) => (
                    <li key={item.membershipId}>
                      Adhésion {item.membershipId} ·{' '}
                      {item.status === 'ACTIVE'
                        ? 'Active'
                        : item.status === 'SUSPENDED'
                          ? 'Suspendue'
                          : 'Fermée'}{' '}
                      · depuis le {date(item.joinedAt)}
                      {item.customerStatus === 'CLOSED' ? ' · Compte fermé' : ''}
                      {preview.access === 'CRM' ? (
                        <>
                          {' '}
                          ·{' '}
                          <a
                            href={`/customers?tenantId=${encodeURIComponent(tenantId)}&membershipId=${item.membershipId}`}
                          >
                            Consulter la fiche
                          </a>
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {preview.nextCursor ? (
                <button
                  disabled={busy}
                  onClick={() => void evaluate(preview.nextCursor ?? undefined)}
                >
                  Page suivante des membres
                </button>
              ) : null}
            </section>
          ) : null}
          <section className="segment-panel" aria-label="Segments enregistrés">
            <h2>Segments enregistrés</h2>
            {!list?.items.length ? (
              <p>Aucun segment visible dans votre périmètre.</p>
            ) : (
              <ul>
                {list.items.map((item) => (
                  <li key={item.id}>
                    <button disabled={busy} onClick={() => void load(item.id)}>
                      {item.name}
                    </button>{' '}
                    · Version {item.version} · {date(item.updatedAt)}
                  </li>
                ))}
              </ul>
            )}
            {list?.nextCursor ? (
              <button
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    const token = current(),
                      next = await read<SegmentList>(
                        url() + `&cursor=${encodeURIComponent(list.nextCursor ?? '')}`,
                      );
                    apply(token, () => setList(next));
                  })
                }
              >
                Page suivante des segments
              </button>
            ) : null}
          </section>
        </>
      )}
    </section>
  );
}
