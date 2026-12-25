'use client';

import {
  parseCreateProgramDraftRequest,
  parseUpdateProgramDraftConfigurationRequest,
  type ChallengeDefinitionListResponse,
  type EngagementSimulationRequest,
  type EngagementSimulationResponse,
  type LoyaltyProgramResponse,
  type ProgramPreviewResponse,
  type ProgramVersionListResponse,
  type ProgramVersionResponse,
  type StreakRuleListResponse,
  type TierDefinitionListResponse,
  type UpdateProgramDraftConfigurationRequest,
} from '@fideleo/contracts';
import { Feedback, Surface } from '@fideleo/ui-web';
import { useMemo, useState } from 'react';
import { StatusBadge } from '../components/page-header';

/** Récompense publiée, proposée dans les niveaux et défis. */
export interface EngagementReward {
  versionId: string;
  name: string;
  unit: 'POINTS' | 'VISITS';
}

export interface EngagementInitialData {
  rewards?: EngagementReward[];
  program: LoyaltyProgramResponse;
  versions: ProgramVersionListResponse;
  selected: ProgramVersionResponse | null;
  publishedEtag: string;
  tiers: TierDefinitionListResponse;
  challenges: ChallengeDefinitionListResponse;
  streaks: StreakRuleListResponse;
}

export class EngagementTransportError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'EngagementTransportError';
  }
}

export interface EngagementTransport {
  request<T>(path: string, init?: RequestInit): Promise<{ data: T; etag: string | null }>;
}

function transportFor(tenantId: string): EngagementTransport {
  return {
    async request<T>(path: string, init: RequestInit = {}) {
      const separator = path.includes('?') ? '&' : '?';
      const response = await fetch(
        `/engagement/api/${path}${separator}tenantId=${encodeURIComponent(tenantId)}`,
        {
          ...init,
          headers: {
            ...(init.body ? { 'content-type': 'application/json' } : {}),
            ...init.headers,
          },
        },
      );
      if (!response.ok) {
        const detail = (await response.json().catch(() => null)) as {
          code?: string;
          detail?: string;
        } | null;
        throw new EngagementTransportError(
          response.status,
          detail?.code ?? 'NETWORK_ERROR',
          detail?.detail ?? `Erreur HTTP ${response.status}.`,
        );
      }
      return { data: (await response.json()) as T, etag: response.headers.get('etag') };
    },
  };
}

type TierDraft = {
  rank: string;
  name: string;
  threshold: string;
  benefits: Array<{ rewardVersionId: string; expiresAfterDays: string }>;
};

type ChallengeDraft = {
  id: string;
  name: string;
  metric: 'ACTIVITY_COUNT' | 'EARNED_UNITS';
  target: string;
  startsAt: string;
  endsAt: string;
  bonusUnits: string;
  rewardVersionId: string;
  rewardExpiresAfterDays: string;
  originalStartsAt: string | null;
  originalEndsAt: string | null;
};

type StreakDraft = {
  id: string;
  name: string;
  period: 'DAILY' | 'WEEKLY';
  timezone: string;
  targetPeriods: string;
  bonusUnits: string;
};

type BaseDraft = {
  mode: 'POINTS' | 'VISITS';
  timezone: string;
  effectiveFrom: string;
  earningUnits: string;
};

type DirtySections = {
  base: boolean;
  tiers: boolean;
  challenges: boolean;
  streaks: boolean;
};

export function localDateTimeInput(value: string): string {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return '';
  const localWallClock = new Date(instant.getTime() - instant.getTimezoneOffset() * 60_000);
  return localWallClock.toISOString().slice(0, 16);
}

function localDateTimeInstant(value: string, originalInstant?: string | null): string | null {
  if (!value) return null;
  if (originalInstant && localDateTimeInput(originalInstant) === value) return originalInstant;
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  const parsedInstant = instant.toISOString();
  return localDateTimeInput(parsedInstant) === value ? parsedInstant : null;
}

function rewardExpiryDays(value: string): number | null {
  if (value === '') return null;
  const days = Number(value);
  if (!Number.isFinite(days) || !Number.isInteger(days) || days < 1 || days > 36_500) {
    throw new EngagementTransportError(
      422,
      'BENEFIT_INVALID',
      'La durée de validité doit être un nombre entier de 1 à 36 500 jours.',
    );
  }
  return days;
}

function examplePeriods(period: 'DAILY' | 'WEEKLY' = 'DAILY') {
  return (
    period === 'WEEKLY'
      ? ['2026-10-19', '2026-10-26', '2026-11-02']
      : ['2026-10-24', '2026-10-25', '2026-10-26']
  ).map((periodStartLocal) => ({ periodStartLocal, success: true }));
}

function messageFor(error: unknown): string {
  if (error instanceof EngagementTransportError) {
    if (error.status === 412) return `Conflit de publication (412) : ${error.message}`;
    if (error.status === 422) return `Configuration refusée (422) : ${error.message}`;
    return error.message;
  }
  if (error instanceof Error && error.message.startsWith('Simulation Engagement calculée.')) {
    return error.message;
  }
  if (error instanceof Error && error.message.startsWith('Version publiée et verrouillée.')) {
    return error.message;
  }
  return 'Réseau indisponible. La saisie est conservée ; réessayez.';
}

const versionStatusLabels = {
  DRAFT: 'Brouillon',
  PUBLISHED: 'Publiée',
  RETIRED: 'Retirée',
} as const;

/** Récompenses publiées du catalogue, choisies par leur nom plutôt que par leur identifiant. */
function RewardChoice({
  rewards,
  value,
  onChange,
}: {
  rewards: EngagementReward[];
  value: string;
  onChange: (rewardVersionId: string) => void;
}) {
  return (
    <select value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">Aucune</option>
      {value && !rewards.some((reward) => reward.versionId === value) ? (
        <option value={value}>Récompense déjà choisie</option>
      ) : null}
      {rewards.map((reward) => (
        <option key={reward.versionId} value={reward.versionId}>
          {reward.name}
        </option>
      ))}
    </select>
  );
}

function MutationFeedback({ message, error }: { message: string; error: boolean }) {
  if (!message) return null;
  return <Feedback tone={error ? 'error' : 'success'}>{message}</Feedback>;
}

export function EngagementConsole({
  tenantId,
  initial,
  transport: suppliedTransport,
}: {
  tenantId: string;
  initial: EngagementInitialData;
  transport?: EngagementTransport;
}) {
  const transport = useMemo(
    () => suppliedTransport ?? transportFor(tenantId),
    [suppliedTransport, tenantId],
  );
  const [version, setVersion] = useState(initial.selected);
  const [versions, setVersions] = useState(initial.versions.items);
  const [etag, setEtag] = useState(initial.publishedEtag);
  const [tiers, setTiers] = useState<TierDraft[]>(
    initial.tiers.items.map((item) => ({
      rank: String(item.rank),
      name: item.name,
      threshold: item.threshold,
      benefits: item.benefits.map((benefit) => ({
        rewardVersionId: benefit.rewardVersionId,
        expiresAfterDays: benefit.expiresAfterDays?.toString() ?? '',
      })),
    })),
  );
  const [challenges, setChallenges] = useState<ChallengeDraft[]>(
    initial.challenges.items.map((item) => ({
      id: item.id,
      name: item.name,
      metric: item.metric,
      target: item.target,
      startsAt: localDateTimeInput(item.startsAt),
      endsAt: localDateTimeInput(item.endsAt),
      bonusUnits: item.bonusUnits,
      rewardVersionId: item.rewardVersionId ?? '',
      rewardExpiresAfterDays: item.rewardExpiresAfterDays?.toString() ?? '',
      originalStartsAt: item.startsAt,
      originalEndsAt: item.endsAt,
    })),
  );
  const [streaks, setStreaks] = useState<StreakDraft[]>(
    initial.streaks.items.map((item) => ({
      id: item.id,
      name: item.name,
      period: item.period,
      timezone: item.timezone,
      targetPeriods: String(item.targetPeriods),
      bonusUnits: item.bonusUnits,
    })),
  );
  const [base, setBase] = useState<BaseDraft>({
    mode: version?.mode ?? 'POINTS',
    timezone: version?.timezone ?? 'UTC',
    effectiveFrom: version
      ? localDateTimeInput(version.effectiveFrom)
      : localDateTimeInput(new Date().toISOString()),
    earningUnits:
      version?.rules[0]?.config.type === 'FIXED_POINTS'
        ? String(version.rules[0].config.units)
        : '1',
  });
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [noticeError, setNoticeError] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [tierUnits, setTierUnits] = useState('0');
  const [challengeId, setChallengeId] = useState(initial.challenges.items[0]?.id ?? '');
  const [challengeAt, setChallengeAt] = useState(
    initial.challenges.items[0]
      ? localDateTimeInput(initial.challenges.items[0].startsAt)
      : '2026-10-01T12:00',
  );
  const [activityCount, setActivityCount] = useState('1');
  const [earnedUnits, setEarnedUnits] = useState('1');
  const [streakId, setStreakId] = useState(initial.streaks.items[0]?.id ?? '');
  const [periods, setPeriods] = useState(
    examplePeriods(initial.streaks.items[0]?.period ?? 'DAILY'),
  );
  const [programPreview, setProgramPreview] = useState<ProgramPreviewResponse | null>(null);
  const [simulation, setSimulation] = useState<EngagementSimulationResponse | null>(null);
  const [draftPreviewEtag, setDraftPreviewEtag] = useState<string | null>(null);
  const [dirty, setDirty] = useState<DirtySections>({
    base: false,
    tiers: false,
    challenges: false,
    streaks: false,
  });
  const editable = version?.status === 'DRAFT';
  const hasUnsavedConfiguration = Object.values(dirty).some(Boolean);
  const hasFreshSimulation = programPreview !== null && simulation !== null;

  const editBase: typeof setBase = (update) => {
    setProgramPreview(null);
    setSimulation(null);
    setDraftPreviewEtag(null);
    setDirty((current) => ({ ...current, base: true }));
    setBase(update);
  };
  const invalidateSimulation = () => {
    setProgramPreview(null);
    setSimulation(null);
    setDraftPreviewEtag(null);
  };
  const synchronizeStreakTimezones = (timezone: string) => {
    if (!streaks.some((item) => item.timezone !== timezone)) return;
    setStreaks((current) => current.map((item) => ({ ...item, timezone })));
    setDirty((current) => ({ ...current, streaks: true }));
  };
  const reconcileBenefitsForMode = (mode: BaseDraft['mode']) => {
    if (mode === base.mode) return;
    const hasTierBenefits = tiers.some((tier) =>
      tier.benefits.some((benefit) => benefit.rewardVersionId !== ''),
    );
    const hasChallengeBenefits = challenges.some((challenge) => challenge.rewardVersionId !== '');
    if (hasTierBenefits) {
      setTiers((current) =>
        current.map((tier) => ({
          ...tier,
          benefits: tier.benefits.map((benefit) => ({
            ...benefit,
            rewardVersionId: '',
            expiresAfterDays: '',
          })),
        })),
      );
      setDirty((current) => ({ ...current, tiers: true }));
    }
    if (hasChallengeBenefits) {
      setChallenges((current) =>
        current.map((challenge) => ({
          ...challenge,
          rewardVersionId: '',
          rewardExpiresAfterDays: '',
        })),
      );
      setDirty((current) => ({ ...current, challenges: true }));
    }
    if (hasTierBenefits || hasChallengeBenefits) {
      setNoticeError(false);
      setNotice(
        'Mode modifié : les récompenses des niveaux et défis ont été retirées. Choisissez-en de nouvelles, puis enregistrez ces parties.',
      );
    }
  };
  const editTiers: typeof setTiers = (update) => {
    setProgramPreview(null);
    setSimulation(null);
    setDraftPreviewEtag(null);
    setDirty((current) => ({ ...current, tiers: true }));
    setTiers(update);
  };
  const editChallenges: typeof setChallenges = (update) => {
    setProgramPreview(null);
    setSimulation(null);
    setDraftPreviewEtag(null);
    setDirty((current) => ({ ...current, challenges: true }));
    setChallenges(update);
  };
  const editStreaks: typeof setStreaks = (update) => {
    setProgramPreview(null);
    setSimulation(null);
    setDraftPreviewEtag(null);
    setDirty((current) => ({ ...current, streaks: true }));
    setStreaks(update);
  };

  const run = async (key: string, operation: () => Promise<void>, success: string) => {
    setPending(key);
    setNotice('');
    try {
      await operation();
      setNoticeError(false);
      setNotice(success);
    } catch (error) {
      setNoticeError(true);
      setNotice(messageFor(error));
    } finally {
      setPending(null);
    }
  };

  const versionPath = version
    ? `programs/${initial.program.id}/versions/${version.id}`
    : `programs/${initial.program.id}/versions`;

  const createDraft = () =>
    run(
      'create',
      async () => {
        const effectiveFrom = localDateTimeInstant(base.effectiveFrom, version?.effectiveFrom);
        if (!effectiveFrom) {
          throw new EngagementTransportError(
            422,
            'VALIDATION_FAILED',
            'Vérifiez le fuseau horaire et la prise d’effet.',
          );
        }
        const payload = {
          mode: base.mode,
          timezone: base.timezone,
          effectiveFrom,
          expirationPolicy: { kind: 'NEVER' as const },
        };
        try {
          parseCreateProgramDraftRequest(payload);
        } catch {
          throw new EngagementTransportError(
            422,
            'VALIDATION_FAILED',
            'Vérifiez le fuseau horaire et la prise d’effet.',
          );
        }
        const created = await transport.request<ProgramVersionResponse>(
          `programs/${initial.program.id}/versions`,
          {
            method: 'POST',
            body: JSON.stringify(payload),
          },
        );
        setVersion(created.data);
        window.location.assign(
          `/engagement?tenantId=${encodeURIComponent(tenantId)}&versionId=${created.data.id}`,
        );
      },
      'Brouillon créé. Réglez le gain, puis les niveaux, défis et séries.',
    );

  const saveBase = () =>
    run(
      'base',
      async () => {
        if (!version) return;
        let configurationPayload: UpdateProgramDraftConfigurationRequest;
        try {
          const effectiveFrom = localDateTimeInstant(base.effectiveFrom, version.effectiveFrom);
          if (!effectiveFrom) throw new Error('invalid effective date');
          const configuredRules = version.rules.map((rule, index) => ({
            priority: rule.priority,
            trigger: rule.trigger,
            config:
              base.mode === 'POINTS'
                ? {
                    type: 'FIXED_POINTS' as const,
                    units:
                      index === 0 || rule.config.type !== 'FIXED_POINTS'
                        ? Number(base.earningUnits)
                        : rule.config.units,
                  }
                : { type: 'FIXED_VISIT' as const },
          }));
          configurationPayload = {
            mode: base.mode,
            timezone: base.timezone,
            effectiveFrom,
            expirationPolicy: version.expirationPolicy,
            rules:
              configuredRules.length > 0
                ? configuredRules
                : [
                    {
                      priority: 1,
                      trigger: 'QUALIFYING_ACTIVITY',
                      config:
                        base.mode === 'POINTS'
                          ? { type: 'FIXED_POINTS', units: Number(base.earningUnits) }
                          : { type: 'FIXED_VISIT' },
                    },
                  ],
          };
          parseUpdateProgramDraftConfigurationRequest(configurationPayload);
        } catch {
          throw new EngagementTransportError(
            422,
            'VALIDATION_FAILED',
            'Vérifiez le fuseau horaire, la prise d’effet et les points entiers (1 à 1 000 000).',
          );
        }
        const configured = await transport.request<ProgramVersionResponse>(
          `${versionPath}/configuration`,
          {
            method: 'PUT',
            body: JSON.stringify(configurationPayload),
          },
        );
        setVersion(configured.data);
        setDirty((current) => ({ ...current, base: false }));
      },
      'Gain de base enregistré.',
    );

  const saveTiers = () =>
    run(
      'tiers',
      async () => {
        const saved = await transport.request<TierDefinitionListResponse>(`${versionPath}/tiers`, {
          method: 'PUT',
          body: JSON.stringify({
            tiers: tiers.map((tier) => ({
              rank: Number(tier.rank),
              name: tier.name,
              threshold: tier.threshold,
              windowDays: 365,
              benefits: tier.benefits
                .filter((benefit) => benefit.rewardVersionId)
                .map((benefit) => ({
                  type: 'REWARD_GRANT',
                  rewardVersionId: benefit.rewardVersionId,
                  expiresAfterDays: rewardExpiryDays(benefit.expiresAfterDays),
                })),
            })),
          }),
        });
        setTiers(
          saved.data.items.map((item) => ({
            rank: String(item.rank),
            name: item.name,
            threshold: item.threshold,
            benefits: item.benefits.map((benefit) => ({
              rewardVersionId: benefit.rewardVersionId,
              expiresAfterDays: benefit.expiresAfterDays?.toString() ?? '',
            })),
          })),
        );
        setDirty((current) => ({ ...current, tiers: false }));
      },
      'Niveaux enregistrés.',
    );

  const saveChallenges = () =>
    run(
      'challenges',
      async () => {
        const payloadChallenges = challenges.map((challenge) => {
          const startsAt = localDateTimeInstant(challenge.startsAt, challenge.originalStartsAt);
          const endsAt = localDateTimeInstant(challenge.endsAt, challenge.originalEndsAt);
          if (!startsAt || !endsAt || new Date(startsAt).getTime() >= new Date(endsAt).getTime()) {
            throw new EngagementTransportError(
              422,
              'CHALLENGE_INVALID',
              'Vérifiez les dates de début et de fin du challenge ; la fin doit être postérieure au début.',
            );
          }
          return {
            name: challenge.name,
            metric: challenge.metric,
            target: challenge.target,
            startsAt,
            endsAt,
            bonusUnits: challenge.bonusUnits,
            rewardVersionId: challenge.rewardVersionId || null,
            rewardExpiresAfterDays: challenge.rewardVersionId
              ? rewardExpiryDays(challenge.rewardExpiresAfterDays)
              : null,
          };
        });
        const saved = await transport.request<ChallengeDefinitionListResponse>(
          `${versionPath}/challenges`,
          {
            method: 'PUT',
            body: JSON.stringify({ challenges: payloadChallenges }),
          },
        );
        setChallenges(
          saved.data.items.map((item) => ({
            id: item.id,
            name: item.name,
            metric: item.metric,
            target: item.target,
            startsAt: localDateTimeInput(item.startsAt),
            endsAt: localDateTimeInput(item.endsAt),
            bonusUnits: item.bonusUnits,
            rewardVersionId: item.rewardVersionId ?? '',
            rewardExpiresAfterDays: item.rewardExpiresAfterDays?.toString() ?? '',
            originalStartsAt: item.startsAt,
            originalEndsAt: item.endsAt,
          })),
        );
        setChallengeId(saved.data.items[0]?.id ?? '');
        setDirty((current) => ({ ...current, challenges: false }));
      },
      'Défis enregistrés.',
    );

  const saveStreaks = () =>
    run(
      'streaks',
      async () => {
        const saved = await transport.request<StreakRuleListResponse>(`${versionPath}/streaks`, {
          method: 'PUT',
          body: JSON.stringify({
            rules: streaks.map((streak) => ({
              name: streak.name,
              period: streak.period,
              timezone: streak.timezone,
              targetPeriods: Number(streak.targetPeriods),
              bonusUnits: streak.bonusUnits,
            })),
          }),
        });
        setStreaks(
          saved.data.items.map((item) => ({
            id: item.id,
            name: item.name,
            period: item.period,
            timezone: item.timezone,
            targetPeriods: String(item.targetPeriods),
            bonusUnits: item.bonusUnits,
          })),
        );
        setStreakId(saved.data.items[0]?.id ?? '');
        setDirty((current) => ({ ...current, streaks: false }));
      },
      'Séries enregistrées.',
    );

  const simulate = () =>
    run(
      'simulation',
      async () => {
        if (!version) return;
        invalidateSimulation();
        const selectedChallenge = challenges.find((item) => item.id === challengeId);
        const challengeOccurredAt = challengeId
          ? localDateTimeInstant(challengeAt, selectedChallenge?.originalStartsAt)
          : null;
        if (challengeId && !challengeOccurredAt) {
          throw new EngagementTransportError(
            422,
            'SIMULATION_INVALID',
            'Vérifiez la date du passage à simuler.',
          );
        }
        const input: EngagementSimulationRequest = {
          tier: { qualifyingUnits: tierUnits },
          ...(challengeId
            ? {
                challenge: {
                  challengeDefinitionId: challengeId,
                  occurredAt: challengeOccurredAt!,
                  activityCount,
                  earnedUnits,
                },
              }
            : {}),
          ...(streakId ? { streak: { streakRuleId: streakId, periods } } : {}),
        };
        const [program, engagement] = await Promise.allSettled([
          transport.request<ProgramPreviewResponse>(`${versionPath}/preview`, { method: 'POST' }),
          transport.request<EngagementSimulationResponse>(`${versionPath}/engagement-simulation`, {
            method: 'POST',
            body: JSON.stringify(input),
          }),
        ]);
        if (engagement.status === 'rejected') throw engagement.reason;
        if (program.status === 'rejected') {
          setProgramPreview(null);
          setSimulation(null);
          setDraftPreviewEtag(null);
          throw new Error(
            `Le gain de base n’a pas pu être calculé : ${messageFor(program.reason)}`,
          );
        }
        if (
          !program.value.etag ||
          !engagement.value.etag ||
          program.value.etag !== engagement.value.etag
        ) {
          setProgramPreview(null);
          setSimulation(null);
          setDraftPreviewEtag(null);
          throw new EngagementTransportError(
            412,
            'PROGRAM_VERSION_PRECONDITION_FAILED',
            'Le brouillon a changé pendant la simulation. Relancez-la avant de publier.',
          );
        }
        setProgramPreview(program.value.data);
        setSimulation(engagement.value.data);
        setDraftPreviewEtag(program.value.etag);
      },
      'Simulation terminée. Rien n’a été modifié pour vos clients.',
    );

  const publish = () =>
    run(
      'publication',
      async () => {
        if (
          !version ||
          !confirmed ||
          hasUnsavedConfiguration ||
          !hasFreshSimulation ||
          !draftPreviewEtag
        )
          return;
        if (Date.parse(version.effectiveFrom) > Date.now())
          throw new EngagementTransportError(
            422,
            'PROGRAM_INVALID',
            'La prise d’effet est dans le futur : votre commerce serait sans règles d’ici là. Mettez la date du jour, ou publiez ce jour-là.',
          );
        const published = await transport.request<ProgramVersionResponse>(
          `${versionPath}/publication`,
          {
            method: 'POST',
            headers: { 'if-match': etag, 'if-draft-match': draftPreviewEtag },
          },
        );
        setEtag(published.etag ?? `"published-${published.data.version}"`);
        setVersion(published.data);
        setVersions((current) =>
          current.map((item) =>
            item.id === published.data.id
              ? published.data
              : item.status === 'PUBLISHED'
                ? { ...item, status: 'RETIRED', retiredAt: published.data.publishedAt }
                : item,
          ),
        );
        setConfirmed(false);
        try {
          const [reread, listed] = await Promise.all([
            transport.request<ProgramVersionResponse>(versionPath),
            transport.request<ProgramVersionListResponse>(
              `programs/${initial.program.id}/versions`,
            ),
          ]);
          setVersion(reread.data);
          setVersions(listed.data.items);
        } catch {
          throw new Error(
            'Version publiée et verrouillée. L’affichage n’a pas pu être mis à jour : rechargez la page.',
          );
        }
      },
      'Version publiée. Elle ne se modifie plus ; préparez une nouvelle version pour changer les règles.',
    );

  return (
    <div className="engagement-console">
      <Surface elevated>
        <div className="engagement-version-header">
          <div>
            <p className="page-header__eyebrow">{initial.program.name}</p>
            <h2>Versions du programme</h2>
          </div>
          {version ? (
            <StatusBadge
              tone={
                version.status === 'DRAFT'
                  ? 'warning'
                  : version.status === 'PUBLISHED'
                    ? 'success'
                    : 'muted'
              }
            >
              {versionStatusLabels[version.status]} · version {version.version}
            </StatusBadge>
          ) : null}
        </div>
        <nav aria-label="Versions du programme" className="engagement-version-list">
          {versions.map((item) => (
            <a
              aria-current={item.id === version?.id ? 'page' : undefined}
              href={`/engagement?tenantId=${encodeURIComponent(tenantId)}&versionId=${item.id}`}
              key={item.id}
            >
              Version {item.version} · {versionStatusLabels[item.status]}
            </a>
          ))}
        </nav>
        {!editable ? (
          <Feedback tone="information">
            Une version publiée ou retirée ne se modifie plus : vos clients gardent les règles
            annoncées.
          </Feedback>
        ) : null}
      </Surface>

      <MutationFeedback message={notice} error={noticeError} />

      {version && !editable && !versions.some((item) => item.status === 'DRAFT') ? (
        <Surface>
          <h2>Nouvelle version</h2>
          <p>
            Repartez des réglages affichés, puis modifiez les niveaux, défis et séries. Rien ne
            change pour vos clients avant la publication.
          </p>
          <button type="button" disabled={pending !== null} onClick={() => void createDraft()}>
            {pending === 'create' ? 'Création…' : 'Préparer une nouvelle version'}
          </button>
        </Surface>
      ) : null}

      {!version ? (
        <Surface>
          <h2>Créer le programme</h2>
          <BaseFields
            value={base}
            setValue={editBase}
            onModeChange={reconcileBenefitsForMode}
            onTimezoneChange={synchronizeStreakTimezones}
            disabled={pending !== null}
          />
          <button type="button" disabled={pending !== null} onClick={() => void createDraft()}>
            {pending === 'create' ? 'Création…' : 'Créer le brouillon'}
          </button>
        </Surface>
      ) : (
        <>
          <Surface>
            <h2>Programme et gain de base</h2>
            <BaseFields
              value={base}
              setValue={editBase}
              onModeChange={reconcileBenefitsForMode}
              onTimezoneChange={synchronizeStreakTimezones}
              disabled={!editable || pending !== null}
            />
            {editable ? (
              <button type="button" disabled={pending !== null} onClick={() => void saveBase()}>
                {pending === 'base' ? 'Enregistrement…' : 'Enregistrer le brouillon'}
              </button>
            ) : null}
          </Surface>

          <TierEditor
            rewards={(initial.rewards ?? []).filter((reward) => reward.unit === base.mode)}
            items={tiers}
            setItems={editTiers}
            editable={editable}
            pending={pending}
            save={saveTiers}
          />
          <ChallengeEditor
            rewards={(initial.rewards ?? []).filter((reward) => reward.unit === base.mode)}
            items={challenges}
            setItems={editChallenges}
            editable={editable}
            pending={pending}
            save={saveChallenges}
          />
          <StreakEditor
            items={streaks}
            setItems={editStreaks}
            programTimezone={base.timezone}
            editable={editable}
            pending={pending}
            save={saveStreaks}
          />

          <Surface>
            <h2>Simulation</h2>
            <p>
              Essayez vos règles sur un client imaginaire. Aucun point ni récompense n’est créé.
            </p>
            <div className="engagement-form-grid">
              <label>
                Points ou visites gagnés sur 365 jours
                <input
                  inputMode="numeric"
                  min="0"
                  value={tierUnits}
                  onChange={(event) => {
                    invalidateSimulation();
                    setTierUnits(event.target.value);
                  }}
                />
              </label>
              <label>
                Défi à simuler
                <select
                  value={challengeId}
                  onChange={(event) => {
                    invalidateSimulation();
                    const nextId = event.target.value;
                    setChallengeId(nextId);
                    const selected = challenges.find((item) => item.id === nextId);
                    if (selected) setChallengeAt(selected.startsAt);
                  }}
                >
                  <option value="">Aucun</option>
                  {challenges
                    .filter((item) => item.id)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Date et heure du passage
                <input
                  type="datetime-local"
                  value={challengeAt}
                  onChange={(event) => {
                    invalidateSimulation();
                    setChallengeAt(event.target.value);
                  }}
                />
              </label>
              <label>
                Nombre de passages
                <input
                  inputMode="numeric"
                  min="0"
                  value={activityCount}
                  onChange={(event) => {
                    invalidateSimulation();
                    setActivityCount(event.target.value);
                  }}
                />
              </label>
              <label>
                Points ou visites gagnés pendant le défi
                <input
                  inputMode="numeric"
                  min="0"
                  value={earnedUnits}
                  onChange={(event) => {
                    invalidateSimulation();
                    setEarnedUnits(event.target.value);
                  }}
                />
              </label>
              <label>
                Série à simuler
                <select
                  value={streakId}
                  onChange={(event) => {
                    invalidateSimulation();
                    setStreakId(event.target.value);
                    const selected = streaks.find((item) => item.id === event.target.value);
                    if (selected) setPeriods(examplePeriods(selected.period));
                  }}
                >
                  <option value="">Aucun</option>
                  {streaks
                    .filter((item) => item.id)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            <fieldset>
              <legend>Jours ou semaines de la série</legend>
              {periods.map((period, index) => (
                <div className="engagement-inline-row" key={`${index}-${period.periodStartLocal}`}>
                  <label>
                    Début
                    <input
                      type="date"
                      value={period.periodStartLocal}
                      onChange={(event) => {
                        invalidateSimulation();
                        setPeriods((current) =>
                          current.map((item, currentIndex) =>
                            currentIndex === index
                              ? { ...item, periodStartLocal: event.target.value }
                              : item,
                          ),
                        );
                      }}
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={period.success}
                      onChange={(event) => {
                        invalidateSimulation();
                        setPeriods((current) =>
                          current.map((item, currentIndex) =>
                            currentIndex === index
                              ? { ...item, success: event.target.checked }
                              : item,
                          ),
                        );
                      }}
                    />
                    Le client est venu
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      invalidateSimulation();
                      setPeriods((current) =>
                        current.filter((_, currentIndex) => currentIndex !== index),
                      );
                    }}
                  >
                    Retirer
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => {
                  invalidateSimulation();
                  setPeriods((current) => [...current, { periodStartLocal: '', success: true }]);
                }}
              >
                Ajouter une période
              </button>
            </fieldset>
            <button
              type="button"
              disabled={!editable || pending !== null || hasUnsavedConfiguration}
              onClick={() => void simulate()}
            >
              {pending === 'simulation' ? 'Simulation…' : 'Lancer la simulation'}
            </button>
            {programPreview ? (
              <div className="engagement-result" role="status">
                <h3>Gain de base</h3>
                <p>
                  {programPreview.units} {programPreview.mode === 'POINTS' ? 'points' : 'visite'}{' '}
                  par passage.
                </p>
              </div>
            ) : null}
            {simulation ? <SimulationResult value={simulation} /> : null}
          </Surface>

          <Surface elevated>
            <h2>Publication</h2>
            <p>
              Dès la publication, les nouvelles règles s’appliquent aux passages à venir.
              L’historique de vos clients ne change pas.
            </p>
            {editable && hasUnsavedConfiguration ? (
              <Feedback tone="warning">
                Enregistrez chaque section modifiée avant de publier cette version.
              </Feedback>
            ) : null}
            {editable && !hasUnsavedConfiguration && !hasFreshSimulation ? (
              <Feedback tone="warning">
                Lancez une nouvelle simulation avant de publier cette version.
              </Feedback>
            ) : null}
            {editable ? (
              <>
                <label className="engagement-confirmation">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  Je confirme la publication de cette version. Elle ne pourra plus être modifiée.
                </label>
                <button
                  type="button"
                  disabled={
                    !confirmed || pending !== null || hasUnsavedConfiguration || !hasFreshSimulation
                  }
                  onClick={() => void publish()}
                >
                  {pending === 'publication' ? 'Publication…' : 'Publier cette version'}
                </button>
              </>
            ) : (
              <p>Cette version est déjà publiée ou retirée.</p>
            )}
          </Surface>
        </>
      )}
    </div>
  );
}

function BaseFields({
  value,
  setValue,
  onModeChange,
  onTimezoneChange,
  disabled,
}: {
  value: BaseDraft;
  setValue: React.Dispatch<React.SetStateAction<typeof value>>;
  onModeChange: (mode: BaseDraft['mode']) => void;
  onTimezoneChange: (timezone: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="engagement-form-grid">
      <label>
        Mode
        <select
          disabled={disabled}
          value={value.mode}
          onChange={(event) => {
            const mode = event.target.value as BaseDraft['mode'];
            setValue((current) => ({
              ...current,
              mode,
            }));
            onModeChange(mode);
          }}
        >
          <option value="POINTS">Points</option>
          <option value="VISITS">Visites</option>
        </select>
      </label>
      <label>
        Fuseau horaire
        <input
          disabled={disabled}
          required
          value={value.timezone}
          onChange={(event) => {
            setValue((current) => ({ ...current, timezone: event.target.value }));
            onTimezoneChange(event.target.value);
          }}
        />
      </label>
      <label>
        Prise d’effet
        <input
          disabled={disabled}
          required
          type="datetime-local"
          value={value.effectiveFrom}
          onChange={(event) =>
            setValue((current) => ({ ...current, effectiveFrom: event.target.value }))
          }
        />
      </label>
      {value.mode === 'POINTS' ? (
        <label>
          Points par passage
          <input
            disabled={disabled}
            required
            inputMode="numeric"
            min="1"
            value={value.earningUnits}
            onChange={(event) =>
              setValue((current) => ({ ...current, earningUnits: event.target.value }))
            }
          />
        </label>
      ) : (
        <p>Chaque passage compte pour une visite.</p>
      )}
    </div>
  );
}

function TierEditor({
  items,
  setItems,
  rewards,
  editable,
  pending,
  save,
}: {
  items: TierDraft[];
  setItems: React.Dispatch<React.SetStateAction<TierDraft[]>>;
  rewards: EngagementReward[];
  editable: boolean;
  pending: string | null;
  save: () => void;
}) {
  return (
    <Surface>
      <h2>Niveaux (sur les 365 derniers jours)</h2>
      <p>Donnez à chaque niveau un rang différent et un seuil plus élevé que le précédent.</p>
      {items.length === 0 ? <p>Aucun niveau configuré.</p> : null}
      {items.map((tier, index) => (
        <fieldset key={index} disabled={!editable || pending !== null}>
          <legend>Niveau {index + 1}</legend>
          <div className="engagement-form-grid">
            <label>
              Rang
              <input
                required
                inputMode="numeric"
                min="1"
                value={tier.rank}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((item, currentIndex) =>
                      currentIndex === index ? { ...item, rank: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
            <label>
              Nom
              <input
                required
                value={tier.name}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((item, currentIndex) =>
                      currentIndex === index ? { ...item, name: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
            <label>
              Seuil
              <input
                required
                inputMode="numeric"
                min="0"
                value={tier.threshold}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((item, currentIndex) =>
                      currentIndex === index ? { ...item, threshold: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
            <label>
              Fenêtre
              <input readOnly value="365 jours" />
            </label>
          </div>
          {tier.benefits.map((benefit, benefitIndex) => (
            <div className="engagement-inline-row" key={benefitIndex}>
              <label>
                Récompense offerte
                <RewardChoice
                  rewards={rewards}
                  value={benefit.rewardVersionId}
                  onChange={(rewardVersionId) =>
                    setItems((current) =>
                      current.map((item, currentIndex) =>
                        currentIndex === index
                          ? {
                              ...item,
                              benefits: item.benefits.map((entry, entryIndex) =>
                                entryIndex === benefitIndex ? { ...entry, rewardVersionId } : entry,
                              ),
                            }
                          : item,
                      ),
                    )
                  }
                />
              </label>
              <label>
                Valable pendant (jours)
                <input
                  inputMode="numeric"
                  min="1"
                  value={benefit.expiresAfterDays}
                  onChange={(event) =>
                    setItems((current) =>
                      current.map((item, currentIndex) =>
                        currentIndex === index
                          ? {
                              ...item,
                              benefits: item.benefits.map((entry, entryIndex) =>
                                entryIndex === benefitIndex
                                  ? { ...entry, expiresAfterDays: event.target.value }
                                  : entry,
                              ),
                            }
                          : item,
                      ),
                    )
                  }
                />
              </label>
              <button
                type="button"
                onClick={() =>
                  setItems((current) =>
                    current.map((item, currentIndex) =>
                      currentIndex === index
                        ? {
                            ...item,
                            benefits: item.benefits.filter(
                              (_, entryIndex) => entryIndex !== benefitIndex,
                            ),
                          }
                        : item,
                    ),
                  )
                }
              >
                Retirer l’avantage
              </button>
            </div>
          ))}
          {editable ? (
            <div className="engagement-inline-row">
              <button
                type="button"
                onClick={() =>
                  setItems((current) =>
                    current.map((item, currentIndex) =>
                      currentIndex === index
                        ? {
                            ...item,
                            benefits: [
                              ...item.benefits,
                              { rewardVersionId: '', expiresAfterDays: '' },
                            ],
                          }
                        : item,
                    ),
                  )
                }
              >
                Ajouter un avantage
              </button>
              <button
                type="button"
                onClick={() =>
                  setItems((current) => current.filter((_, currentIndex) => currentIndex !== index))
                }
              >
                Retirer le niveau
              </button>
            </div>
          ) : null}
        </fieldset>
      ))}
      {editable ? (
        <div className="engagement-actions">
          <button
            type="button"
            disabled={pending !== null}
            onClick={() =>
              setItems((current) => [
                ...current,
                { rank: String(current.length + 1), name: '', threshold: '0', benefits: [] },
              ])
            }
          >
            Ajouter un niveau
          </button>
          <button type="button" disabled={pending !== null} onClick={() => void save()}>
            {pending === 'tiers' ? 'Enregistrement…' : 'Enregistrer les niveaux'}
          </button>
        </div>
      ) : null}
    </Surface>
  );
}

function ChallengeEditor({
  items,
  setItems,
  rewards,
  editable,
  pending,
  save,
}: {
  items: ChallengeDraft[];
  setItems: React.Dispatch<React.SetStateAction<ChallengeDraft[]>>;
  rewards: EngagementReward[];
  editable: boolean;
  pending: string | null;
  save: () => void;
}) {
  return (
    <Surface>
      <h2>Défis avec dates</h2>
      <p>
        Le défi compte les passages entre le début et la fin. Un retour ou une correction peut le
        faire perdre.
      </p>
      {items.length === 0 ? <p>Aucun défi.</p> : null}
      {items.map((item, index) => (
        <fieldset key={index} disabled={!editable || pending !== null}>
          <legend>Défi {index + 1}</legend>
          <div className="engagement-form-grid">
            <label>
              Nom
              <input
                required
                value={item.name}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index ? { ...entry, name: event.target.value } : entry,
                    ),
                  )
                }
              />
            </label>
            <label>
              Ce qui compte
              <select
                value={item.metric}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index
                        ? { ...entry, metric: event.target.value as ChallengeDraft['metric'] }
                        : entry,
                    ),
                  )
                }
              >
                <option value="ACTIVITY_COUNT">Nombre de passages</option>
                <option value="EARNED_UNITS">Points ou visites gagnés</option>
              </select>
            </label>
            <label>
              Cible
              <input
                required
                inputMode="numeric"
                min="1"
                value={item.target}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index ? { ...entry, target: event.target.value } : entry,
                    ),
                  )
                }
              />
            </label>
            <label>
              Début
              <input
                required
                type="datetime-local"
                value={item.startsAt}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index ? { ...entry, startsAt: event.target.value } : entry,
                    ),
                  )
                }
              />
            </label>
            <label>
              Fin
              <input
                required
                type="datetime-local"
                value={item.endsAt}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index ? { ...entry, endsAt: event.target.value } : entry,
                    ),
                  )
                }
              />
            </label>
            <label>
              Bonus (points ou visites)
              <input
                inputMode="numeric"
                min="0"
                value={item.bonusUnits}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index ? { ...entry, bonusUnits: event.target.value } : entry,
                    ),
                  )
                }
              />
            </label>
            <label>
              Récompense offerte (facultatif)
              <RewardChoice
                rewards={rewards}
                value={item.rewardVersionId}
                onChange={(rewardVersionId) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index ? { ...entry, rewardVersionId } : entry,
                    ),
                  )
                }
              />
            </label>
            <label>
              Valable pendant (jours)
              <input
                disabled={!item.rewardVersionId}
                inputMode="numeric"
                min="1"
                value={item.rewardExpiresAfterDays}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index
                        ? { ...entry, rewardExpiresAfterDays: event.target.value }
                        : entry,
                    ),
                  )
                }
              />
            </label>
          </div>
          {editable ? (
            <button
              type="button"
              onClick={() =>
                setItems((current) => current.filter((_, currentIndex) => currentIndex !== index))
              }
            >
              Retirer le défi
            </button>
          ) : null}
        </fieldset>
      ))}
      {editable ? (
        <div className="engagement-actions">
          <button
            type="button"
            disabled={pending !== null}
            onClick={() =>
              setItems((current) => [
                ...current,
                {
                  id: '',
                  name: '',
                  metric: 'ACTIVITY_COUNT',
                  target: '1',
                  startsAt: localDateTimeInput(new Date().toISOString()),
                  endsAt: localDateTimeInput(new Date(Date.now() + 86_400_000).toISOString()),
                  bonusUnits: '0',
                  rewardVersionId: '',
                  rewardExpiresAfterDays: '',
                  originalStartsAt: null,
                  originalEndsAt: null,
                },
              ])
            }
          >
            Ajouter un défi
          </button>
          <button type="button" disabled={pending !== null} onClick={() => void save()}>
            {pending === 'challenges' ? 'Enregistrement…' : 'Enregistrer les défis'}
          </button>
        </div>
      ) : null}
    </Surface>
  );
}

function StreakEditor({
  items,
  setItems,
  programTimezone,
  editable,
  pending,
  save,
}: {
  items: StreakDraft[];
  setItems: React.Dispatch<React.SetStateAction<StreakDraft[]>>;
  programTimezone: string;
  editable: boolean;
  pending: string | null;
  save: () => void;
}) {
  return (
    <Surface>
      <h2>Séries de visites</h2>
      <p>
        Une série compte des jours ou des semaines de suite avec au moins un passage. La semaine
        commence le lundi.
      </p>
      {items.length === 0 ? <p>Aucune série.</p> : null}
      {items.map((item, index) => (
        <fieldset key={index} disabled={!editable || pending !== null}>
          <legend>Série {index + 1}</legend>
          <div className="engagement-form-grid">
            <label>
              Nom
              <input
                required
                value={item.name}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index ? { ...entry, name: event.target.value } : entry,
                    ),
                  )
                }
              />
            </label>
            <label>
              Période
              <select
                value={item.period}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index
                        ? { ...entry, period: event.target.value as StreakDraft['period'] }
                        : entry,
                    ),
                  )
                }
              >
                <option value="DAILY">Quotidienne</option>
                <option value="WEEKLY">Hebdomadaire (lundi)</option>
              </select>
            </label>
            <label>
              Fuseau horaire
              <input
                required
                aria-describedby={`streak-timezone-help-${index}`}
                value={item.timezone}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index ? { ...entry, timezone: event.target.value } : entry,
                    ),
                  )
                }
              />
              <span id={`streak-timezone-help-${index}`}>Doit rester {programTimezone}.</span>
            </label>
            <label>
              Nombre de jours ou semaines à tenir
              <input
                required
                inputMode="numeric"
                min="1"
                value={item.targetPeriods}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index
                        ? { ...entry, targetPeriods: event.target.value }
                        : entry,
                    ),
                  )
                }
              />
            </label>
            <label>
              Bonus (points ou visites)
              <input
                inputMode="numeric"
                min="0"
                value={item.bonusUnits}
                onChange={(event) =>
                  setItems((current) =>
                    current.map((entry, currentIndex) =>
                      currentIndex === index ? { ...entry, bonusUnits: event.target.value } : entry,
                    ),
                  )
                }
              />
            </label>
          </div>
          {editable ? (
            <button
              type="button"
              onClick={() =>
                setItems((current) => current.filter((_, currentIndex) => currentIndex !== index))
              }
            >
              Retirer la série
            </button>
          ) : null}
        </fieldset>
      ))}
      {editable ? (
        <div className="engagement-actions">
          <button
            type="button"
            disabled={pending !== null}
            onClick={() =>
              setItems((current) => [
                ...current,
                {
                  id: '',
                  name: '',
                  period: 'DAILY',
                  timezone: programTimezone,
                  targetPeriods: '1',
                  bonusUnits: '0',
                },
              ])
            }
          >
            Ajouter une série
          </button>
          <button type="button" disabled={pending !== null} onClick={() => void save()}>
            {pending === 'streaks' ? 'Enregistrement…' : 'Enregistrer les séries'}
          </button>
        </div>
      ) : null}
    </Surface>
  );
}

function SimulationResult({ value }: { value: EngagementSimulationResponse }) {
  return (
    <div className="engagement-result" role="status" aria-live="polite">
      <h3>Résultat de la simulation</h3>
      {value.tier ? (
        <p>
          Niveau : {value.tier.current?.name ?? 'aucun'} · prochain :{' '}
          {value.tier.next?.name ?? 'aucun'} · reste {value.tier.unitsToNext ?? '—'}.
        </p>
      ) : null}
      {value.challenge ? (
        <p>
          Défi · progression {value.challenge.progress} · cible{' '}
          {value.challenge.completed ? 'atteinte' : 'non atteinte'}.
        </p>
      ) : null}
      {value.streak ? (
        <p>
          Série en cours : {value.streak.consecutiveSuccesses} · record {value.streak.longestStreak}{' '}
          · seuil {value.streak.targetReached ? 'atteint' : 'non atteint'}.
        </p>
      ) : null}
      <p>Calcul d’essai sur la version en brouillon : aucun client n’est concerné.</p>
    </div>
  );
}
