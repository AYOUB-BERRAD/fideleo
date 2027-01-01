'use client';
import type {
  Customer360Detail,
  Customer360List,
  Customer360Timeline,
  CustomerNote,
  CustomerNotePage,
} from '@fideleo/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { VisitCorrections } from './visit-corrections';

async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  if (!response.ok)
    throw new Error(
      response.status === 403
        ? 'Accès interdit pour votre rôle ou votre périmètre.'
        : response.status === 404
          ? 'Adhésion introuvable.'
          : response.status === 409
            ? 'Cette note a changé. Rechargez les notes avant de réessayer.'
            : `Erreur ${response.status}. Votre saisie est conservée ; réessayez.`,
    );
  return response.json() as Promise<T>;
}
const failure = (error: unknown) =>
  error instanceof Error ? error.message : 'Connexion indisponible. Réessayez.';
const date = (value: string) => new Date(value).toLocaleString('fr-FR');
function Freshness({ value }: { value: Customer360Detail['freshness'] }) {
  return (
    <p className="customer-freshness" role={value.status === 'STALE' ? 'status' : undefined}>
      {value.status === 'STALE'
        ? 'Projection en retard'
        : value.status === 'UNAVAILABLE'
          ? 'Données indisponibles'
          : 'Données courantes'}{' '}
      · Au {date(value.asOf)}
      {value.sourceAsOf && value.sourceAsOf !== value.asOf
        ? ` · Source au ${date(value.sourceAsOf)}`
        : value.status === 'STALE' && value.sourceAsOf === null
          ? ' · Horodatage source non confirmé'
          : ''}
    </p>
  );
}

const membershipLabels: Record<string, string> = {
  ACTIVE: 'Active',
  SUSPENDED: 'Suspendue',
  CLOSED: 'Fermée',
};

export function CustomersConsole({
  tenantId,
  initialMembershipId,
}: {
  tenantId: string;
  initialMembershipId?: string;
}) {
  const [selected, setSelected] = useState(initialMembershipId ?? null);
  const [list, setList] = useState<Customer360List | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  async function load(cursor?: string) {
    const current = ++generation.current;
    setBusy(true);
    setError('');
    setList(null);
    try {
      const next = await read<Customer360List>(
        `/customers/api/search?tenantId=${encodeURIComponent(tenantId)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            limit: 20,
            ...(search.trim() ? { search: search.trim() } : {}),
            ...(status ? { status } : {}),
            ...(cursor ? { cursor } : {}),
          }),
        },
      );
      if (current === generation.current) setList(next);
    } catch (cause) {
      if (current === generation.current) {
        setError(failure(cause));
        setList(null);
      }
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [tenantId]);
  if (selected)
    return (
      <CustomerDetail
        key={`${tenantId}:${selected}`}
        tenantId={tenantId}
        membershipId={selected}
        onBack={() => {
          setSelected(null);
          void load();
        }}
      />
    );
  return (
    <section className="customer-console" aria-label="Liste des clients" aria-busy={busy}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void load();
        }}
        className="console-filters"
      >
        <label>
          Recherche exacte{' '}
          {list?.access === 'MINIMAL'
            ? 'par identifiant d’adhésion'
            : 'par email ou identifiant d’adhésion'}
          <input
            id="customer-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            maxLength={254}
          />
        </label>
        <label>
          Statut
          <select id="customer-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Tous</option>
            <option value="ACTIVE">Active</option>
            <option value="SUSPENDED">Suspendue</option>
            <option value="CLOSED">Fermée</option>
          </select>
        </label>
        <button disabled={busy} type="submit">
          Rechercher
        </button>
      </form>
      {busy ? <p role="status">Chargement des clients…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {list ? (
        <>
          <p>
            Liste au {date(list.asOf)} · {list.access === 'MINIMAL' ? 'Profil minimal' : 'Vue CRM'}
          </p>
          {list.items.length === 0 ? (
            <p>Aucun client ne correspond à votre recherche.</p>
          ) : (
            <table>
              <caption>Adhésions de votre enseigne</caption>
              <thead>
                <tr>
                  <th scope="col">Client</th>
                  <th scope="col">Statut</th>
                  <th scope="col">Fiche</th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((item) => (
                  <tr key={item.membershipId}>
                    <td>{item.verifiedEmail ?? item.membershipId}</td>
                    <td>
                      {item.customerStatus === 'CLOSED'
                        ? 'Compte fermé'
                        : (membershipLabels[item.status] ?? item.status)}
                    </td>
                    <td>
                      <button onClick={() => setSelected(item.membershipId)}>
                        Consulter{' '}
                        <span className="sr-only">{item.verifiedEmail ?? item.membershipId}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {list.nextCursor ? (
            <button disabled={busy} onClick={() => void load(list.nextCursor!)}>
              Page suivante
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

const timelineLabel: Record<Customer360Timeline['items'][number]['kind'], string> = {
  MEMBERSHIP_JOINED: 'Adhésion',
  LOYALTY_CREDIT: 'Gain de fidélité',
  LOYALTY_DEBIT: 'Débit de fidélité',
  CONSENT_GRANTED: 'Consentement accordé',
  CONSENT_DENIED: 'Consentement refusé',
  TIER_ASSIGNED: 'Niveau attribué',
  REWARD_GRANTED: 'Récompense attribuée',
};
const riskLabel = {
  UNKNOWN: 'Pas encore assez d’historique',
  LOW: 'Faible',
  MEDIUM: 'Moyen',
  HIGH: 'Élevé',
} as const;
const visitCount = (value: number) => `${value} passage${value > 1 ? 's' : ''}`;

/** Risque de départ H1 (FID-60, ADR-010) : le niveau, puis les faits qui l'expliquent. */
function DepartureRisk({ risk }: { risk: NonNullable<Customer360Detail['departureRisk']> }) {
  const { factors } = risk;
  return (
    <section>
      <h3>Risque de départ</h3>
      <p>
        <strong>{riskLabel[risk.level]}</strong>
        {risk.score === null ? null : ` · repère ${risk.score} sur 100`}
      </p>
      <ul>
        <li>
          {factors.daysSinceLastVisit === null
            ? 'Aucun passage'
            : factors.daysSinceLastVisit === 0
              ? 'Dernier passage il y a moins d’un jour'
              : `Dernier passage il y a ${factors.daysSinceLastVisit} jour${factors.daysSinceLastVisit > 1 ? 's' : ''}`}
        </li>
        <li>
          {visitCount(factors.visitsLast30Days)} sur les 30 derniers jours,{' '}
          {factors.visitsPrevious30Days} sur les 30 jours d’avant
        </li>
        {risk.level === 'UNKNOWN' ? (
          <li>
            Il faut au moins 60 jours d’adhésion et 3 passages : ce client en est à{' '}
            {factors.memberDays} jour{factors.memberDays > 1 ? 's' : ''} et{' '}
            {visitCount(factors.totalVisits)}.
          </li>
        ) : null}
      </ul>
      <p className="customer-freshness">
        Calculé au {date(risk.asOf)}. C’est un repère tiré des passages, pas une probabilité : un
        client en voyage peut paraître à risque.
      </p>
    </section>
  );
}

function CustomerDetail({
  tenantId,
  membershipId,
  onBack,
}: {
  tenantId: string;
  membershipId: string;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<Customer360Detail | null>(null);
  const [canRequestExport, setCanRequestExport] = useState(false);
  const [timeline, setTimeline] = useState<Customer360Timeline | null>(null);
  const [notes, setNotes] = useState<CustomerNotePage | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const refreshing = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const base = `/customers/api/${encodeURIComponent(membershipId)}`;
  const query = `tenantId=${encodeURIComponent(tenantId)}`;
  useEffect(() => {
    let active = true;
    setDetail(null);
    setCanRequestExport(false);
    setTimeline(null);
    setNotes(null);
    setError('');
    setBusy(true);
    // Après une annulation, le résultat reste lu là où il s'affiche.
    if (!refreshing.current) heading.current?.focus();
    refreshing.current = false;
    void (async () => {
      try {
        const result = await read<Customer360Detail>(`${base}/customer-360?${query}`);
        if (!active) return;
        setDetail(result);
        setCanRequestExport(result.access === 'CRM');
        if (result.access === 'MINIMAL') {
          void read(`/audit/api/policy?tenantId=${encodeURIComponent(tenantId)}`)
            .then(() => {
              if (active) setCanRequestExport(true);
            })
            .catch(() => {
              if (active) setCanRequestExport(false);
            });
        }
        if (result.access === 'CRM') {
          const [events, comments] = await Promise.all([
            read<Customer360Timeline>(`${base}/timeline?${query}`),
            read<CustomerNotePage>(`${base}/notes?${query}`),
          ]);
          if (active) {
            setTimeline(events);
            setNotes(comments);
          }
        }
      } catch (cause) {
        if (active) setError(failure(cause));
      } finally {
        if (active) setBusy(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [base, query, reload]);
  async function more(kind: 'timeline' | 'notes', cursor: string) {
    setBusy(true);
    setError('');
    try {
      if (kind === 'timeline') {
        const page = await read<Customer360Timeline>(
          `${base}/timeline?${query}&cursor=${encodeURIComponent(cursor)}`,
        );
        setTimeline((previous) => ({
          ...page,
          items: [...(previous?.items ?? []), ...page.items],
        }));
      } else {
        const page = await read<CustomerNotePage>(
          `${base}/notes?${query}&cursor=${encodeURIComponent(cursor)}`,
        );
        setNotes((previous) => ({ ...page, items: [...(previous?.items ?? []), ...page.items] }));
      }
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="customer-console" aria-label="Fiche client" aria-busy={busy}>
      <button onClick={onBack}>Retour aux clients</button>
      <button disabled={busy} onClick={() => setReload((value) => value + 1)}>
        Actualiser la fiche
      </button>
      <h2 ref={heading} tabIndex={-1}>
        Fiche client
      </h2>
      {busy ? <p role="status">Chargement de la fiche…</p> : null}
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button onClick={() => setReload((value) => value + 1)}>Recharger la fiche</button>
        </>
      ) : null}
      <VisitCorrections
        tenantId={tenantId}
        membershipId={membershipId}
        onCorrected={() => {
          refreshing.current = true;
          setReload((value) => value + 1);
        }}
      />
      {detail ? (
        <>
          <section>
            <h3>Profil</h3>
            <p>{detail.profile.verifiedEmail ?? detail.profile.membershipId}</p>
            {canRequestExport && (
              <a
                href={`/audit?tenantId=${encodeURIComponent(tenantId)}&membershipId=${encodeURIComponent(membershipId)}`}
              >
                Préparer un export minimal
              </a>
            )}
            <p>
              Adhésion : {detail.profile.status} · Compte : {detail.profile.customerStatus}
            </p>
            <Freshness value={detail.freshness} />
          </section>
          {detail.access === 'MINIMAL' ? (
            <p>Profil minimal pour les opérations.</p>
          ) : (
            <>
              <section>
                <h3>Fidélité</h3>
                {detail.loyalty ? (
                  <>
                    <dl>
                      <dt>Solde</dt>
                      <dd>
                        {detail.loyalty.balance} {detail.loyalty.unit}
                      </dd>
                      <dt>Disponible</dt>
                      <dd>{detail.loyalty.available}</dd>
                      <dt>Réservé</dt>
                      <dd>{detail.loyalty.activeHolds}</dd>
                      <dt>Dette</dt>
                      <dd>{detail.loyalty.debt}</dd>
                    </dl>
                    <Freshness value={detail.loyalty.freshness} />
                  </>
                ) : (
                  <p>Aucun compte de fidélité.</p>
                )}
              </section>
              {detail.departureRisk ? <DepartureRisk risk={detail.departureRisk} /> : null}
              <section>
                <h3>Engagement</h3>
                {detail.engagement ? (
                  <>
                    <Freshness value={detail.engagement.freshness} />
                    <p>Niveau : {detail.engagement.tier?.name ?? 'Aucun'}</p>
                    {detail.engagement.tier?.nextName ? (
                      <p>
                        Prochain niveau : {detail.engagement.tier.nextName} ·{' '}
                        {detail.engagement.tier.unitsToNext} unités restantes
                      </p>
                    ) : null}
                    <h4>Historique des niveaux</h4>
                    {detail.engagement.tier?.history.length ? (
                      <ol>
                        {detail.engagement.tier.history.map((item) => (
                          <li key={item.id}>
                            {item.name} · depuis le {date(item.startsAt)}
                            {item.endsAt
                              ? ` · jusqu’au ${date(item.endsAt)}`
                              : detail.engagement!.freshness.status === 'CURRENT'
                                ? ' · en cours'
                                : ' · état actuel à confirmer'}
                            {' · '}
                            {item.qualifyingUnits} unités qualifiantes
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p>Aucune attribution de niveau.</p>
                    )}
                    {detail.engagement.tier?.historyTruncated ? (
                      <p>Les 20 dernières attributions sont affichées.</p>
                    ) : null}
                    <h4>Challenges</h4>
                    {detail.engagement.challenges.length ? (
                      <ul>
                        {detail.engagement.challenges.map((item) => (
                          <li key={item.id}>
                            {item.name} : {item.progress} / {item.target}
                            {item.disqualifiedAt
                              ? ' · Disqualifié'
                              : item.completedAt
                                ? ' · Terminé'
                                : ''}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>Aucun challenge.</p>
                    )}
                    <h4>Streaks</h4>
                    {detail.engagement.streaks.length ? (
                      <ul>
                        {detail.engagement.streaks.map((item) => (
                          <li key={item.id}>
                            {item.name} : {item.consecutiveSuccesses} / {item.targetPeriods} ·{' '}
                            {item.timezone}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>Aucun streak.</p>
                    )}
                  </>
                ) : null}
              </section>
              <section>
                <h3>Consentement email</h3>
                <p>
                  {detail.consent?.decision === 'GRANTED'
                    ? 'Accordé'
                    : detail.consent?.decision === 'DENIED'
                      ? 'Refusé'
                      : 'Aucune décision'}
                </p>
                {detail.consent ? <Freshness value={detail.consent.freshness} /> : null}
              </section>
              <section>
                <h3>Historique</h3>
                {timeline ? (
                  <>
                    <p>
                      Historique au {date(timeline.asOf)} · Adhésion, mouvements de fidélité,
                      consentements et attributions de récompenses.
                    </p>
                    <ol>
                      {timeline.items.map((item) => (
                        <li key={item.id}>
                          {date(item.occurredAt)} — {timelineLabel[item.kind]}
                          {item.quantity !== null ? ` (${item.quantity})` : ''}
                        </li>
                      ))}
                    </ol>
                    {timeline.items.length === 0 ? <p>Aucun événement.</p> : null}
                    {timeline.nextCursor ? (
                      <button
                        disabled={busy}
                        onClick={() => void more('timeline', timeline.nextCursor!)}
                      >
                        Événements suivants
                      </button>
                    ) : null}
                  </>
                ) : null}
              </section>
              <section>
                <h3>Notes de l’équipe</h3>
                {notes ? <p>Notes lues au {date(notes.asOf)}</p> : null}
                {detail.profile.customerStatus === 'CLOSED' ? (
                  <p>Les notes sont masquées pour ce compte fermé.</p>
                ) : (
                  <>
                    {notes?.items.length === 0 ? <p>Aucune note.</p> : null}
                    {notes?.items.map((item) => (
                      <NoteForm
                        key={item.id}
                        note={item}
                        endpoint={`${base}/notes/${item.id}?${query}`}
                        onSaved={(updated) =>
                          setNotes((previous) =>
                            previous
                              ? {
                                  ...previous,
                                  items: previous.items.map((old) =>
                                    old.id === updated.id ? updated : old,
                                  ),
                                }
                              : previous,
                          )
                        }
                      />
                    ))}
                    {notes?.nextCursor ? (
                      <button disabled={busy} onClick={() => void more('notes', notes.nextCursor!)}>
                        Notes suivantes
                      </button>
                    ) : null}
                    <NoteForm
                      endpoint={`${base}/notes?${query}`}
                      onSaved={(created) =>
                        setNotes((previous) => ({
                          items: [created, ...(previous?.items ?? [])],
                          nextCursor: previous?.nextCursor ?? null,
                          asOf: new Date().toISOString(),
                        }))
                      }
                    />
                  </>
                )}
              </section>
            </>
          )}
        </>
      ) : null}
    </section>
  );
}

function NoteForm({
  note,
  endpoint,
  onSaved,
}: {
  note?: CustomerNote;
  endpoint: string;
  onSaved: (note: CustomerNote) => void;
}) {
  const [body, setBody] = useState(note?.body ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const pending = useRef(false);
  const field = `note-${note?.id ?? 'new'}`;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const value = await read<CustomerNote>(endpoint, {
        method: note ? 'PATCH' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body, ...(note ? { expectedRevision: note.revision } : {}) }),
      });
      onSaved(value);
      if (!note) setBody('');
      setSaved(true);
    } catch (cause) {
      setError(failure(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="customer-note">
      {note ? <p>Modifiée le {date(note.updatedAt)}</p> : null}
      <label htmlFor={field}>{note ? 'Modifier la note' : 'Nouvelle note'}</label>
      <textarea
        id={field}
        value={body}
        onChange={(event) => {
          setBody(event.target.value);
          setSaved(false);
        }}
        required
        maxLength={2000}
        aria-invalid={!!error}
        aria-describedby={error ? `${field}-error` : undefined}
      />
      {error ? (
        <p id={`${field}-error`} role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={busy || !body.trim()}>
        {busy ? 'Enregistrement…' : note ? 'Enregistrer la modification' : 'Ajouter la note'}
      </button>
      {saved ? <p role="status">Note enregistrée.</p> : null}
    </form>
  );
}
