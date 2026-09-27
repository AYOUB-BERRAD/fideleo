import type {
  EngagementInitialData,
  EngagementTransport,
} from '../app/engagement/engagement-console';
import { EngagementConsole, EngagementTransportError } from '../app/engagement/engagement-console';

declare global {
  interface Window {
    engagementIfMatch?: string;
    engagementDraftIfMatch?: string;
    engagementRequestCount?: number;
    engagementConfigurationBody?: unknown;
    engagementChallengesBody?: unknown;
  }
}

const tenantId = '00000000-0000-4000-8000-000000000001';
const programId = '00000000-0000-4000-8000-000000000002';
const versionId = '00000000-0000-4000-8000-000000000003';
const now = '2026-09-27T00:00:00.000Z';

function initial(
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED',
  withStreak: boolean,
  withBenefits: boolean,
  withMultipleRules: boolean,
  withoutVersion: boolean,
  repeatedDst: boolean,
): EngagementInitialData {
  const effectiveFrom = repeatedDst ? '2026-10-25T01:30:00.000Z' : '2026-10-01T00:00:00.000Z';
  const version = {
    id: versionId,
    programId,
    version: 2,
    mode: 'POINTS' as const,
    status,
    timezone: 'Europe/Paris',
    effectiveFrom,
    expiresAfterDays: null,
    expirationPolicy: { kind: 'NEVER' as const },
    createdAt: now,
    updatedAt: now,
    publishedAt: status === 'DRAFT' ? null : now,
    retiredAt: status === 'RETIRED' ? now : null,
    rules: [
      {
        id: '00000000-0000-4000-8000-000000000004',
        priority: 1,
        trigger: 'QUALIFYING_ACTIVITY' as const,
        config: { type: 'FIXED_POINTS' as const, units: 2 },
        createdAt: now,
        updatedAt: now,
      },
      ...(withMultipleRules
        ? [
            {
              id: '00000000-0000-4000-8000-000000000014',
              priority: 2,
              trigger: 'QUALIFYING_ACTIVITY' as const,
              config: { type: 'FIXED_POINTS' as const, units: 7 },
              createdAt: now,
              updatedAt: now,
            },
          ]
        : []),
    ],
  };
  return {
    program: {
      id: programId,
      name: 'Programme test',
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    },
    versions: { items: withoutVersion ? [] : [version] },
    selected: withoutVersion ? null : version,
    publishedEtag: '"published-1"',
    tiers: {
      items: withoutVersion
        ? []
        : [
            {
              id: '00000000-0000-4000-8000-000000000005',
              programVersionId: versionId,
              rank: 1,
              name: 'Bronze',
              threshold: '0',
              windowDays: 365,
              benefits: withBenefits
                ? [
                    {
                      type: 'REWARD_GRANT' as const,
                      rewardVersionId: '00000000-0000-4000-8000-000000000015',
                      expiresAfterDays: 30,
                    },
                  ]
                : [],
            },
          ],
    },
    challenges: {
      items:
        withBenefits && !withoutVersion
          ? [
              {
                id: '00000000-0000-4000-8000-000000000016',
                programVersionId: versionId,
                name: 'Challenge benefit',
                metric: 'ACTIVITY_COUNT' as const,
                target: '2',
                startsAt: effectiveFrom,
                endsAt: repeatedDst ? '2026-10-25T02:30:00.000Z' : '2026-11-01T00:00:00.000Z',
                bonusUnits: '5',
                rewardVersionId: '00000000-0000-4000-8000-000000000017',
                rewardExpiresAfterDays: 14,
              },
            ]
          : [],
    },
    streaks: {
      items:
        withStreak && !withoutVersion
          ? [
              {
                id: '00000000-0000-4000-8000-000000000006',
                programVersionId: versionId,
                name: 'Habitude',
                period: 'DAILY',
                timezone: 'Europe/Paris',
                targetPeriods: 3,
                bonusUnits: '10',
              },
            ]
          : [],
    },
  };
}

export function EngagementConsoleStory({
  status = 'DRAFT',
  behavior = 'OFFLINE',
  withStreak = false,
  withBenefits = false,
  withMultipleRules = false,
  withoutVersion = false,
  repeatedDst = false,
}: {
  status?: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
  behavior?:
    | 'VALIDATION_THEN_OFFLINE'
    | 'PRECONDITION'
    | 'PREVIEW_REVISION_MISMATCH'
    | 'PUBLISH_REREAD_OFFLINE'
    | 'COUNT'
    | 'SUCCESS'
    | 'OFFLINE';
  withStreak?: boolean;
  withBenefits?: boolean;
  withMultipleRules?: boolean;
  withoutVersion?: boolean;
  repeatedDst?: boolean;
}) {
  window.engagementRequestCount = 0;
  window.engagementConfigurationBody = undefined;
  window.engagementChallengesBody = undefined;
  const data = initial(
    status,
    withStreak,
    withBenefits,
    withMultipleRules,
    withoutVersion,
    repeatedDst,
  );
  const transport: EngagementTransport = {
    async request<T>(path: string, request?: RequestInit) {
      window.engagementRequestCount = (window.engagementRequestCount ?? 0) + 1;
      if (path.endsWith('/preview')) {
        return {
          data: {
            mode: 'POINTS',
            units: 2,
            explanations: [],
          } as T,
          etag: '"draft-1790467200000"',
        };
      }
      if (path.endsWith('/engagement-simulation')) {
        return {
          data: {
            programVersionId: versionId,
            assumptions: ['dry-run'],
            tier: {
              assumptions: [],
              explanations: [],
              qualifyingUnits: '0',
              current: data.tiers.items[0] ?? null,
              next: null,
              unitsToNext: null,
            },
            challenge: null,
            streak: null,
          } as T,
          etag:
            behavior === 'PREVIEW_REVISION_MISMATCH'
              ? '"draft-1790467200001"'
              : '"draft-1790467200000"',
        };
      }
      if (behavior === 'SUCCESS' && path.endsWith('/configuration')) {
        const payload = JSON.parse(String(request?.body)) as {
          mode: 'POINTS' | 'VISITS';
          timezone: string;
          effectiveFrom: string;
          rules: NonNullable<EngagementInitialData['selected']>['rules'];
        };
        window.engagementConfigurationBody = payload;
        return {
          data: {
            ...data.selected!,
            mode: payload.mode,
            timezone: payload.timezone,
            effectiveFrom: payload.effectiveFrom,
            rules: payload.rules,
          } as T,
          etag: null,
        };
      }
      if (behavior === 'SUCCESS' && path.endsWith('/challenges')) {
        const payload = JSON.parse(String(request?.body)) as {
          challenges: Array<
            Omit<EngagementInitialData['challenges']['items'][number], 'id' | 'programVersionId'>
          >;
        };
        window.engagementChallengesBody = payload;
        return {
          data: {
            items: payload.challenges.map((challenge, index) => ({
              ...challenge,
              id: `00000000-0000-4000-8000-${String(index + 16).padStart(12, '0')}`,
              programVersionId: versionId,
            })),
          } as T,
          etag: null,
        };
      }
      if (behavior === 'PRECONDITION') {
        if (path.endsWith('/tiers')) {
          const payload = JSON.parse(String(request?.body)) as {
            tiers: Array<{ rank: number; name: string; threshold: string; benefits: [] }>;
          };
          return {
            data: {
              items: payload.tiers.map((tier) => ({
                ...tier,
                id: '00000000-0000-4000-8000-000000000005',
                programVersionId: versionId,
                windowDays: 365,
              })),
            } as T,
            etag: null,
          };
        }
        if (path.endsWith('/publication')) {
          const headers = new Headers(request?.headers);
          window.engagementIfMatch = headers.get('if-match') ?? '';
          window.engagementDraftIfMatch = headers.get('if-draft-match') ?? '';
          throw new EngagementTransportError(
            412,
            'PROGRAM_VERSION_PRECONDITION_FAILED',
            'Version publiée obsolète.',
          );
        }
      }
      if (behavior === 'PUBLISH_REREAD_OFFLINE') {
        if (path.endsWith('/publication')) {
          return {
            data: {
              ...data.selected!,
              status: 'PUBLISHED',
              publishedAt: now,
            } as T,
            etag: '"published-2"',
          };
        }
        throw new Error('offline reread');
      }
      if (
        behavior === 'VALIDATION_THEN_OFFLINE' &&
        String(request?.body ?? '').includes('Niveau conservé')
      ) {
        throw new EngagementTransportError(422, 'TIER_INVALID', 'Seuil invalide.');
      }
      if (behavior === 'COUNT') throw new Error('unexpected request');
      throw new Error('offline');
    },
  };
  return <EngagementConsole tenantId={tenantId} initial={data} transport={transport} />;
}
