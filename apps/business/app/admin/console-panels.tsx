'use client';

import type {
  BillingPeriodValue,
  MerchantSubscriptionResponse,
  PlatformCatalogResponse,
  PlatformMerchant,
  PlatformMerchantsResponse,
  PlatformOverviewResponse,
  SubscriptionPaymentMethodValue,
  SubscriptionPlanResponse,
  SubscriptionStatusValue,
} from '@fideleo/contracts';
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import {
  activationLabels,
  activationState,
  activationWhatsappUrl,
  needsActivation,
  type ActivationState,
} from './_lib/activation';

/** Console superadmin (FID-83, ADR-017). Tous les montants sont en dirhams entiers. */

class ConsoleError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: { method: 'POST' | 'PUT'; body?: unknown }) {
  const response = await fetch(`/admin/api/${path}`, {
    method: init?.method ?? 'GET',
    headers: init?.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
  });
  const payload = (await response.json().catch(() => null)) as
    | (T & { detail?: string; code?: string })
    | null;
  if (!response.ok || !payload) {
    throw new ConsoleError(
      response.status === 403
        ? 'Cette console est réservée à l’équipe Fideleo.'
        : response.status === 409
          ? 'Quelqu’un a modifié ces données entre-temps. Rechargez la page puis recommencez.'
          : (payload?.detail ?? `Erreur ${response.status}.`),
      response.status,
    );
  }
  return payload as T;
}

export interface ConsoleTransport {
  overview(): Promise<PlatformOverviewResponse>;
  merchants(): Promise<PlatformMerchantsResponse>;
  catalog(): Promise<PlatformCatalogResponse>;
  subscription(tenantId: string): Promise<MerchantSubscriptionResponse>;
  assign(tenantId: string, body: unknown): Promise<MerchantSubscriptionResponse>;
  recordPayment(tenantId: string, body: unknown): Promise<MerchantSubscriptionResponse>;
  cancelPayment(tenantId: string, paymentId: string): Promise<MerchantSubscriptionResponse>;
  updatePlan(planId: string, body: unknown): Promise<SubscriptionPlanResponse>;
  updateSettings(body: unknown): Promise<unknown>;
}

export const browserConsoleTransport: ConsoleTransport = {
  overview: () => request('overview'),
  merchants: () => request('merchants'),
  catalog: () => request('catalog'),
  subscription: (tenantId) => request(`merchants/${tenantId}/subscription`),
  assign: (tenantId, body) =>
    request(`merchants/${tenantId}/subscription`, { method: 'PUT', body }),
  recordPayment: (tenantId, body) =>
    request(`merchants/${tenantId}/payments`, { method: 'POST', body }),
  cancelPayment: (tenantId, paymentId) =>
    request(`merchants/${tenantId}/payments/${paymentId}/cancel`, { method: 'POST' }),
  updatePlan: (planId, body) => request(`plans/${planId}`, { method: 'PUT', body }),
  updateSettings: (body) => request('settings', { method: 'PUT', body }),
};

export const statusLabels: Record<SubscriptionStatusValue, string> = {
  TRIAL: 'Essai',
  ACTIVE: 'À jour',
  PAST_DUE: 'À relancer',
  SUSPENDED: 'Suspendu',
  CANCELLED: 'Résilié',
};

const periodLabels: Record<BillingPeriodValue, string> = {
  MONTHLY: 'Mensuel',
  SEMIANNUAL: 'Semestriel',
  ANNUAL: 'Annuel',
};

const methodLabels: Record<SubscriptionPaymentMethodValue, string> = {
  VIREMENT: 'Virement',
  ESPECES: 'Espèces',
  AUTRE: 'Autre',
};

const activityLabels: Record<string, string> = {
  CAFE: 'Café',
  BARBER: 'Barbier',
  BEAUTY_INSTITUTE: 'Institut de beauté',
  DRY_CLEANING: 'Pressing',
  BAKERY: 'Boulangerie',
  CAR_WASH: 'Lavage auto',
  GYM: 'Salle de sport',
  OTHER: 'Autre',
};

export function formatMad(value: number | null): string {
  if (value === null) return 'À fixer';
  return `${new Intl.NumberFormat('fr-MA').format(value)} MAD`;
}

function formatDate(value: string | null): string {
  return value
    ? new Intl.DateTimeFormat('fr-MA', { dateStyle: 'medium' }).format(new Date(value))
    : '—';
}

function StatusBadge({ status }: { status: SubscriptionStatusValue }) {
  return (
    <span className={`console-badge console-badge--${status.toLowerCase().replace('_', '-')}`}>
      {statusLabels[status]}
    </span>
  );
}

function Notice({ tone, children }: { tone: 'error' | 'success'; children: ReactNode }) {
  return (
    <p
      className={`console-notice console-notice--${tone}`}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      {children}
    </p>
  );
}

function useLoad<T>(load: () => Promise<T>) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({
    loading: true,
  });
  const reload = useCallback(() => {
    setState((current) => ({ ...current, loading: true }));
    load().then(
      (data) => setState({ data, loading: false }),
      (error: unknown) =>
        setState({ error: error instanceof Error ? error.message : 'Erreur.', loading: false }),
    );
  }, [load]);
  useEffect(reload, [reload]);
  return { ...state, reload };
}

function Loading({ label }: { label: string }) {
  return (
    <p className="console-muted" role="status" aria-busy="true">
      {label}
    </p>
  );
}

export function OverviewPanel({
  transport = browserConsoleTransport,
  now = () => new Date(),
}: {
  transport?: ConsoleTransport;
  now?: () => Date;
}) {
  const load = useCallback(
    () => Promise.all([transport.overview(), transport.merchants()]),
    [transport],
  );
  const { data, error, loading } = useLoad(load);
  if (error) return <Notice tone="error">{error}</Notice>;
  if (loading || !data) return <Loading label="Chargement de la vue d’ensemble…" />;
  const [overview, merchants] = data;
  const toFollow = merchants.items.filter((merchant) => merchant.status === 'PAST_DUE');
  const today = now();
  const toActivate = merchants.items
    .map((merchant) => ({ merchant, state: activationState(merchant, today) }))
    .filter(({ state }) => needsActivation(state));
  const kpis: Array<{ label: string; value: string; hint?: string; accent?: boolean }> = [
    {
      label: 'Commerces',
      value: String(overview.merchants),
      hint: `+${overview.newMerchantsLast30Days} en 30 jours`,
      accent: true,
    },
    { label: 'En essai', value: String(overview.byStatus.TRIAL) },
    { label: 'Abonnés à jour', value: String(overview.byStatus.ACTIVE) },
    { label: 'À relancer', value: String(overview.byStatus.PAST_DUE) },
    {
      label: 'Revenu mensuel',
      value: formatMad(overview.monthlyRecurringMad),
      hint: 'équivalent mensuel des abonnés à jour',
    },
    { label: 'Clients fidèles', value: String(overview.activeMembers), hint: 'cartes actives' },
    { label: 'Passages', value: String(overview.acceptedActivitiesLast30Days), hint: '30 jours' },
    {
      label: 'Récompenses',
      value: String(overview.rewardGrantsLast30Days),
      hint: 'débloquées en 30 jours',
    },
  ];
  return (
    <>
      <section className="console-kpis" aria-label="Indicateurs du réseau">
        {kpis.map((kpi) => (
          <article
            key={kpi.label}
            className={`console-kpi${kpi.accent ? ' console-kpi--accent' : ''}`}
          >
            <p className="console-kpi__label">{kpi.label}</p>
            <p className="console-kpi__value">{kpi.value}</p>
            {kpi.hint ? <p className="console-kpi__hint">{kpi.hint}</p> : null}
          </article>
        ))}
      </section>
      <section className="console-card">
        <h2>À relancer</h2>
        {toFollow.length === 0 ? (
          <p className="console-muted">Aucun commerce en retard. Tout est à jour.</p>
        ) : (
          <ul className="console-list">
            {toFollow.map((merchant) => (
              <li key={merchant.tenantId}>
                <strong>{merchant.tenantName}</strong>
                <span className="console-muted">
                  {merchant.planName ?? 'Essai'} ·{' '}
                  {merchant.paidUntil
                    ? `payé jusqu’au ${formatDate(merchant.paidUntil)}`
                    : merchant.trialEndsAt
                      ? `essai fini le ${formatDate(merchant.trialEndsAt)}`
                      : 'aucun règlement'}
                </span>
                <a className="console-link" href={`/admin/commerces#${merchant.tenantId}`}>
                  Ouvrir
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="console-card" aria-labelledby="console-activation">
        <h2 id="console-activation">Commerces à activer</h2>
        <p className="console-muted">
          Inscrits depuis plus de 3 jours sans aucun client, ou sans passage depuis 14 jours.
        </p>
        {toActivate.length === 0 ? (
          <p className="console-muted">Tous les commerces ont des clients et des passages.</p>
        ) : (
          <ul className="console-list">
            {toActivate.map(({ merchant, state }) => (
              <li key={merchant.tenantId}>
                <strong>{merchant.tenantName}</strong>
                <span className="console-muted">
                  {activationLabels[state]} · inscrit le {formatDate(merchant.createdAt)}
                  {merchant.lastActivityAt
                    ? ` · dernier passage le ${formatDate(merchant.lastActivityAt)}`
                    : ''}
                </span>
                <a
                  className="console-link"
                  href={activationWhatsappUrl(merchant, state)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Relancer sur WhatsApp
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function MerchantsPanel({
  transport = browserConsoleTransport,
  now = () => new Date(),
}: {
  transport?: ConsoleTransport;
  now?: () => Date;
}) {
  const load = useCallback(
    () => Promise.all([transport.merchants(), transport.catalog()]),
    [transport],
  );
  const { data, error, loading, reload } = useLoad(load);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<SubscriptionStatusValue | 'ALL'>('ALL');
  const [activationOnly, setActivationOnly] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (hash) setSelected(hash);
  }, []);

  const merchants = data?.[0].items;
  const states = useMemo(() => {
    const today = now();
    return new Map<string, ActivationState>(
      (merchants ?? []).map((merchant) => [merchant.tenantId, activationState(merchant, today)]),
    );
  }, [merchants, now]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('fr');
    return (merchants ?? []).filter(
      (merchant) =>
        (statusFilter === 'ALL' || merchant.status === statusFilter) &&
        (!activationOnly || needsActivation(states.get(merchant.tenantId) ?? 'ACTIVE')) &&
        (needle === '' ||
          merchant.tenantName.toLocaleLowerCase('fr').includes(needle) ||
          (merchant.city ?? '').toLocaleLowerCase('fr').includes(needle)),
    );
  }, [merchants, query, statusFilter, activationOnly, states]);

  if (error) return <Notice tone="error">{error}</Notice>;
  if (loading && !data) return <Loading label="Chargement des commerces…" />;
  if (!data) return null;
  const [, catalog] = data;
  const current = data[0].items.find((merchant) => merchant.tenantId === selected) ?? null;

  return (
    <div className="console-split">
      <section className="console-card">
        <div className="console-filters">
          <label>
            Rechercher
            <input
              type="search"
              value={query}
              placeholder="Nom ou ville"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <label>
            Statut
            <select
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(event.target.value as SubscriptionStatusValue | 'ALL')
              }
            >
              <option value="ALL">Tous</option>
              {(Object.keys(statusLabels) as SubscriptionStatusValue[]).map((status) => (
                <option key={status} value={status}>
                  {statusLabels[status]}
                </option>
              ))}
            </select>
          </label>
          <label className="console-check">
            <input
              type="checkbox"
              checked={activationOnly}
              onChange={(event) => setActivationOnly(event.target.checked)}
            />
            À activer seulement
          </label>
        </div>
        {filtered.length === 0 ? (
          <p className="console-muted">Aucun commerce ne correspond.</p>
        ) : (
          <div className="console-table-wrap">
            <table className="console-table">
              <thead>
                <tr>
                  <th scope="col">Commerce</th>
                  <th scope="col">Offre</th>
                  <th scope="col">Statut</th>
                  <th scope="col">Payé jusqu’au</th>
                  <th scope="col">Clients</th>
                  <th scope="col">Dernier passage</th>
                  <th scope="col">Activation</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((merchant) => (
                  <tr
                    key={merchant.tenantId}
                    aria-selected={merchant.tenantId === selected}
                    className={merchant.tenantId === selected ? 'is-selected' : undefined}
                  >
                    <td>
                      <button
                        type="button"
                        className="console-plain console-row-button"
                        onClick={() => {
                          setSelected(merchant.tenantId);
                          window.history.replaceState(null, '', `#${merchant.tenantId}`);
                        }}
                      >
                        {merchant.tenantName}
                      </button>
                      <span className="console-muted">
                        {[
                          merchant.activity ? activityLabels[merchant.activity] : null,
                          merchant.city,
                        ]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </span>
                    </td>
                    <td>
                      {merchant.planName ?? 'Essai'}
                      {merchant.billingPeriod ? (
                        <span className="console-muted">
                          {periodLabels[merchant.billingPeriod]} · {formatMad(merchant.priceMad)}
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <StatusBadge status={merchant.status} />
                    </td>
                    <td>{formatDate(merchant.paidUntil)}</td>
                    <td>{merchant.activeMembers}</td>
                    <td>{formatDate(merchant.lastActivityAt)}</td>
                    <td>{activationLabels[states.get(merchant.tenantId) ?? 'ACTIVE']}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {current ? (
        <SubscriptionEditor
          key={current.tenantId}
          merchant={current}
          catalog={catalog}
          transport={transport}
          onChanged={reload}
          onClose={() => {
            setSelected(null);
            window.history.replaceState(null, '', window.location.pathname);
          }}
        />
      ) : null}
    </div>
  );
}

function todayInput(): string {
  return new Date().toISOString().slice(0, 10);
}

function SubscriptionEditor({
  merchant,
  catalog,
  transport,
  onChanged,
  onClose,
}: {
  merchant: PlatformMerchant;
  catalog: PlatformCatalogResponse;
  transport: ConsoleTransport;
  onChanged: () => void;
  onClose: () => void;
}) {
  const load = useCallback(
    () => transport.subscription(merchant.tenantId),
    [transport, merchant.tenantId],
  );
  const { data, error, loading, reload } = useLoad(load);
  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const publishedPlans = catalog.plans.filter((plan) => plan.status === 'PUBLISHED');

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      setNotice({ tone: 'success', text: success });
      reload();
      onChanged();
    } catch (cause) {
      setNotice({ tone: 'error', text: cause instanceof Error ? cause.message : 'Erreur.' });
    } finally {
      setBusy(false);
    }
  }

  function assign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(
      () =>
        transport.assign(merchant.tenantId, {
          planId: form.get('planId'),
          billingPeriod: form.get('billingPeriod'),
          status: form.get('status'),
          expectedVersion: data?.subscription?.version ?? null,
        }),
      'Abonnement enregistré.',
    );
  }

  function pay(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const day = String(form.get('receivedAt') ?? '');
    const receivedAt =
      day === todayInput() ? new Date().toISOString() : new Date(`${day}T12:00:00Z`).toISOString();
    void run(async () => {
      await transport.recordPayment(merchant.tenantId, {
        amountMad: Number(form.get('amountMad')),
        method: form.get('method'),
        reference: String(form.get('reference') ?? '').trim() || null,
        receivedAt,
      });
      formElement.reset();
    }, 'Règlement enregistré : la période payée est prolongée.');
  }

  const subscription = data?.subscription ?? null;
  return (
    <aside
      className="console-card console-editor"
      aria-label={`Abonnement de ${merchant.tenantName}`}
    >
      <div className="console-editor__head">
        <div>
          <h2>{merchant.tenantName}</h2>
          {data ? <StatusBadge status={data.status} /> : null}
        </div>
        <button
          type="button"
          className="console-plain console-close"
          onClick={onClose}
          aria-label="Fermer"
        >
          ×
        </button>
      </div>
      {error ? <Notice tone="error">{error}</Notice> : null}
      {loading && !data ? <Loading label="Chargement de l’abonnement…" /> : null}
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      {data ? (
        <>
          <dl className="console-facts">
            <div>
              <dt>Prix figé</dt>
              <dd>{subscription ? formatMad(subscription.priceMad) : '—'}</dd>
            </div>
            <div>
              <dt>Payé jusqu’au</dt>
              <dd>{formatDate(subscription?.paidUntil ?? null)}</dd>
            </div>
            <div>
              <dt>Fin d’essai</dt>
              <dd>{formatDate(data.trialEndsAt)}</dd>
            </div>
          </dl>

          <form className="console-form" onSubmit={assign}>
            <h3>Offre</h3>
            {publishedPlans.length === 0 ? (
              <p className="console-muted">Publiez d’abord une offre dans « Offres et prix ».</p>
            ) : null}
            <label>
              Offre
              <select
                name="planId"
                defaultValue={subscription?.planId ?? publishedPlans[0]?.id}
                required
              >
                {catalog.plans
                  .filter((plan) => plan.status === 'PUBLISHED' || plan.id === subscription?.planId)
                  .map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.name} — {formatMad(plan.monthlyPriceMad)} / mois
                    </option>
                  ))}
              </select>
            </label>
            <div className="console-form__row">
              <label>
                Durée
                <select
                  name="billingPeriod"
                  defaultValue={subscription?.billingPeriod ?? 'MONTHLY'}
                >
                  {(Object.keys(periodLabels) as BillingPeriodValue[]).map((period) => (
                    <option key={period} value={period}>
                      {periodLabels[period]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Statut
                <select name="status" defaultValue={subscription?.status ?? 'ACTIVE'}>
                  <option value="TRIAL">Essai</option>
                  <option value="ACTIVE">Actif</option>
                  <option value="SUSPENDED">Suspendu</option>
                  <option value="CANCELLED">Résilié</option>
                </select>
              </label>
            </div>
            <button type="submit" disabled={busy || publishedPlans.length === 0}>
              Enregistrer l’offre
            </button>
          </form>

          <form className="console-form" onSubmit={pay}>
            <h3>Règlement reçu</h3>
            <p className="console-muted">
              Après un virement ou des espèces reçus hors Fideleo. La période payée est prolongée
              d’une durée.
            </p>
            <div className="console-form__row">
              <label>
                Montant (MAD)
                <input
                  name="amountMad"
                  type="number"
                  min={1}
                  step={1}
                  required
                  defaultValue={subscription?.priceMad ?? undefined}
                />
              </label>
              <label>
                Moyen
                <select name="method" defaultValue="VIREMENT">
                  {(Object.keys(methodLabels) as SubscriptionPaymentMethodValue[]).map((method) => (
                    <option key={method} value={method}>
                      {methodLabels[method]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="console-form__row">
              <label>
                Reçu le
                <input
                  name="receivedAt"
                  type="date"
                  required
                  max={todayInput()}
                  defaultValue={todayInput()}
                />
              </label>
              <label>
                Référence
                <input name="reference" maxLength={80} placeholder="N° de virement, reçu…" />
              </label>
            </div>
            <button type="submit" disabled={busy || subscription === null}>
              Enregistrer le règlement
            </button>
            {subscription === null ? (
              <p className="console-muted">Choisissez d’abord une offre.</p>
            ) : null}
          </form>

          <section>
            <h3>Historique des règlements</h3>
            {data.payments.length === 0 ? (
              <p className="console-muted">Aucun règlement enregistré.</p>
            ) : (
              <ul className="console-list">
                {data.payments.map((payment) => (
                  <li key={payment.id} className={payment.cancelledAt ? 'is-cancelled' : undefined}>
                    <strong>{formatMad(payment.amountMad)}</strong>
                    <span className="console-muted">
                      {methodLabels[payment.method]} · reçu le {formatDate(payment.receivedAt)}
                      {payment.reference ? ` · ${payment.reference}` : ''}
                      {payment.cancelledAt
                        ? ` · annulé le ${formatDate(payment.cancelledAt)}`
                        : ` · couvre jusqu’au ${formatDate(payment.coveredUntil)}`}
                    </span>
                    {payment.cancelledAt ? null : (
                      <button
                        type="button"
                        className="console-plain console-link-button"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () => transport.cancelPayment(merchant.tenantId, payment.id),
                            'Règlement annulé. Il reste visible dans l’historique.',
                          )
                        }
                      >
                        Annuler
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </aside>
  );
}

function optionalNumber(value: FormDataEntryValue | null): number | null {
  const text = String(value ?? '').trim();
  return text === '' ? null : Number(text);
}

export function PlansPanel({
  transport = browserConsoleTransport,
}: {
  transport?: ConsoleTransport;
}) {
  const load = useCallback(() => transport.catalog(), [transport]);
  const { data, error, loading, reload } = useLoad(load);
  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      setNotice({ tone: 'success', text: success });
      reload();
    } catch (cause) {
      setNotice({ tone: 'error', text: cause instanceof Error ? cause.message : 'Erreur.' });
    } finally {
      setBusy(false);
    }
  }

  if (error) return <Notice tone="error">{error}</Notice>;
  if (loading && !data) return <Loading label="Chargement des offres…" />;
  if (!data) return null;
  const { plans, settings } = data;

  function savePlan(plan: SubscriptionPlanResponse, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(
      () =>
        transport.updatePlan(plan.id, {
          name: String(form.get('name') ?? '').trim(),
          monthlyPriceMad: optionalNumber(form.get('monthlyPriceMad')),
          maxCustomers: optionalNumber(form.get('maxCustomers')),
          maxStores: optionalNumber(form.get('maxStores')),
          features: String(form.get('features') ?? '')
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
          status: form.get('status'),
          expectedVersion: plan.version,
        }),
      `Offre « ${String(form.get('name'))} » enregistrée.`,
    );
  }

  function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const postTrial = String(form.get('postTrialPlanId') ?? '');
    void run(
      () =>
        transport.updateSettings({
          trialDays: optionalNumber(form.get('trialDays')),
          semiannualDiscountPercent: optionalNumber(form.get('semiannualDiscountPercent')),
          annualDiscountPercent: optionalNumber(form.get('annualDiscountPercent')),
          postTrialPlanId: postTrial === '' ? null : postTrial,
          expectedVersion: settings.version,
        }),
      'Réglages enregistrés.',
    );
  }

  return (
    <>
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      <section className="console-plans" aria-label="Offres">
        {plans.map((plan, index) => (
          <form
            key={`${plan.id}-${plan.version}`}
            className={`console-plan${index === 1 ? ' console-plan--featured' : ''}`}
            onSubmit={(event) => savePlan(plan, event)}
          >
            <div className="console-plan__head">
              <span className="console-plan__tag">
                {plan.status === 'PUBLISHED'
                  ? 'Publiée'
                  : plan.status === 'DRAFT'
                    ? 'Brouillon'
                    : 'Archivée'}
              </span>
              <p className="console-plan__price">
                {plan.monthlyPriceMad === null ? 'À fixer' : `${plan.monthlyPriceMad} MAD`}
                {plan.monthlyPriceMad === null ? null : <small> / mois</small>}
              </p>
            </div>
            <label>
              Nom
              <input name="name" defaultValue={plan.name} maxLength={40} required />
            </label>
            <label>
              Prix mensuel (MAD)
              <input
                name="monthlyPriceMad"
                type="number"
                min={0}
                step={1}
                defaultValue={plan.monthlyPriceMad ?? ''}
                placeholder="À fixer"
              />
            </label>
            <div className="console-form__row">
              <label>
                Clients max
                <input
                  name="maxCustomers"
                  type="number"
                  min={1}
                  defaultValue={plan.maxCustomers ?? ''}
                  placeholder="Illimité"
                />
              </label>
              <label>
                Magasins max
                <input
                  name="maxStores"
                  type="number"
                  min={1}
                  defaultValue={plan.maxStores ?? ''}
                  placeholder="Illimité"
                />
              </label>
            </div>
            <label>
              Avantages (un par ligne)
              <textarea name="features" defaultValue={plan.features.join('\n')} />
            </label>
            <label>
              Statut
              <select name="status" defaultValue={plan.status}>
                <option value="DRAFT">Brouillon</option>
                <option value="PUBLISHED">Publiée</option>
                <option value="ARCHIVED">Archivée</option>
              </select>
            </label>
            <button type="submit" disabled={busy}>
              Enregistrer
            </button>
          </form>
        ))}
      </section>

      <form className="console-card console-form" onSubmit={saveSettings} key={settings.version}>
        <h2>Essai et remises</h2>
        <p className="console-muted">
          Laissez vide ce qui n’est pas encore décidé. Sans durée d’essai, l’essai d’un nouveau
          commerce ne finit pas.
        </p>
        <div className="console-form__row console-form__row--four">
          <label>
            Essai gratuit (jours)
            <input
              name="trialDays"
              type="number"
              min={0}
              max={365}
              defaultValue={settings.trialDays ?? ''}
              placeholder="À fixer"
            />
          </label>
          <label>
            Remise semestrielle (%)
            <input
              name="semiannualDiscountPercent"
              type="number"
              min={0}
              max={90}
              defaultValue={settings.semiannualDiscountPercent ?? ''}
              placeholder="À fixer"
            />
          </label>
          <label>
            Remise annuelle (%)
            <input
              name="annualDiscountPercent"
              type="number"
              min={0}
              max={90}
              defaultValue={settings.annualDiscountPercent ?? ''}
              placeholder="À fixer"
            />
          </label>
          <label>
            Offre après l’essai
            <select name="postTrialPlanId" defaultValue={settings.postTrialPlanId ?? ''}>
              <option value="">Aucune</option>
              {plans
                .filter((plan) => plan.status === 'PUBLISHED')
                .map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <button type="submit" disabled={busy}>
          Enregistrer les réglages
        </button>
      </form>
    </>
  );
}
