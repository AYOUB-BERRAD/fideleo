'use client';

import { colors, radii, spacing, typography } from '@fideleo/design-tokens';
import type {
  MerchantOnboardingDraft,
  MerchantOnboardingResponse,
  OnboardingReadinessResponse,
  ProgramPreviewResponse,
} from '@fideleo/contracts';
import {
  Button,
  Feedback,
  ForbiddenState,
  FormField,
  LoadingState,
  Surface,
  TextField,
} from '@fideleo/ui-web';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  browserOperationsTransport,
  type OperationContext,
  type OperationsTransport,
} from '../operations/operations-console';

type Step = MerchantOnboardingResponse['currentStep'];
const steps: Array<{ id: Step; label: string }> = [
  { id: 'BRAND', label: 'Enseigne' },
  { id: 'STORE', label: 'Magasin' },
  { id: 'PROGRAM', label: 'Programme' },
  { id: 'REWARD', label: 'Avantage' },
  { id: 'TEAM', label: 'Équipe' },
  { id: 'REVIEW', label: 'Vérification' },
];

const closedHours = {
  monday: [],
  tuesday: [],
  wednesday: [],
  thursday: [],
  friday: [],
  saturday: [],
  sunday: [],
};

export interface OnboardingTransport {
  load(tenantId: string): Promise<{ value: MerchantOnboardingResponse; etag: string }>;
  start(tenantId: string): Promise<{ value: MerchantOnboardingResponse; etag: string }>;
  save(
    tenantId: string,
    id: string,
    etag: string,
    currentStep: Step,
    draft: MerchantOnboardingDraft,
  ): Promise<{ value: MerchantOnboardingResponse; etag: string }>;
  materialize(
    tenantId: string,
    id: string,
    etag: string,
    kind: 'store' | 'program' | 'reward',
  ): Promise<{ value: MerchantOnboardingResponse; etag: string }>;
  preview(tenantId: string, id: string): Promise<ProgramPreviewResponse>;
  readiness(tenantId: string, id: string): Promise<OnboardingReadinessResponse>;
  publish(
    tenantId: string,
    id: string,
    etag: string,
  ): Promise<{ value: MerchantOnboardingResponse; etag: string }>;
}

async function parsed<T>(response: Response): Promise<{ value: T; etag: string }> {
  const body = (await response.json().catch(() => null)) as
    | T
    | { detail?: string; code?: string }
    | null;
  if (!response.ok) {
    const problem = body as { detail?: string; code?: string } | null;
    throw new Error(problem?.detail ?? problem?.code ?? `Erreur HTTP ${response.status}.`);
  }
  return { value: body as T, etag: response.headers.get('etag') ?? '' };
}

export const browserOnboardingTransport: OnboardingTransport = {
  load: async (tenantId) =>
    parsed(
      await fetch(`/onboarding/api?tenantId=${encodeURIComponent(tenantId)}`, {
        cache: 'no-store',
      }),
    ),
  start: async (tenantId) =>
    parsed(
      await fetch(`/onboarding/api?tenantId=${encodeURIComponent(tenantId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    ),
  save: async (tenantId, id, etag, currentStep, draft) =>
    parsed(
      await fetch(`/onboarding/api/${id}?tenantId=${encodeURIComponent(tenantId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'if-match': etag },
        body: JSON.stringify({ currentStep, draft }),
      }),
    ),
  materialize: async (tenantId, id, etag, kind) =>
    parsed(
      await fetch(`/onboarding/api/${id}/${kind}?tenantId=${encodeURIComponent(tenantId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'if-match': etag },
        body: '{}',
      }),
    ),
  preview: async (tenantId, id) =>
    (
      await parsed<ProgramPreviewResponse>(
        await fetch(`/onboarding/api/${id}/preview?tenantId=${encodeURIComponent(tenantId)}`),
      )
    ).value,
  readiness: async (tenantId, id) =>
    (
      await parsed<OnboardingReadinessResponse>(
        await fetch(`/onboarding/api/${id}/readiness?tenantId=${encodeURIComponent(tenantId)}`),
      )
    ).value,
  publish: async (tenantId, id, etag) =>
    parsed(
      await fetch(`/onboarding/api/${id}/publication?tenantId=${encodeURIComponent(tenantId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'if-match': etag },
        body: JSON.stringify({ confirmed: true }),
      }),
    ),
};

function defaultDraft(value?: MerchantOnboardingDraft): MerchantOnboardingDraft {
  return {
    ...value,
    brand: value?.brand ?? { primaryColor: '#5B4BDB' },
    store:
      value?.store ??
      ({ name: '', code: '', timezone: 'Africa/Nouakchott', hours: closedHours } as const),
    program: value?.program ?? {
      mode: 'POINTS',
      timezone: 'Africa/Nouakchott',
      pointsPerActivity: 10,
    },
    reward:
      value?.reward ??
      ({
        name: '',
        description: '',
        costUnits: '100',
        conditions: { kind: 'ALWAYS' },
        stock: { mode: 'UNLIMITED' },
      } as const),
    teamDeferred: value?.teamDeferred ?? false,
  };
}

function resourceStep(step: Step): 'store' | 'program' | 'reward' | null {
  return step === 'STORE'
    ? 'store'
    : step === 'PROGRAM'
      ? 'program'
      : step === 'REWARD'
        ? 'reward'
        : null;
}

function nextStep(step: Step): Step {
  return steps[Math.min(steps.findIndex((item) => item.id === step) + 1, steps.length - 1)]!.id;
}

export function MerchantOnboardingWizard({
  transport = browserOnboardingTransport,
  contextTransport = browserOperationsTransport,
  revalidationMs = 30_000,
}: {
  transport?: OnboardingTransport;
  contextTransport?: Pick<OperationsTransport, 'contexts'>;
  revalidationMs?: number;
}) {
  const [contexts, setContexts] = useState<OperationContext[] | null>(null);
  const [tenantId, setTenantId] = useState('');
  const [onboarding, setOnboarding] = useState<MerchantOnboardingResponse | null>(null);
  const [etag, setEtag] = useState('');
  const [draft, setDraft] = useState<MerchantOnboardingDraft>(() => defaultDraft());
  const [step, setStep] = useState<Step>('BRAND');
  const [readiness, setReadiness] = useState<OnboardingReadinessResponse | null>(null);
  const [preview, setPreview] = useState<ProgramPreviewResponse | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [accessVerified, setAccessVerified] = useState(false);
  const [message, setMessage] = useState('');
  const owners = useMemo(() => contexts?.filter((item) => item.role === 'OWNER') ?? [], [contexts]);
  const selected = owners.find((item) => item.tenantId === tenantId);

  const accept = useCallback((result: { value: MerchantOnboardingResponse; etag: string }) => {
    setOnboarding(result.value);
    setEtag(result.etag || `"${result.value.version}"`);
    setDraft(defaultDraft(result.value.draft));
    setStep(result.value.currentStep);
  }, []);

  const load = useCallback(
    async (selectedTenant: string) => {
      setBusy(true);
      setMessage('');
      try {
        let result;
        try {
          result = await transport.load(selectedTenant);
        } catch {
          result = await transport.start(selectedTenant);
        }
        accept(result);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : 'Onboarding indisponible.');
      } finally {
        setBusy(false);
      }
    },
    [accept, transport],
  );

  const loadContexts = useCallback(async () => {
    try {
      const { contexts: values } = await contextTransport.contexts();
      setAccessVerified(true);
      setContexts(values);
      const ownerContexts = values.filter((item) => item.role === 'OWNER');
      setTenantId((current) => {
        if (current && !ownerContexts.some((item) => item.tenantId === current)) {
          setOnboarding(null);
          setMessage('Votre accès Owner à cette enseigne a été retiré.');
          return '';
        }
        return current || (ownerContexts.length === 1 ? ownerContexts[0]!.tenantId : '');
      });
    } catch {
      setAccessVerified(false);
      setContexts((current) => current ?? []);
      setMessage('Impossible de vérifier vos accès Owner. Les mutations sont suspendues.');
    }
  }, [contextTransport]);

  useEffect(() => {
    void loadContexts();
    const interval =
      revalidationMs > 0 ? window.setInterval(() => void loadContexts(), revalidationMs) : null;
    const visible = () => {
      if (document.visibilityState === 'visible') void loadContexts();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      if (interval !== null) window.clearInterval(interval);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [loadContexts, revalidationMs]);

  useEffect(() => {
    if (tenantId) void load(tenantId);
  }, [load, tenantId]);

  useEffect(() => {
    if (step === 'REVIEW' && onboarding && tenantId) {
      void transport
        .readiness(tenantId, onboarding.id)
        .then(setReadiness)
        .catch(() => setReadiness(null));
    }
  }, [onboarding, step, tenantId, transport]);

  const saveAndContinue = async () => {
    if (!onboarding || !tenantId) return;
    setBusy(true);
    setMessage('');
    try {
      const materialize = resourceStep(step);
      const afterSave = await transport.save(tenantId, onboarding.id, etag, step, draft);
      let current = afterSave;
      if (materialize)
        current = await transport.materialize(tenantId, onboarding.id, current.etag, materialize);
      if (step === 'PROGRAM') setPreview(await transport.preview(tenantId, onboarding.id));
      const following = nextStep(step);
      if (following !== step)
        current = await transport.save(tenantId, onboarding.id, current.etag, following, draft);
      accept(current);
      setMessage('Étape sauvegardée sur le serveur. Vous pouvez reprendre sur un autre appareil.');
    } catch (error) {
      setMessage(
        `${error instanceof Error ? error.message : 'Échec de sauvegarde.'} Vos saisies sont conservées.`,
      );
    } finally {
      setBusy(false);
    }
  };

  const publish = async () => {
    if (!onboarding || !tenantId || !confirmed) return;
    setBusy(true);
    setMessage('');
    try {
      accept(await transport.publish(tenantId, onboarding.id, etag));
      setMessage('Programme et premier avantage publiés. Votre configuration est active.');
    } catch (error) {
      setMessage(
        `${error instanceof Error ? error.message : 'Publication interrompue.'} La reprise continuera au dernier checkpoint serveur.`,
      );
    } finally {
      setBusy(false);
    }
  };

  if (!contexts) return <LoadingState title="Vérification de vos enseignes" />;
  if (owners.length === 0)
    return (
      <ForbiddenState
        title="Onboarding réservé aux Owners"
        description="Aucun tenant actif avec rôle Owner n’est disponible."
      />
    );

  return (
    <div className="onboarding-layout" style={{ color: colors.textPrimary }}>
      <div className="onboarding-layout__main">
        <Surface elevated>
          <p className="page-header__eyebrow">Progression</p>
          <h2 style={{ fontSize: typography.size.headingSmall, marginBlockStart: 0 }}>
            Votre configuration
          </h2>
          <FormField label="Enseigne" required>
            {(props) => (
              <select
                {...props}
                disabled={!accessVerified}
                value={tenantId}
                onChange={(event) => setTenantId(event.target.value)}
              >
                <option value="">Choisir une enseigne</option>
                {owners.map((context) => (
                  <option key={context.tenantId} value={context.tenantId}>
                    {context.tenantName}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          <ol aria-label="Étapes de configuration" className="onboarding-stepper">
            {steps.map((item, index) => (
              <li key={item.id} aria-current={step === item.id ? 'step' : undefined}>
                {index + 1}. {item.label}
              </li>
            ))}
          </ol>
          {selected ? <p>Contexte Owner : {selected.tenantName}</p> : null}
          {message ? (
            <Feedback
              tone={
                message.includes('sauvegardée') || message.includes('publiés')
                  ? 'success'
                  : 'warning'
              }
            >
              {message}
            </Feedback>
          ) : null}
        </Surface>

        {busy && !onboarding ? <LoadingState title="Reprise du brouillon serveur" /> : null}
        {onboarding?.status === 'COMPLETED' ? (
          <Surface>
            <p className="page-header__eyebrow">Publication terminée</p>
            <h2>Configuration publiée</h2>
            <p>
              Activation terminée le{' '}
              {new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }).format(
                new Date(onboarding.completedAt!),
              )}
              .
            </p>
          </Surface>
        ) : null}
        {onboarding && onboarding.status !== 'COMPLETED' ? (
          <Surface>
            <div role="status" aria-live="polite">
              <p className="page-header__eyebrow">Étape en cours</p>
              <h2>{steps.find((item) => item.id === step)?.label}</h2>
            </div>
            {step === 'BRAND' ? <BrandStep draft={draft} setDraft={setDraft} /> : null}
            {step === 'STORE' ? (
              <StoreStep
                draft={draft}
                setDraft={setDraft}
                lockedCode={Boolean(onboarding.resources.storeId)}
              />
            ) : null}
            {step === 'PROGRAM' ? (
              <ProgramStep draft={draft} setDraft={setDraft} preview={preview} />
            ) : null}
            {step === 'REWARD' ? (
              <RewardStep
                draft={draft}
                setDraft={setDraft}
                lockedName={Boolean(onboarding.resources.rewardId)}
              />
            ) : null}
            {step === 'TEAM' ? <TeamStep draft={draft} setDraft={setDraft} /> : null}
            {step === 'REVIEW' ? (
              <ReviewStep
                readiness={readiness}
                confirmed={confirmed}
                setConfirmed={setConfirmed}
                publish={() => void publish()}
                busy={busy}
                accessVerified={accessVerified}
              />
            ) : null}
            {step !== 'REVIEW' ? (
              <Button
                disabled={!accessVerified}
                loading={busy}
                loadingLabel="Sauvegarde…"
                onClick={() => void saveAndContinue()}
                style={{ marginBlockStart: spacing.lg }}
              >
                Sauvegarder et continuer
              </Button>
            ) : null}
          </Surface>
        ) : null}
      </div>
      {draft.brand ? (
        <div className="onboarding-layout__preview">
          <Surface>
            <p className="page-header__eyebrow">Aperçu en direct</p>
            <h2>Aperçu client</h2>
            <div
              style={{
                background: draft.brand.primaryColor,
                borderRadius: radii.lg,
                color: '#FFFFFF',
                padding: spacing.lg,
              }}
            >
              <strong>{selected?.tenantName ?? 'Votre enseigne'}</strong>
              <p>{draft.store?.name || 'Votre premier magasin'}</p>
              <p>
                {draft.program?.mode === 'VISITS' ? 'Fidélité en visites' : 'Fidélité en points'} ·{' '}
                {draft.reward?.name || 'Premier avantage'}
              </p>
              {preview ? (
                <p>
                  Gain vérifié par le serveur : {preview.units}{' '}
                  {preview.mode === 'POINTS' ? 'points' : 'visite'} par activité.
                </p>
              ) : null}
            </div>
          </Surface>
        </div>
      ) : null}
    </div>
  );
}

function BrandStep({ draft, setDraft }: StepProps) {
  const brand = draft.brand!;
  return (
    <div style={{ display: 'grid', gap: spacing.md }}>
      <TextField
        label="Couleur principale"
        required
        value={brand.primaryColor}
        onChange={(event) =>
          setDraft({ ...draft, brand: { ...brand, primaryColor: event.target.value } })
        }
      />
      <TextField
        label="Couleur secondaire (optionnelle)"
        value={brand.secondaryColor ?? ''}
        onChange={(event) =>
          setDraft({
            ...draft,
            brand: { ...brand, secondaryColor: event.target.value || undefined },
          })
        }
      />
      <TextField
        label="Logo HTTPS (optionnel)"
        type="url"
        value={brand.logoUrl ?? ''}
        onChange={(event) =>
          setDraft({ ...draft, brand: { ...brand, logoUrl: event.target.value || undefined } })
        }
      />
    </div>
  );
}

interface StepProps {
  draft: MerchantOnboardingDraft;
  setDraft: (value: MerchantOnboardingDraft) => void;
}
function StoreStep({ draft, setDraft, lockedCode }: StepProps & { lockedCode: boolean }) {
  const store = draft.store!;
  const workday = store.hours.monday[0];
  const [opensAt, setOpensAt] = useState(workday?.opensAt ?? '');
  const [closesAt, setClosesAt] = useState(workday?.closesAt ?? '');
  const updateWorkdayHours = (opensAt: string, closesAt: string) => {
    const interval = opensAt && closesAt ? [{ opensAt, closesAt }] : [];
    setDraft({
      ...draft,
      store: {
        ...store,
        hours: {
          ...store.hours,
          monday: interval,
          tuesday: interval,
          wednesday: interval,
          thursday: interval,
          friday: interval,
        },
      },
    });
  };
  return (
    <div style={{ display: 'grid', gap: spacing.md }}>
      <TextField
        label="Nom du magasin"
        required
        value={store.name}
        onChange={(event) => setDraft({ ...draft, store: { ...store, name: event.target.value } })}
      />
      <TextField
        label="Code magasin"
        required
        disabled={lockedCode}
        hint={lockedCode ? 'Le code durable est verrouillé après création.' : undefined}
        value={store.code}
        onChange={(event) => setDraft({ ...draft, store: { ...store, code: event.target.value } })}
      />
      <TextField
        label="Fuseau horaire IANA"
        required
        value={store.timezone}
        onChange={(event) =>
          setDraft({ ...draft, store: { ...store, timezone: event.target.value } })
        }
      />
      <div
        style={{
          display: 'grid',
          gap: spacing.md,
          gridTemplateColumns: 'repeat(auto-fit,minmax(12rem,1fr))',
        }}
      >
        <TextField
          label="Ouverture du lundi au vendredi"
          type="time"
          value={opensAt}
          onChange={(event) => {
            setOpensAt(event.target.value);
            updateWorkdayHours(event.target.value, closesAt);
          }}
        />
        <TextField
          label="Fermeture du lundi au vendredi"
          type="time"
          value={closesAt}
          onChange={(event) => {
            setClosesAt(event.target.value);
            updateWorkdayHours(opensAt, event.target.value);
          }}
        />
      </div>
      <p>Sans plage complète, les jours concernés restent explicitement fermés.</p>
    </div>
  );
}
function ProgramStep({
  draft,
  setDraft,
  preview,
}: StepProps & { preview: ProgramPreviewResponse | null }) {
  const program = draft.program!;
  return (
    <div style={{ display: 'grid', gap: spacing.md }}>
      <FormField label="Mode de fidélité" required>
        {(props) => (
          <select
            {...props}
            value={program.mode}
            onChange={(event) => {
              const mode = event.target.value as 'POINTS' | 'VISITS';
              setDraft({
                ...draft,
                program:
                  mode === 'POINTS'
                    ? { ...program, mode, pointsPerActivity: program.pointsPerActivity ?? 10 }
                    : { mode, timezone: program.timezone },
              });
            }}
          >
            <option value="POINTS">Points</option>
            <option value="VISITS">Visites</option>
          </select>
        )}
      </FormField>
      {program.mode === 'POINTS' ? (
        <TextField
          label="Points gagnés par activité qualifiante"
          required
          type="number"
          min={1}
          value={program.pointsPerActivity}
          onChange={(event) =>
            setDraft({
              ...draft,
              program: { ...program, pointsPerActivity: Number(event.target.value) },
            })
          }
        />
      ) : (
        <p>Une activité qualifiante ajoute exactement une visite via le moteur Program.</p>
      )}
      <TextField
        label="Fuseau du programme"
        required
        value={program.timezone}
        onChange={(event) =>
          setDraft({ ...draft, program: { ...program, timezone: event.target.value } })
        }
      />
      {preview ? (
        <Feedback tone="information">
          Preview serveur : {preview.units} {preview.mode === 'POINTS' ? 'points' : 'visite'} par
          activité.
        </Feedback>
      ) : null}
    </div>
  );
}
function RewardStep({ draft, setDraft, lockedName }: StepProps & { lockedName: boolean }) {
  const reward = draft.reward!;
  const conditionSummary = reward.conditions.kind === 'TERMS' ? reward.conditions.summary : '';
  return (
    <div style={{ display: 'grid', gap: spacing.md }}>
      <TextField
        label="Nom de l’avantage"
        required
        disabled={lockedName}
        value={reward.name}
        onChange={(event) =>
          setDraft({ ...draft, reward: { ...reward, name: event.target.value } })
        }
      />
      <TextField
        label="Description"
        required
        value={reward.description}
        onChange={(event) =>
          setDraft({ ...draft, reward: { ...reward, description: event.target.value } })
        }
      />
      <TextField
        label={`Coût en ${draft.program?.mode === 'VISITS' ? 'visites' : 'points'}`}
        required
        type="number"
        min={1}
        value={reward.costUnits}
        onChange={(event) =>
          setDraft({ ...draft, reward: { ...reward, costUnits: event.target.value } })
        }
      />
      <TextField
        label="Conditions d’utilisation (optionnelles)"
        value={conditionSummary}
        onChange={(event) =>
          setDraft({
            ...draft,
            reward: {
              ...reward,
              conditions: event.target.value
                ? { kind: 'TERMS', summary: event.target.value }
                : { kind: 'ALWAYS' },
            },
          })
        }
      />
      <FormField label="Disponibilité du premier magasin" required>
        {(props) => (
          <select
            {...props}
            value={reward.stock.mode}
            onChange={(event) =>
              setDraft({
                ...draft,
                reward: {
                  ...reward,
                  stock:
                    event.target.value === 'UNLIMITED'
                      ? { mode: 'UNLIMITED' }
                      : { mode: 'BOUNDED', quantity: '1' },
                },
              })
            }
          >
            <option value="UNLIMITED">Illimitée</option>
            <option value="BOUNDED">Stock limité</option>
          </select>
        )}
      </FormField>
      {reward.stock.mode === 'BOUNDED' ? (
        <TextField
          label="Quantité disponible"
          required
          type="number"
          min={1}
          value={reward.stock.quantity}
          onChange={(event) =>
            setDraft({
              ...draft,
              reward: { ...reward, stock: { mode: 'BOUNDED', quantity: event.target.value } },
            })
          }
        />
      ) : (
        <p>Aucune limite de quantité métier ne sera appliquée.</p>
      )}
    </div>
  );
}
function TeamStep({ draft, setDraft }: StepProps) {
  return (
    <div>
      <Feedback tone="information">
        Aucune invitation Staff réelle n’est disponible dans le socle actuel. Aucun e-mail ne sera
        collecté ni aucune invitation simulée.
      </Feedback>
      <label>
        <input
          type="checkbox"
          checked={draft.teamDeferred ?? false}
          onChange={(event) => setDraft({ ...draft, teamDeferred: event.target.checked })}
        />{' '}
        Configurer l’équipe plus tard
      </label>
    </div>
  );
}
function ReviewStep({
  readiness,
  confirmed,
  setConfirmed,
  publish,
  busy,
  accessVerified,
}: {
  readiness: OnboardingReadinessResponse | null;
  confirmed: boolean;
  setConfirmed: (value: boolean) => void;
  publish: () => void;
  busy: boolean;
  accessVerified: boolean;
}) {
  return (
    <div style={{ display: 'grid', gap: spacing.md }}>
      {readiness ? (
        <ul className="readiness-list">
          {readiness.checks.map((check) => (
            <li key={check.code}>
              <span className="readiness-list__icon" aria-hidden="true">
                {check.status === 'PASS' ? '✓' : '×'}
              </span>{' '}
              {check.detail}
            </li>
          ))}
        </ul>
      ) : (
        <LoadingState title="Vérification serveur" />
      )}
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />{' '}
        Je confirme la publication du programme et du premier avantage.
      </label>
      <Button
        aria-disabled={!readiness?.ready || !confirmed || !accessVerified}
        disabled={!readiness?.ready || !confirmed || !accessVerified}
        loading={busy}
        loadingLabel="Publication…"
        onClick={publish}
      >
        Publier mon programme
      </Button>
    </div>
  );
}
