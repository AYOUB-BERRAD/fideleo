import type {
  BusinessRewardListResponse,
  ChallengeDefinitionListResponse,
  LoyaltyProgramResponse,
  ProgramVersionListResponse,
  StreakRuleListResponse,
  TierDefinitionListResponse,
} from '@fideleo/contracts';
import { ErrorState } from '@fideleo/ui-web';
import { withAuth } from '@workos-inc/authkit-nextjs';
import Link from 'next/link';
import { BusinessAppShell } from '../components/business-app-shell';
import { loadMerchantSelection } from '../components/merchant-context';
import { MerchantPicker } from '../components/merchant-picker';
import { PageHeader } from '../components/page-header';
import { EngagementConsole, type EngagementReward } from './engagement-console';

const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as {
      code?: string;
      detail?: string;
    } | null;
    throw new Error(detail?.detail ?? detail?.code ?? `Erreur HTTP ${response.status}.`);
  }
  return response.json() as Promise<T>;
}

async function publishedRewards(headers: Record<string, string>): Promise<EngagementReward[]> {
  const response = await fetch(`${apiBase}/business/rewards?limit=50`, {
    headers,
    cache: 'no-store',
  });
  const { items } = await readJson<BusinessRewardListResponse>(response);
  return items
    .filter((reward) => reward.status === 'ACTIVE')
    .flatMap((reward) =>
      reward.versions
        .filter((version) => version.status === 'PUBLISHED')
        .map((version) => ({ versionId: version.id, name: reward.name, unit: version.unit })),
    );
}

export default async function EngagementPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string; versionId?: string }>;
}) {
  const { accessToken, user } = await withAuth({ ensureSignedIn: true });
  const { tenantId: requested = '', versionId } = await searchParams;
  const selection = await loadMerchantSelection(accessToken, requested);
  const { tenantId } = selection;
  let content = null;
  let error: string | null = null;
  if (tenantId) {
    const headers = { authorization: `Bearer ${accessToken}`, 'x-tenant-id': tenantId };
    try {
      const programResponse = await fetch(`${apiBase}/business/programs`, {
        headers,
        cache: 'no-store',
      });
      const program = await readJson<LoyaltyProgramResponse>(programResponse);
      const versionsResponse = await fetch(`${apiBase}/business/programs/${program.id}/versions`, {
        headers,
        cache: 'no-store',
      });
      const versions = await readJson<ProgramVersionListResponse>(versionsResponse);
      const selected =
        versions.items.find((item) => item.id === versionId) ??
        versions.items.find((item) => item.status === 'DRAFT') ??
        versions.items[0] ??
        null;
      const [tiers, challenges, streaks] = selected
        ? await Promise.all(
            ['tiers', 'challenges', 'streaks'].map((kind) =>
              fetch(`${apiBase}/business/programs/${program.id}/versions/${selected.id}/${kind}`, {
                headers,
                cache: 'no-store',
              }),
            ),
          )
        : [];
      // Choix des récompenses par leur nom ; sans catalogue, les règles restent modifiables.
      const rewards = await publishedRewards(headers).catch(() => []);
      content = {
        rewards,
        program,
        versions,
        selected,
        publishedEtag: versionsResponse.headers.get('etag') ?? '"published-0"',
        tiers: tiers ? await readJson<TierDefinitionListResponse>(tiers) : { items: [] },
        challenges: challenges
          ? await readJson<ChallengeDefinitionListResponse>(challenges)
          : { items: [] },
        streaks: streaks ? await readJson<StreakRuleListResponse>(streaks) : { items: [] },
      };
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Niveaux et défis indisponibles.';
    }
  }

  return (
    <BusinessAppShell
      user={{
        firstName: user.firstName ?? null,
        lastName: user.lastName ?? null,
        email: user.email,
      }}
    >
      <div className="business-screen">
        <PageHeader
          eyebrow="Fidélité"
          title="Niveaux et défis"
          description="Récompensez vos clients les plus fidèles : niveaux, défis avec dates et séries de visites."
        />
        <MerchantPicker selection={selection} />
        {error ? (
          <ErrorState
            title="Niveaux et défis indisponibles"
            description={error}
            action={
              <Link href={`/engagement?tenantId=${encodeURIComponent(tenantId)}`}>Réessayer</Link>
            }
          />
        ) : null}
        {content ? <EngagementConsole tenantId={tenantId} initial={content} /> : null}
      </div>
    </BusinessAppShell>
  );
}
