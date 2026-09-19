import { withAuth } from '@workos-inc/authkit-nextjs';
import Link from 'next/link';
import {
  ArchiveRewardForm,
  CreateRewardForm,
  CreateRewardVersionForm,
  PublishRewardVersionForm,
  UpdateStockForm,
  UpdateVersionForm,
} from './reward-forms';

interface RewardList {
  items: Array<{
    id: string;
    name: string;
    status: string;
    versions: Array<{
      id: string;
      version: number;
      status: string;
      costUnits: string;
      unit: string;
      description: string;
      conditions: { kind: 'ALWAYS' } | { kind: 'TERMS'; summary: string };
    }>;
    stocks: Array<{
      storeId: string;
      mode: string;
      remainingQuantity: string | null;
      reservedQuantity: string;
      availableQuantity: string | null;
      revision: string;
    }>;
  }>;
}

const apiBase = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

export default async function RewardsPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string }>;
}) {
  const { accessToken } = await withAuth({ ensureSignedIn: true });
  const { tenantId = '' } = await searchParams;
  let catalogue: RewardList | null = null;
  let error: string | null = null;
  if (tenantId) {
    try {
      const response = await fetch(`${apiBase}/business/rewards`, {
        headers: { authorization: `Bearer ${accessToken}`, 'x-tenant-id': tenantId },
        cache: 'no-store',
      });
      if (!response.ok)
        error =
          response.status === 403
            ? 'Accès refusé à ce tenant.'
            : `Catalogue indisponible (${response.status}).`;
      else catalogue = (await response.json()) as RewardList;
    } catch {
      error = 'Réseau indisponible.';
    }
  }
  return (
    <main>
      <h1>B10 — Catalogue de récompenses</h1>
      <form method="get">
        <label>
          Tenant <input required name="tenantId" defaultValue={tenantId} />
        </label>
        <button type="submit">Charger</button>
      </form>
      {error ? (
        <p role="alert">
          {error} <Link href={`/rewards?tenantId=${encodeURIComponent(tenantId)}`}>Réessayer</Link>
        </p>
      ) : null}
      {catalogue?.items.length === 0 ? <p>Aucune récompense.</p> : null}
      {catalogue?.items.map((reward) => (
        <article key={reward.id} tabIndex={0}>
          <h2>{reward.name}</h2>
          <p>{reward.status}</p>
          <h3>Versions</h3>
          <ul>
            {reward.versions.map((version) => (
              <li key={version.id}>
                v{version.version} — {version.status} — {version.costUnits} {version.unit} —{' '}
                {version.description} — conditions :{' '}
                {version.conditions.kind === 'ALWAYS' ? 'toujours' : version.conditions.summary}
              </li>
            ))}
          </ul>
          <h3>Stocks</h3>
          {reward.stocks.length === 0 ? (
            <p>Aucun stock configuré.</p>
          ) : (
            <ul>
              {reward.stocks.map((stock) => (
                <li key={stock.storeId}>
                  {stock.storeId}:{' '}
                  {stock.mode === 'UNLIMITED'
                    ? 'illimité'
                    : `${stock.availableQuantity} disponible(s), ${stock.reservedQuantity} réservé(s)`}
                </li>
              ))}
            </ul>
          )}
        </article>
      ))}
      {tenantId ? (
        <>
          <CreateRewardForm tenantId={tenantId} />
          <CreateRewardVersionForm tenantId={tenantId} />
          <UpdateVersionForm tenantId={tenantId} />
          <PublishRewardVersionForm tenantId={tenantId} />
          <UpdateStockForm tenantId={tenantId} />
          <ArchiveRewardForm tenantId={tenantId} />
        </>
      ) : null}
      <Link href="/">Retour</Link>
    </main>
  );
}
