import { randomUUID } from 'node:crypto';
import {
  LoyaltyFifoError,
  type CreateLoyaltyHoldInput,
  type ExpirationBatchResult,
  type HeldLoyaltyPosition,
  type LoyaltyExpirationProcessor,
  type LoyaltyHold,
  type LoyaltyHoldGateway,
  type LoyaltyHoldStatus,
  type LoyaltyReconciler,
  type LoyaltyReconciliationResult,
} from '@fideleo/domain';
import type { Pool } from 'pg';
import { withTenantTransaction } from './tenant-context';

interface HoldRow {
  id: string;
  tenant_id: string;
  account_id: string;
  source_key: string;
  quantity: string;
  status: LoyaltyHoldStatus;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
  released_at: Date | null;
  expired_at: Date | null;
}

const holdColumns = `id, tenant_id, account_id, source_key, quantity, status, expires_at,
  created_at, updated_at, released_at, expired_at`;

function toHold(row: HoldRow): LoyaltyHold {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    accountId: row.account_id,
    sourceKey: row.source_key,
    quantity: BigInt(row.quantity),
    status: row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    releasedAt: row.released_at,
    expiredAt: row.expired_at,
  };
}

function postgresErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function mapFifoError(error: unknown): never {
  switch (postgresErrorCode(error)) {
    case 'P3301':
      throw new LoyaltyFifoError('LOYALTY_FIFO_HOLD_INVALID', 'Loyalty hold input is invalid.');
    case 'P3302':
      throw new LoyaltyFifoError(
        'LOYALTY_FIFO_ACCOUNT_NOT_FOUND',
        'Loyalty account or hold was not found in the authorized tenant.',
      );
    case 'P3303':
      throw new LoyaltyFifoError(
        'LOYALTY_FIFO_INSUFFICIENT_AVAILABLE',
        'Requested quantity exceeds available loyalty units.',
      );
    case 'P3304':
      throw new LoyaltyFifoError(
        'LOYALTY_FIFO_DEBT_OUTSTANDING',
        'Loyalty debt must be cleared first.',
      );
    case 'P3305':
      throw new LoyaltyFifoError(
        'LOYALTY_FIFO_HOLD_SOURCE_CONFLICT',
        'Hold source already has different content.',
      );
    case 'P3306':
      throw new LoyaltyFifoError('LOYALTY_FIFO_HOLD_NOT_ACTIVE', 'Loyalty hold is not active.');
    case 'P3307':
      throw new LoyaltyFifoError(
        'LOYALTY_FIFO_ALLOCATION_INCONSISTENT',
        'Loyalty FIFO allocation is inconsistent.',
      );
    case 'P3308':
      throw new LoyaltyFifoError(
        'LOYALTY_FIFO_EXPIRATION_CONFLICT',
        'Loyalty expiration claim is invalid.',
      );
    case 'P3309':
      throw new LoyaltyFifoError(
        'LOYALTY_FIFO_RECONSTRUCTION_CONTRADICTION',
        'Loyalty reconstruction found contradictory history.',
      );
    default:
      throw error;
  }
}

export class PostgresLoyaltyHoldGateway implements LoyaltyHoldGateway {
  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
    private readonly uuid: () => string = randomUUID,
  ) {}

  create(input: CreateLoyaltyHoldInput): Promise<LoyaltyHold> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      try {
        const at = this.now();
        const result = await client.query<{
          hold_id: string;
          hold_status: LoyaltyHoldStatus;
          hold_quantity: string;
          hold_expires_at: Date;
        }>('SELECT * FROM fideleo_create_loyalty_hold($1, $2, $3, $4, $5, $6, $7)', [
          input.tenantId,
          this.uuid(),
          input.accountId,
          input.sourceKey,
          input.quantity.toString(),
          input.expiresAt,
          at,
        ]);
        const row = result.rows[0]!;
        const stored = await client.query<HoldRow>(
          `SELECT ${holdColumns} FROM loyalty_hold WHERE id = $1`,
          [row.hold_id],
        );
        return toHold(stored.rows[0]!);
      } catch (error) {
        return mapFifoError(error);
      }
    });
  }

  release(tenantId: string, holdId: string): Promise<LoyaltyHold> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      try {
        await client.query('SELECT * FROM fideleo_release_loyalty_hold($1, $2, $3)', [
          tenantId,
          holdId,
          this.now(),
        ]);
        const stored = await client.query<HoldRow>(
          `SELECT ${holdColumns} FROM loyalty_hold WHERE id = $1`,
          [holdId],
        );
        return toHold(stored.rows[0]!);
      } catch (error) {
        return mapFifoError(error);
      }
    });
  }

  position(
    tenantId: string,
    accountId: string,
    at: Date = this.now(),
  ): Promise<HeldLoyaltyPosition> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      try {
        const result = await client.query<{
          balance: string;
          active_holds: string;
          available: string;
          debt: string;
        }>('SELECT * FROM fideleo_loyalty_position($1, $2, $3)', [tenantId, accountId, at]);
        const row = result.rows[0]!;
        return {
          balance: BigInt(row.balance),
          activeHolds: BigInt(row.active_holds),
          available: BigInt(row.available),
          debt: BigInt(row.debt),
        };
      } catch (error) {
        return mapFifoError(error);
      }
    });
  }
}

export class PostgresLoyaltyExpirationProcessor implements LoyaltyExpirationProcessor {
  constructor(private readonly workerPool: Pool) {}

  async processDue(now: Date, limit: number): Promise<ExpirationBatchResult> {
    try {
      const result = await this.workerPool.query<{
        claimed_accounts: number;
        expiration_tranches: number;
      }>('SELECT * FROM fideleo_process_loyalty_expirations($1, $2)', [now, limit]);
      const row = result.rows[0]!;
      return {
        claimedAccounts: row.claimed_accounts,
        expirationTranches: row.expiration_tranches,
      };
    } catch (error) {
      return mapFifoError(error);
    }
  }
}

/** Owner/ops-only adapter. Never construct this with the app or worker pool. */
export class PostgresLoyaltyReconciler implements LoyaltyReconciler {
  constructor(private readonly opsPool: Pool) {}

  reconcile(
    tenantId: string,
    accountId: string,
    rebuiltAt: Date,
  ): Promise<LoyaltyReconciliationResult> {
    return withTenantTransaction(this.opsPool, tenantId, async (client) => {
      try {
        const result = await client.query<{
          account_balance: string;
          available: string;
          debt: string;
          created_lots: number;
          created_allocations: number;
        }>('SELECT * FROM fideleo_reconcile_loyalty_account($1, $2, $3)', [
          tenantId,
          accountId,
          rebuiltAt,
        ]);
        const row = result.rows[0]!;
        return {
          balance: BigInt(row.account_balance),
          available: BigInt(row.available),
          debt: BigInt(row.debt),
          createdLots: row.created_lots,
          createdAllocations: row.created_allocations,
        };
      } catch (error) {
        return mapFifoError(error);
      }
    });
  }
}
