import type {
  ClaimedWalletCardSync,
  MembershipStatus,
  ProgramMode,
  WalletCardProviderKind,
  WalletCardSource,
  WalletCardSyncRepository,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from './tenant-context';

/**
 * Synchronisation des cartes Wallet (FID-78, ADR-014 §6).
 *
 * - `workerPool` (rôle fideleo_worker) : réservation et fin des synchronisations.
 * - `runtimePool` (rôle fideleo_app) : lecture de l'état affichable, dans le contexte du Tenant,
 *   avec le même calcul de solde que l'application client.
 */
export class PostgresWalletCardSyncRepository implements WalletCardSyncRepository {
  constructor(
    private readonly workerPool: Pool,
    private readonly runtimePool: Pool,
  ) {}

  async claimDue(input: {
    owner: string;
    now: Date;
    leaseMs: number;
    limit: number;
  }): Promise<ClaimedWalletCardSync[]> {
    const result = await this.workerPool.query<{
      wallet_card_id: string;
      provider: WalletCardProviderKind;
      tenant_id: string;
      dirty_version: string;
      attempt_count: number;
      synced_state_hash: Buffer | null;
    }>(
      `SELECT wallet_card_id, provider, tenant_id, dirty_version::text AS dirty_version,
              attempt_count, synced_state_hash
       FROM fideleo_claim_wallet_card_syncs($1, $2, $3, $4)`,
      [input.owner, input.now, input.leaseMs, input.limit],
    );
    return result.rows.map((row) => ({
      walletCardId: row.wallet_card_id,
      provider: row.provider,
      tenantId: row.tenant_id,
      dirtyVersion: BigInt(row.dirty_version),
      attemptCount: row.attempt_count,
      syncedStateHash: row.synced_state_hash?.toString('hex') ?? null,
    }));
  }

  loadSource(claim: ClaimedWalletCardSync, now: Date): Promise<WalletCardSource | null> {
    return withTenantTransaction(this.runtimePool, claim.tenantId, (client) =>
      loadWalletCardSource(client, claim.tenantId, claim.walletCardId, now),
    );
  }

  async complete(input: Parameters<WalletCardSyncRepository['complete']>[0]): Promise<void> {
    const { claim, completion } = input;
    const stateHash =
      completion.outcome === 'SYNCED' ? Buffer.from(completion.stateHash, 'hex') : null;
    if (stateHash && stateHash.length !== 32) throw new Error('Wallet card state hash is invalid.');
    await this.workerPool.query(
      'SELECT fideleo_complete_wallet_card_sync($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [
        claim.walletCardId,
        claim.provider,
        input.owner,
        claim.dirtyVersion.toString(),
        input.now,
        completion.outcome,
        stateHash,
        completion.outcome === 'SYNCED' ? null : completion.code,
        completion.outcome === 'RETRY' ? completion.retryAt : null,
      ],
    );
  }
}

export async function loadWalletCardSource(
  client: PoolClient,
  tenantId: string,
  walletCardId: string,
  now: Date,
): Promise<WalletCardSource | null> {
  const card = await client.query<{
    membership_id: string;
    membership_status: MembershipStatus;
    revoked: boolean;
    merchant_name: string;
    brand_color: string;
    logo_url: string | null;
    design_version: number;
  }>(
    `SELECT card.membership_id, membership.status AS membership_status,
            card.revoked_at IS NOT NULL AS revoked,
            tenant.name AS merchant_name,
            COALESCE(design.card_color, tenant.brand_config ->> 'primaryColor') AS brand_color,
            COALESCE(design.version, 0) AS design_version,
            tenant.brand_config ->> 'logoUrl' AS logo_url
     FROM wallet_card card
     JOIN membership ON membership.tenant_id = card.tenant_id AND membership.id = card.membership_id
     JOIN tenant ON tenant.id = card.tenant_id
     LEFT JOIN wallet_card_design design ON design.tenant_id = card.tenant_id
     WHERE card.tenant_id = $1 AND card.id = $2`,
    [tenantId, walletCardId],
  );
  const row = card.rows[0];
  if (!row) return null;

  const position = await loadCardPosition(client, tenantId, row.membership_id, now);
  if (!position) return null;
  const withdrawal = await client.query<{ code: string | null }>(
    'SELECT fideleo_wallet_card_withdrawal_code($1, $2) AS code',
    [tenantId, row.membership_id],
  );

  // Magasins actifs dont la position est connue (FID-84), pour la notification de proximité.
  const locations = await client.query<{ latitude: number; longitude: number }>(
    'SELECT latitude, longitude FROM fideleo_wallet_card_store_locations($1)',
    [tenantId],
  );

  // Demande d'avis neutre (FID-86, RG-13) : lien du magasin de la dernière visite acceptée,
  // s'il est actif. Aucune visite, aucun lien : la carte ne sollicite pas d'avis.
  const review = await client.query<{ url: string | null }>(
    `SELECT CASE WHEN store.status = 'ACTIVE' THEN store.google_review_url END AS url
     FROM activity
     JOIN store ON store.tenant_id = activity.tenant_id AND store.id = activity.store_id
     WHERE activity.tenant_id = $1 AND activity.membership_id = $2
       AND activity.status = 'ACCEPTED'
     ORDER BY activity.occurred_at DESC, activity.id DESC
     LIMIT 1`,
    [tenantId, row.membership_id],
  );

  return {
    tenantId,
    walletCardId,
    membershipStatus: row.membership_status,
    cardRevoked: row.revoked,
    merchantName: row.merchant_name,
    programName: position.programName,
    mode: position.mode,
    availableUnits: position.available,
    nextReward: position.next
      ? { name: position.next.name, costUnits: position.next.costUnits }
      : null,
    holderDisplayName: null,
    brandColor: row.brand_color,
    logoUrl: row.logo_url,
    designVersion: row.design_version,
    cardCode: null,
    withdrawalCode: withdrawal.rows[0]?.code ?? null,
    storeLocations: locations.rows.map((location) => ({
      latitude: Number(location.latitude),
      longitude: Number(location.longitude),
    })),
    googleReviewUrl: review.rows[0]?.url ?? null,
  };
}

export interface WalletCardPosition {
  programName: string;
  mode: ProgramMode;
  available: bigint;
  /** Récompense affichée sur la carte : la plus chère accessible, sinon la moins chère à atteindre. */
  next: { versionId: string; name: string; costUnits: bigint } | null;
}

/** Récompense déjà accessible d'une Membership, annoncée en caisse après un passage (FID-99). */
export function readReadyReward(
  pool: Pool,
  input: { tenantId: string; membershipId: string; now: Date },
): Promise<{ name: string; costUnits: bigint } | null> {
  return withTenantTransaction(pool, input.tenantId, async (client) => {
    const position = await loadCardPosition(client, input.tenantId, input.membershipId, input.now);
    const next = position?.next;
    return position && next && next.costUnits <= position.available
      ? { name: next.name, costUnits: next.costUnits }
      : null;
  });
}

/** Position affichée sur la carte Wallet d'une Membership (même calcul que l'application). */
export async function loadCardPosition(
  client: PoolClient,
  tenantId: string,
  membershipId: string,
  now: Date,
): Promise<WalletCardPosition | null> {
  // Même choix de compte que la position client (FID-39) : programme actif d'abord.
  const account = await client.query<{
    account_id: string | null;
    program_id: string;
    program_name: string;
    mode: ProgramMode;
  }>(
    `SELECT selected.account_id, program.id AS program_id, program.name AS program_name,
            COALESCE(selected.unit, version.mode) AS mode
     FROM loyalty_program program
     LEFT JOIN LATERAL (
       SELECT account.id AS account_id, account.unit
       FROM loyalty_account account
       WHERE account.tenant_id = program.tenant_id
         AND account.program_id = program.id
         AND account.membership_id = $2
       ORDER BY account.created_at DESC, account.id DESC
       LIMIT 1
     ) selected ON true
     JOIN LATERAL (
       SELECT candidate.mode
       FROM program_version candidate
       WHERE candidate.tenant_id = program.tenant_id
         AND candidate.program_id = program.id
         AND candidate.status IN ('PUBLISHED', 'RETIRED')
       ORDER BY (candidate.status = 'PUBLISHED') DESC, candidate.version DESC
       LIMIT 1
     ) version ON true
     WHERE program.tenant_id = $1
     ORDER BY (selected.account_id IS NOT NULL AND program.status = 'ACTIVE') DESC,
              (program.status = 'ACTIVE') DESC,
              (selected.account_id IS NOT NULL) DESC,
              program.updated_at DESC, program.id DESC
     LIMIT 1`,
    [tenantId, membershipId],
  );
  const program = account.rows[0];
  if (!program) return null;

  let available = 0n;
  if (program.account_id) {
    const position = await client.query<{ available: string }>(
      'SELECT available::text AS available FROM fideleo_loyalty_position($1, $2, $3)',
      [tenantId, program.account_id, now],
    );
    available = BigInt(position.rows[0]?.available ?? '0');
  }
  if (available < 0n) available = 0n;

  // Prochaine récompense : la plus chère déjà accessible, sinon la moins chère à atteindre.
  const reward = await client.query<{ version_id: string; name: string; cost_units: string }>(
    `SELECT version.id AS version_id, reward.name, version.cost_units::text AS cost_units
     FROM reward
     JOIN reward_version version
       ON version.tenant_id = reward.tenant_id AND version.reward_id = reward.id
     WHERE reward.tenant_id = $1
       AND reward.program_id = $2
       AND reward.status = 'ACTIVE'
       AND version.status = 'PUBLISHED'
       AND version.unit = $3
       AND version.valid_from <= $5
       AND (version.valid_to IS NULL OR version.valid_to > $5)
     ORDER BY (version.cost_units <= $4::bigint) DESC,
              CASE WHEN version.cost_units <= $4::bigint THEN -version.cost_units
                   ELSE version.cost_units END,
              reward.id
     LIMIT 1`,
    [tenantId, program.program_id, program.mode, available.toString(), now],
  );
  const next = reward.rows[0];
  return {
    programName: program.program_name,
    mode: program.mode,
    available,
    next: next
      ? { versionId: next.version_id, name: next.name, costUnits: BigInt(next.cost_units) }
      : null,
  };
}
