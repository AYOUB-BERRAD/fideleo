import { merchantOnboardingDraftSchema, type MerchantOnboardingDraft } from '@fideleo/contracts';
import type { Pool } from 'pg';
import { withTenantTransaction } from './tenant-context';

export type MerchantOnboardingStep = 'BRAND' | 'STORE' | 'PROGRAM' | 'REWARD' | 'TEAM' | 'REVIEW';
export type MerchantOnboardingStatus = 'DRAFT' | 'READY' | 'COMPLETED';
export type MerchantOnboardingPublicationStep =
  | 'NONE'
  | 'PUBLICATION_RESERVED'
  | 'PROGRAM_PUBLISHED'
  | 'REWARD_PUBLISHED'
  | 'COMPLETED';
export type OnboardingResourceKind = 'STORE' | 'PROGRAM' | 'REWARD';

export interface MerchantOnboarding {
  id: string;
  tenantId: string;
  status: MerchantOnboardingStatus;
  currentStep: MerchantOnboardingStep;
  publicationStep: MerchantOnboardingPublicationStep;
  publicationSnapshotHash: string | null;
  version: bigint;
  draft: MerchantOnboardingDraft;
  storeId: string | null;
  programId: string | null;
  programVersionId: string | null;
  rewardId: string | null;
  rewardVersionId: string | null;
  startedAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export interface MerchantOnboardingRepository {
  getOrCreate(input: {
    tenantId: string;
    onboardingId: string;
    actorRef: string;
    requestId: string;
    now: Date;
  }): Promise<MerchantOnboarding>;
  get(tenantId: string, onboardingId?: string): Promise<MerchantOnboarding | null>;
  save(input: {
    tenantId: string;
    onboardingId: string;
    expectedVersion: bigint;
    currentStep: MerchantOnboardingStep;
    draft: MerchantOnboardingDraft;
    actorRef: string;
    requestId: string;
    now: Date;
  }): Promise<MerchantOnboarding>;
  linkResources(input: {
    tenantId: string;
    onboardingId: string;
    expectedVersion: bigint;
    kind: OnboardingResourceKind;
    storeId?: string;
    programId?: string;
    programVersionId?: string;
    rewardId?: string;
    rewardVersionId?: string;
    actorRef: string;
    requestId: string;
    now: Date;
  }): Promise<MerchantOnboarding>;
  reservePublication(input: {
    tenantId: string;
    onboardingId: string;
    expectedVersion: bigint;
    snapshotHash: string;
    actorRef: string;
    requestId: string;
    now: Date;
  }): Promise<MerchantOnboarding>;
  advancePublication(input: {
    tenantId: string;
    onboardingId: string;
    expectedVersion: bigint;
    from: MerchantOnboardingPublicationStep;
    to: MerchantOnboardingPublicationStep;
    actorRef: string;
    requestId: string;
    now: Date;
  }): Promise<MerchantOnboarding>;
}

export class MerchantOnboardingError extends Error {
  constructor(
    readonly code:
      | 'ONBOARDING_NOT_FOUND'
      | 'ONBOARDING_VERSION_CONFLICT'
      | 'ONBOARDING_ALREADY_COMPLETED'
      | 'ONBOARDING_NOT_READY'
      | 'ONBOARDING_PUBLICATION_IN_PROGRESS'
      | 'ONBOARDING_RESOURCE_CONFLICT'
      | 'ONBOARDING_PUBLICATION_CONFLICT',
    message: string,
  ) {
    super(message);
    this.name = 'MerchantOnboardingError';
  }
}

interface OnboardingRow {
  id: string;
  tenant_id: string;
  status: MerchantOnboardingStatus;
  current_step: MerchantOnboardingStep;
  publication_step: MerchantOnboardingPublicationStep;
  publication_snapshot_hash: string | null;
  version: string;
  draft_payload: unknown;
  store_id: string | null;
  program_id: string | null;
  program_version_id: string | null;
  reward_id: string | null;
  reward_version_id: string | null;
  started_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

function onboarding(row: OnboardingRow): MerchantOnboarding {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    status: row.status,
    currentStep: row.current_step,
    publicationStep: row.publication_step,
    publicationSnapshotHash: row.publication_snapshot_hash,
    version: BigInt(row.version),
    draft: merchantOnboardingDraftSchema.parse(row.draft_payload) as MerchantOnboardingDraft,
    storeId: row.store_id,
    programId: row.program_id,
    programVersionId: row.program_version_id,
    rewardId: row.reward_id,
    rewardVersionId: row.reward_version_id,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

function mapDatabaseError(error: unknown): never {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : null;
  if (code === 'P7402')
    throw new MerchantOnboardingError(
      'ONBOARDING_VERSION_CONFLICT',
      'Onboarding version conflict.',
    );
  if (code === 'P7403')
    throw new MerchantOnboardingError('ONBOARDING_ALREADY_COMPLETED', 'Onboarding is completed.');
  if (code === 'P7404')
    throw new MerchantOnboardingError('ONBOARDING_NOT_FOUND', 'Onboarding was not found.');
  if (code === 'P7406')
    throw new MerchantOnboardingError(
      'ONBOARDING_RESOURCE_CONFLICT',
      'Onboarding resource conflict.',
    );
  if (code === 'P7407')
    throw new MerchantOnboardingError(
      'ONBOARDING_PUBLICATION_CONFLICT',
      'Onboarding publication conflict.',
    );
  if (code === 'P7408')
    throw new MerchantOnboardingError(
      'ONBOARDING_PUBLICATION_IN_PROGRESS',
      'Onboarding publication is in progress.',
    );
  throw error;
}

export class PostgresMerchantOnboardingRepository implements MerchantOnboardingRepository {
  constructor(private readonly pool: Pool) {}

  private async one(tenantId: string, sql: string, values: unknown[]): Promise<MerchantOnboarding> {
    try {
      return await withTenantTransaction(this.pool, tenantId, async (client) => {
        const result = await client.query<OnboardingRow>(sql, values);
        const row = result.rows[0];
        if (!row)
          throw new MerchantOnboardingError('ONBOARDING_NOT_FOUND', 'Onboarding was not found.');
        return onboarding(row);
      });
    } catch (error) {
      if (error instanceof MerchantOnboardingError) throw error;
      return mapDatabaseError(error);
    }
  }

  getOrCreate(input: Parameters<MerchantOnboardingRepository['getOrCreate']>[0]) {
    return this.one(
      input.tenantId,
      'SELECT * FROM fideleo_get_or_create_merchant_onboarding($1,$2,$3,$4,$5)',
      [input.tenantId, input.onboardingId, input.actorRef, input.requestId, input.now],
    );
  }

  async get(tenantId: string, onboardingId?: string): Promise<MerchantOnboarding | null> {
    try {
      return await withTenantTransaction(this.pool, tenantId, async (client) => {
        const result = await client.query<OnboardingRow>(
          'SELECT * FROM fideleo_get_merchant_onboarding($1,$2)',
          [tenantId, onboardingId ?? null],
        );
        return result.rows[0] ? onboarding(result.rows[0]) : null;
      });
    } catch (error) {
      return mapDatabaseError(error);
    }
  }

  save(input: Parameters<MerchantOnboardingRepository['save']>[0]) {
    return this.one(
      input.tenantId,
      'SELECT * FROM fideleo_update_merchant_onboarding($1,$2,$3,$4,$5,$6,$7)',
      [
        input.tenantId,
        input.onboardingId,
        input.expectedVersion.toString(),
        input.currentStep,
        input.draft,
        input.actorRef,
        input.now,
      ],
    );
  }

  linkResources(input: Parameters<MerchantOnboardingRepository['linkResources']>[0]) {
    return this.one(
      input.tenantId,
      'SELECT * FROM fideleo_link_merchant_onboarding_resource($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [
        input.tenantId,
        input.onboardingId,
        input.expectedVersion.toString(),
        input.kind,
        input.storeId ?? null,
        input.programId ?? null,
        input.programVersionId ?? null,
        input.rewardId ?? null,
        input.rewardVersionId ?? null,
        input.actorRef,
        input.requestId,
        input.now,
      ],
    );
  }

  reservePublication(input: Parameters<MerchantOnboardingRepository['reservePublication']>[0]) {
    return this.one(
      input.tenantId,
      'SELECT * FROM fideleo_reserve_merchant_onboarding_publication($1,$2,$3,$4,$5,$6,$7)',
      [
        input.tenantId,
        input.onboardingId,
        input.expectedVersion.toString(),
        input.snapshotHash,
        input.actorRef,
        input.requestId,
        input.now,
      ],
    );
  }

  advancePublication(input: Parameters<MerchantOnboardingRepository['advancePublication']>[0]) {
    return this.one(
      input.tenantId,
      'SELECT * FROM fideleo_advance_merchant_onboarding_publication($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        input.tenantId,
        input.onboardingId,
        input.expectedVersion.toString(),
        input.from,
        input.to,
        input.actorRef,
        input.requestId,
        input.now,
      ],
    );
  }
}
