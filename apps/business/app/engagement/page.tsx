import type {
  ChallengeDefinitionListResponse,
  LoyaltyProgramResponse,
  ProgramVersionListResponse,
  StreakRuleListResponse,
  TierDefinitionListResponse,
} from '@fideleo/contracts';
import { ErrorState, Surface } from '@fideleo/ui-web';
import { withAuth } from '@workos-inc/authkit-nextjs';
import Link from 'next/link';
import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader } from '../components/page-header';
import { EngagementConsole } from './engagement-console';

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

export default async function EngagementPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string; versionId?: string }>;
}) {
  const { accessToken, user } = await withAuth({ ensureSignedIn: true });
  const { tenantId = '', versionId } = await searchParams;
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
      content = {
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
      error = cause instanceof Error ? cause.message : 'Surface Engagement indisponible.';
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
          title="Engagement"
          description="Configurez, simulez puis publiez les niveaux, challenges et streaks versionnés."
        />
        <Surface elevated>
          <div className="screen-intro-card">
            <div>
              <p className="page-header__eyebrow">Contexte tenant</p>
              <h2>Programme autorisé</h2>
              <p>Chaque lecture et mutation reste isolée par le tenant Staff courant.</p>
            </div>
            <form className="context-form" method="get">
              <label htmlFor="engagement-tenant">Tenant</label>
              <input id="engagement-tenant" required name="tenantId" defaultValue={tenantId} />
              <button type="submit">Charger l’engagement</button>
            </form>
          </div>
        </Surface>
        {error ? (
          <ErrorState
            title="Engagement indisponible"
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
