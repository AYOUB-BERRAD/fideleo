'use client';

import { colors, spacing, typography } from '@fideleo/design-tokens';
import { EmptyState, Feedback, LoadingState, Surface } from '@fideleo/ui-web';
import { useEffect, useMemo, useState } from 'react';
import { NoBusinessState } from '../components/no-business-state';
import type { OperationContext } from '../operations/operations-console';
import { resultsCsv } from './results-csv';

/** Tableau de bord des résultats mesurés (FID-87, ADR-019). Aucun gain estimé en dirhams. */
export interface BusinessResultsView {
  tenantId: string;
  storeId: string | null;
  from: string;
  to: string;
  timezone: string;
  visits: number;
  activeMembers: number;
  returningMembers: number;
  returnRate: number | null;
  newMembers: number;
  rewardsFulfilled: number;
  daily: Array<{ day: string; visits: number; activeMembers: number }>;
  asOf: string;
}

/** Retour à 30 jours et comparaison des magasins (FID-61, ADR-019 §6). */
export interface BusinessAnalyticsView {
  returnCohort: {
    from: string;
    to: string;
    windowDays: number;
    members: number;
    returned: number;
    rate: number | null;
  };
  stores: Array<{
    storeId: string;
    name: string;
    visits: number;
    activeMembers: number;
    returningMembers: number;
    returnRate: number | null;
    newMembers: number;
    rewardsFulfilled: number;
  }>;
}

interface ResultsInput {
  tenantId: string;
  storeId: string | null;
  from: string;
  to: string;
}

export interface ResultsTransport {
  contexts(): Promise<{ contexts: OperationContext[] }>;
  results(input: ResultsInput): Promise<BusinessResultsView>;
  analytics(input: ResultsInput): Promise<BusinessAnalyticsView>;
}

async function request<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: 'no-store' });
  const payload = (await response.json().catch(() => null)) as (T & { detail?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.detail ?? `Erreur ${response.status}.`);
  return payload;
}

function resultsQuery({ tenantId, storeId, from, to }: ResultsInput): string {
  return new URLSearchParams({
    tenantId,
    from,
    to,
    ...(storeId ? { storeId } : {}),
  }).toString();
}

export const browserResultsTransport: ResultsTransport = {
  contexts: () => request('/caisses/api/contexts'),
  results: (input) => request(`/resultats/api?${resultsQuery(input)}`),
  analytics: (input) => request(`/resultats/api/analytics?${resultsQuery(input)}`),
};

/** Couleur des barres : turquoise de la marque, ajusté pour rester lisible (chroma ≥ 0,1). */
const barColor = '#008C99';
const allStores = 'all';
const presets = [
  { id: '7', label: '7 derniers jours', days: 7 },
  { id: '30', label: '30 derniers jours', days: 30 },
  { id: '90', label: '90 derniers jours', days: 90 },
] as const;

function localToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(new Date());
}

export function shiftDay(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

const number = new Intl.NumberFormat('fr-MA');
const shortDay = new Intl.DateTimeFormat('fr-MA', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

function dayLabel(day: string): string {
  return shortDay.format(new Date(`${day}T00:00:00.000Z`));
}

const percentage = new Intl.NumberFormat('fr-MA', { maximumFractionDigits: 1 });

function rateLabel(rate: number | null | undefined): string {
  return rate === null || rate === undefined ? '—' : `${percentage.format(rate * 100)} %`;
}

function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

const storeColumns = [
  ['Passages', 'visits'],
  ['Clients actifs', 'activeMembers'],
  ['Nouveaux', 'newMembers'],
  ['Récompenses', 'rewardsFulfilled'],
] as const;

const countCell = {
  textAlign: 'end',
  fontVariantNumeric: 'tabular-nums',
  padding: spacing.sm,
} as const;

function StoreComparison({ stores }: { stores: BusinessAnalyticsView['stores'] }) {
  return (
    <Surface>
      <h2 style={{ margin: 0, fontSize: typography.size.headingSmall }}>Comparer les magasins</h2>
      <div
        role="region"
        aria-label="Comparaison des magasins"
        tabIndex={0}
        style={{ overflowX: 'auto', marginBlockStart: spacing.sm }}
      >
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th scope="col" style={{ textAlign: 'start', padding: spacing.sm }}>
                Magasin
              </th>
              {storeColumns.map(([label]) => (
                <th key={label} scope="col" style={{ textAlign: 'end', padding: spacing.sm }}>
                  {label}
                </th>
              ))}
              <th scope="col" style={{ textAlign: 'end', padding: spacing.sm }}>
                Taux de retour
              </th>
            </tr>
          </thead>
          <tbody>
            {stores.map((store) => (
              <tr key={store.storeId}>
                <th scope="row" style={{ textAlign: 'start', padding: spacing.sm }}>
                  {store.name}
                </th>
                {storeColumns.map(([label, key]) => (
                  <td key={label} style={countCell}>
                    {number.format(store[key])}
                  </td>
                ))}
                <td style={countCell}>{rateLabel(store.returnRate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p
        style={{
          marginBlockEnd: 0,
          fontSize: typography.size.caption,
          color: colors.textSecondary,
        }}
      >
        Un client venu dans deux magasins compte dans chacun : n’additionnez pas les lignes.
      </p>
    </Surface>
  );
}

function Tile({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div
      style={{
        border: `1px solid ${colors.border}`,
        borderRadius: 12,
        padding: spacing.lg,
        display: 'grid',
        gap: spacing.xs,
        background: colors.surface,
      }}
    >
      <span style={{ fontSize: typography.size.label, color: colors.textSecondary }}>{label}</span>
      <strong style={{ fontSize: typography.size.display, lineHeight: 1.1 }}>{value}</strong>
      <span style={{ fontSize: typography.size.caption, color: colors.textSecondary }}>
        {detail}
      </span>
    </div>
  );
}

function DailyChart({ daily }: { daily: BusinessResultsView['daily'] }) {
  const max = Math.max(1, ...daily.map((entry) => entry.visits));
  const peak = daily.reduce<(typeof daily)[number] | null>(
    (best, entry) => (entry.visits > (best?.visits ?? 0) ? entry : best),
    null,
  );
  return (
    <figure style={{ margin: 0, display: 'grid', gap: spacing.sm }}>
      <figcaption style={{ fontSize: typography.size.label, color: colors.textSecondary }}>
        Passages par jour
        {peak ? ` · pic le ${dayLabel(peak.day)} (${number.format(peak.visits)})` : ''}
      </figcaption>
      <div
        role="img"
        aria-label={`Passages par jour, de ${dayLabel(daily[0]?.day ?? '')} à ${dayLabel(
          daily.at(-1)?.day ?? '',
        )}. Détail dans le tableau ci-dessous.`}
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: 2,
          height: 160,
          borderBottom: `1px solid ${colors.borderStrong}`,
        }}
      >
        {daily.map((entry) => (
          <div
            key={entry.day}
            title={`${dayLabel(entry.day)} : ${number.format(entry.visits)} passage${
              entry.visits > 1 ? 's' : ''
            }, ${number.format(entry.activeMembers)} client${entry.activeMembers > 1 ? 's' : ''}`}
            style={{
              flex: 1,
              minWidth: 2,
              height: '100%',
              display: 'flex',
              alignItems: 'flex-end',
              cursor: 'default',
            }}
          >
            <div
              style={{
                width: '100%',
                height: `${(entry.visits / max) * 100}%`,
                minHeight: entry.visits > 0 ? 2 : 0,
                background: barColor,
                borderRadius: '4px 4px 0 0',
              }}
            />
          </div>
        ))}
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: typography.size.caption,
          color: colors.textSecondary,
        }}
      >
        <span>{dayLabel(daily[0]?.day ?? '')}</span>
        <span>{dayLabel(daily.at(-1)?.day ?? '')}</span>
      </div>
    </figure>
  );
}

export function ResultsPanel({
  transport = browserResultsTransport,
  today = localToday,
}: {
  transport?: ResultsTransport;
  today?: () => string;
}) {
  const [contexts, setContexts] = useState<OperationContext[] | null>(null);
  const [noBusiness, setNoBusiness] = useState(false);
  const [tenantId, setTenantId] = useState('');
  const [scope, setScope] = useState('');
  const [preset, setPreset] = useState<(typeof presets)[number]['id']>('30');
  const [results, setResults] = useState<BusinessResultsView | null>(null);
  const [analytics, setAnalytics] = useState<BusinessAnalyticsView | null>(null);
  const [analyticsFailed, setAnalyticsFailed] = useState(false);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    transport
      .contexts()
      .then(({ contexts: all }) => {
        const allowed = all.filter((context) =>
          ['OWNER', 'MANAGER', 'ANALYST'].includes(context.role),
        );
        setNoBusiness(all.length === 0);
        setContexts(allowed);
        const first = allowed[0];
        if (first) {
          setTenantId(first.tenantId);
          setScope(first.role === 'OWNER' ? allStores : (first.stores[0]?.storeId ?? ''));
        }
      })
      .catch((error: unknown) => {
        setContexts([]);
        setMessage(error instanceof Error ? error.message : 'Accès indisponible.');
      });
  }, [transport]);

  const context = useMemo(
    () => contexts?.find((item) => item.tenantId === tenantId),
    [contexts, tenantId],
  );

  useEffect(() => {
    if (!tenantId || !scope) return;
    const days = presets.find((item) => item.id === preset)?.days ?? 30;
    const to = today();
    let current = true;
    setLoading(true);
    setMessage('');
    const input = {
      tenantId,
      storeId: scope === allStores ? null : scope,
      from: shiftDay(to, -(days - 1)),
      to,
    };
    setAnalytics(null);
    setAnalyticsFailed(false);
    transport
      .analytics(input)
      .then((value) => {
        if (current) setAnalytics(value);
      })
      .catch(() => {
        if (current) setAnalyticsFailed(true);
      });
    transport
      .results(input)
      .then((value) => {
        if (current) setResults(value);
      })
      .catch((error: unknown) => {
        if (current) {
          setResults(null);
          setMessage(error instanceof Error ? error.message : 'Résultats indisponibles.');
        }
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [tenantId, scope, preset, today, transport]);

  if (!contexts) return <LoadingState title="Chargement de vos commerces" />;
  if (noBusiness) return <NoBusinessState />;
  if (contexts.length === 0)
    return (
      <EmptyState
        title="Réservé au propriétaire, aux managers et aux analystes"
        description={message || 'Votre rôle ne donne pas accès aux résultats.'}
      />
    );

  const scopeName =
    context?.stores.find((store) => store.storeId === scope)?.storeName ?? 'Tous les magasins';
  const cohort = analytics?.returnCohort;

  return (
    <div
      style={{
        color: colors.textPrimary,
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        gap: spacing.lg,
      }}
    >
      <div
        role="group"
        aria-label="Filtres"
        style={{ display: 'flex', gap: spacing.md, flexWrap: 'wrap', alignItems: 'end' }}
      >
        {contexts.length > 1 ? (
          <label>
            Commerce{' '}
            <select
              aria-label="Commerce"
              value={tenantId}
              onChange={(event) => {
                const next = contexts.find((item) => item.tenantId === event.target.value);
                setTenantId(event.target.value);
                setScope(next?.role === 'OWNER' ? allStores : (next?.stores[0]?.storeId ?? ''));
              }}
            >
              {contexts.map((item) => (
                <option key={item.tenantId} value={item.tenantId}>
                  {item.tenantName}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          Magasin{' '}
          <select
            aria-label="Magasin"
            value={scope}
            onChange={(event) => setScope(event.target.value)}
          >
            {context?.role === 'OWNER' ? (
              <option value={allStores}>Tous les magasins</option>
            ) : null}
            {context?.stores.map((store) => (
              <option key={store.storeId} value={store.storeId}>
                {store.storeName}
              </option>
            ))}
          </select>
        </label>
        <label>
          Période{' '}
          <select
            aria-label="Période"
            value={preset}
            onChange={(event) => setPreset(event.target.value as typeof preset)}
          >
            {presets.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {message ? <Feedback tone="warning">{message}</Feedback> : null}
      {loading && !results ? <LoadingState title="Calcul des résultats" /> : null}

      {results ? (
        <>
          <div
            style={{
              display: 'grid',
              gap: spacing.md,
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            }}
          >
            <Tile
              label="Passages"
              value={number.format(results.visits)}
              detail="Passages enregistrés en caisse ou par le logiciel de caisse"
            />
            <Tile
              label="Clients actifs"
              value={number.format(results.activeMembers)}
              detail="Clients venus au moins une fois"
            />
            <Tile
              label="Taux de retour"
              value={rateLabel(results.returnRate)}
              detail={`${number.format(results.returningMembers)} sur ${number.format(
                results.activeMembers,
              )} venus au moins 2 jours différents`}
            />
            <Tile
              label="Nouveaux clients"
              value={number.format(results.newMembers)}
              detail="Premier passage de leur vie dans la période"
            />
            <Tile
              label="Récompenses remises"
              value={number.format(results.rewardsFulfilled)}
              detail="Remises confirmées en caisse"
            />
            <Tile
              label="Retour à 30 jours"
              value={rateLabel(cohort?.rate)}
              detail={
                cohort
                  ? cohort.members === 0
                    ? `Pas encore de recul : aucun premier passage du ${dayLabel(cohort.from)} au ${dayLabel(cohort.to)}`
                    : `${number.format(cohort.returned)} sur ${number.format(cohort.members)} nouveaux clients du ${dayLabel(cohort.from)} au ${dayLabel(cohort.to)}`
                  : analyticsFailed
                    ? 'Indisponible pour le moment'
                    : 'Calcul en cours'
              }
            />
          </div>

          {analytics && analytics.stores.length > 1 ? (
            <StoreComparison stores={analytics.stores} />
          ) : null}

          <Surface>
            {results.visits === 0 ? (
              <p style={{ margin: 0 }}>
                Aucun passage sur cette période. Les chiffres apparaîtront dès le premier tampon ou
                point donné en caisse.
              </p>
            ) : (
              <DailyChart daily={results.daily} />
            )}
            <details style={{ marginBlockStart: spacing.md }}>
              <summary>Voir le détail par jour</summary>
              <table
                style={{ width: '100%', borderCollapse: 'collapse', marginBlockStart: spacing.sm }}
              >
                <thead>
                  <tr>
                    <th style={{ textAlign: 'start' }}>Jour</th>
                    <th style={{ textAlign: 'end' }}>Passages</th>
                    <th style={{ textAlign: 'end' }}>Clients</th>
                  </tr>
                </thead>
                <tbody>
                  {results.daily.map((entry) => (
                    <tr key={entry.day}>
                      <td>{dayLabel(entry.day)}</td>
                      <td style={{ textAlign: 'end', fontVariantNumeric: 'tabular-nums' }}>
                        {number.format(entry.visits)}
                      </td>
                      <td style={{ textAlign: 'end', fontVariantNumeric: 'tabular-nums' }}>
                        {number.format(entry.activeMembers)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </Surface>

          <p style={{ margin: 0, fontSize: typography.size.caption, color: colors.textSecondary }}>
            Calculé le{' '}
            {new Intl.DateTimeFormat('fr-MA', { dateStyle: 'short', timeStyle: 'short' }).format(
              new Date(results.asOf),
            )}{' '}
            · jours de {dayLabel(results.from)} à {dayLabel(results.to)} (fuseau {results.timezone}
            ). Ces chiffres sont mesurés, pas estimés : Fideleo n’affiche aucun gain en dirhams
            qu’il ne peut pas vérifier. Un passage annulé ne compte pas. Le retour à 30 jours ne
            porte que sur des clients dont les 30 jours sont écoulés.
          </p>
          <div>
            <button
              type="button"
              disabled={loading || (!analytics && !analyticsFailed)}
              onClick={() =>
                download(
                  `resultats-${results.from}-${results.to}.csv`,
                  resultsCsv(results, analytics, scopeName),
                )
              }
            >
              Télécharger en CSV
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
