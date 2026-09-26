import { randomUUID } from 'node:crypto';
import { EmptyState, ErrorState, Surface } from '@fideleo/ui-web';
import { withAuth } from '@workos-inc/authkit-nextjs';
import Link from 'next/link';
import { BusinessAppShell } from '../components/business-app-shell';
import { PageHeader, StatusBadge } from '../components/page-header';
import {
  ArchiveRewardForm,
  CreateRewardForm,
  CreateRewardVersionForm,
  PublishRewardVersionForm,
  RewardPagination,
  UpdateStockForm,
  UpdateVersionForm,
  type RewardProgramOption,
  type RewardStoreOption,
} from './reward-forms';

interface RewardList {
  items: Array<{
    id: string;
    name: string;
    status: 'ACTIVE' | 'ARCHIVED';
    revision: string;
    versions: Array<{
      id: string;
      version: number;
      status: 'DRAFT' | 'PUBLISHED' | 'RETIRED';
      costUnits: string;
      unit: 'POINTS' | 'VISITS';
      description: string;
      conditions: { kind: 'ALWAYS' } | { kind: 'TERMS'; summary: string };
      revision: string;
    }>;
    stocks: Array<{
      storeId: string;
      mode: 'BOUNDED' | 'UNLIMITED';
      remainingQuantity: string | null;
      reservedQuantity: string;
      availableQuantity: string | null;
      revision: string;
    }>;
  }>;
  nextCursor: string | null;
}

interface RewardOptions {
  programs: RewardProgramOption[];
  stores: RewardStoreOption[];
}

const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';
const pageSize = 10;

function catalogueUrl(cursor?: string): string {
  const query = new URLSearchParams({ limit: String(pageSize) });
  if (cursor) query.set('cursor', cursor);
  return `${apiBase}/business/rewards?${query}`;
}

function pageHref(tenantId: string, cursor?: string, trail: string[] = []): string {
  const query = new URLSearchParams({ tenantId });
  if (cursor) query.set('cursor', cursor);
  if (trail.length > 0) query.set('cursorTrail', trail.join(','));
  return `/rewards?${query}`;
}

export default async function RewardsPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string; cursor?: string; cursorTrail?: string }>;
}) {
  const { accessToken, user } = await withAuth({ ensureSignedIn: true });
  const { tenantId = '', cursor, cursorTrail = '' } = await searchParams;
  const trail = cursorTrail ? cursorTrail.split(',') : [];
  let catalogue: RewardList | null = null;
  let options: RewardOptions | null = null;
  let error: string | null = null;
  if (tenantId) {
    try {
      const headers = { authorization: `Bearer ${accessToken}`, 'x-tenant-id': tenantId };
      const [catalogueResponse, optionsResponse] = await Promise.all([
        fetch(catalogueUrl(cursor), { headers, cache: 'no-store' }),
        fetch(`${apiBase}/business/rewards/options`, { headers, cache: 'no-store' }),
      ]);
      const failed = !catalogueResponse.ok
        ? catalogueResponse
        : !optionsResponse.ok
          ? optionsResponse
          : null;
      if (failed) {
        error =
          failed.status === 403
            ? 'Accès refusé à ce tenant.'
            : `Catalogue indisponible (${failed.status}).`;
      } else {
        catalogue = (await catalogueResponse.json()) as RewardList;
        options = (await optionsResponse.json()) as RewardOptions;
      }
    } catch {
      error = 'Réseau indisponible.';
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
          title="Rewards"
          description="Créez vos avantages, maîtrisez leurs versions et ajustez les stocks par magasin."
        />
        <Surface elevated>
          <div className="screen-intro-card">
            <div>
              <p className="page-header__eyebrow">Contexte tenant</p>
              <h2>Catalogue autorisé</h2>
              <p>Utilisez l’identifiant tenant fourni par votre contexte Business existant.</p>
            </div>
            <form className="context-form" method="get">
              <label>
                Tenant
                <input required name="tenantId" defaultValue={tenantId} />
              </label>
              <button type="submit">Charger le catalogue</button>
            </form>
          </div>
        </Surface>
        {error ? (
          <ErrorState
            title="Catalogue indisponible"
            description={error}
            action={<Link href={pageHref(tenantId, cursor, trail)}>Réessayer</Link>}
          />
        ) : null}
        {catalogue?.items.length === 0 ? (
          <EmptyState
            title="Aucune récompense"
            description="Créez un premier brouillon pour démarrer votre catalogue."
          />
        ) : null}
        {options ? (
          <section className="reward-create" aria-labelledby="new-reward-title">
            <CreateRewardForm
              tenantId={tenantId}
              programs={options.programs}
              operationKey={randomUUID()}
            />
          </section>
        ) : null}
        <section className="reward-grid" aria-label="Catalogue des récompenses">
          {catalogue?.items.map((reward) => {
            const draft = reward.versions.find((version) => version.status === 'DRAFT');
            const template =
              draft ??
              reward.versions.find((version) => version.status === 'PUBLISHED') ??
              reward.versions[0];
            const publishedVersion = Math.max(
              0,
              ...reward.versions
                .filter((version) => version.status === 'PUBLISHED')
                .map((version) => version.version),
            );
            return (
              <article className="reward-card" key={reward.id} tabIndex={0}>
                <header className="reward-card__header">
                  <div>
                    <p className="page-header__eyebrow">Récompense</p>
                    <h2>{reward.name}</h2>
                  </div>
                  <StatusBadge tone={reward.status === 'ACTIVE' ? 'success' : 'muted'}>
                    {reward.status}
                  </StatusBadge>
                </header>
                <div className="reward-card__details">
                  <div>
                    <h3>Versions</h3>
                    <ul>
                      {reward.versions.map((version) => (
                        <li key={version.id}>
                          <StatusBadge
                            tone={
                              version.status === 'PUBLISHED'
                                ? 'success'
                                : version.status === 'DRAFT'
                                  ? 'warning'
                                  : 'muted'
                            }
                          >
                            {version.status}
                          </StatusBadge>{' '}
                          v{version.version} · {version.costUnits} {version.unit}
                          <br />
                          {version.description} · Conditions :{' '}
                          {version.conditions.kind === 'ALWAYS'
                            ? 'toujours'
                            : version.conditions.summary}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <h3>Stocks</h3>
                    {reward.stocks.length === 0 ? (
                      <p>Aucun stock configuré.</p>
                    ) : (
                      <ul>
                        {reward.stocks.map((stock) => {
                          const store = options?.stores.find(
                            (candidate) => candidate.id === stock.storeId,
                          );
                          return (
                            <li key={stock.storeId}>
                              {store?.name ?? 'Magasin autorisé'} :{' '}
                              {stock.mode === 'UNLIMITED'
                                ? 'illimité'
                                : `${stock.availableQuantity} disponible(s), ${stock.reservedQuantity} réservé(s)`}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>
                <div className="reward-card__actions">
                  {reward.status === 'ACTIVE' && draft ? (
                    <>
                      <UpdateVersionForm
                        tenantId={tenantId}
                        rewardId={reward.id}
                        rewardName={reward.name}
                        version={draft}
                        operationKey={randomUUID()}
                      />
                      <PublishRewardVersionForm
                        tenantId={tenantId}
                        rewardId={reward.id}
                        rewardName={reward.name}
                        versionId={draft.id}
                        publishedVersion={publishedVersion}
                        operationKey={randomUUID()}
                      />
                    </>
                  ) : null}
                  {reward.status === 'ACTIVE' && !draft && template ? (
                    <CreateRewardVersionForm
                      tenantId={tenantId}
                      rewardId={reward.id}
                      rewardName={reward.name}
                      template={template}
                      operationKey={randomUUID()}
                    />
                  ) : null}
                  {reward.status === 'ACTIVE'
                    ? options?.stores.map((store) => (
                        <UpdateStockForm
                          key={store.id}
                          tenantId={tenantId}
                          rewardId={reward.id}
                          rewardName={reward.name}
                          store={store}
                          stock={reward.stocks.find((stock) => stock.storeId === store.id)}
                          operationKey={randomUUID()}
                        />
                      ))
                    : null}
                  {reward.status === 'ACTIVE' ? (
                    <div className="danger-zone">
                      <ArchiveRewardForm
                        tenantId={tenantId}
                        rewardId={reward.id}
                        rewardName={reward.name}
                        revision={reward.revision}
                        operationKey={randomUUID()}
                      />
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </section>
        {catalogue ? (
          <RewardPagination
            tenantId={tenantId}
            cursor={cursor}
            trail={trail}
            nextCursor={catalogue.nextCursor}
          />
        ) : null}
      </div>
    </BusinessAppShell>
  );
}
