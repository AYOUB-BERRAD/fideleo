import {
  LoyaltyLedgerError,
  reconstituteLedgerEntry,
  reconstituteLoyaltyAccount,
  type LedgerEntry,
  type LoyaltyAccount,
  type LoyaltyLedgerRepository,
  type LoyaltyLedgerTransaction,
  type LoyaltyPostingResult,
  type LoyaltyProjectionRebuilder,
  type LoyaltyUnit,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from './tenant-context';

interface AccountRow {
  id: string;
  tenant_id: string;
  membership_id: string;
  program_id: string;
  unit: LoyaltyUnit;
  balance: string;
  version: string;
  created_at: Date;
  updated_at: Date;
}

interface EnsureAccountRow {
  account_id: string;
  account_unit: LoyaltyUnit;
  account_balance: string;
  account_version: string;
  account_created_at: Date;
  account_updated_at: Date;
}

interface PostingRow {
  entry_id: string;
  account_balance: string;
  account_version: string;
  entry_recorded_at: Date;
}

interface RebuildRow {
  account_balance: string;
  account_version: string;
  account_updated_at: Date;
}

const accountColumns = `id, tenant_id, membership_id, program_id, unit, balance,
  version, created_at, updated_at`;

function toAccount(row: AccountRow): LoyaltyAccount {
  return reconstituteLoyaltyAccount({
    id: row.id,
    tenantId: row.tenant_id,
    membershipId: row.membership_id,
    programId: row.program_id,
    unit: row.unit,
    balance: BigInt(row.balance),
    version: BigInt(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function postgresErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function mapLedgerError(error: unknown): never {
  const code = postgresErrorCode(error);
  if (code === 'P3001') {
    throw new LoyaltyLedgerError('LOYALTY_ENTRY_INVALID', 'Loyalty ledger input is invalid.');
  }
  if (code === 'P3002') {
    throw new LoyaltyLedgerError(
      'LOYALTY_SOURCE_CONFLICT',
      'Ledger source key already has different content.',
    );
  }
  if (code === 'P3003') {
    throw new LoyaltyLedgerError(
      'LOYALTY_ACCOUNT_NOT_FOUND',
      'Loyalty account dependency was not found.',
    );
  }
  if (code === 'P3004') {
    throw new LoyaltyLedgerError(
      'LOYALTY_UNIT_MISMATCH',
      'Loyalty account unit is incompatible with the program.',
    );
  }
  if (code === 'P3303') {
    throw new LoyaltyLedgerError(
      'LOYALTY_INSUFFICIENT_AVAILABLE',
      'Requested quantity exceeds available loyalty units.',
    );
  }
  if (code === 'P3304') {
    throw new LoyaltyLedgerError(
      'LOYALTY_DEBT_OUTSTANDING',
      'Loyalty debt must be cleared before spending.',
    );
  }
  if (code === 'P3307') {
    throw new LoyaltyLedgerError(
      'LOYALTY_ENTRY_INVALID',
      'Loyalty FIFO allocation is inconsistent.',
    );
  }
  if (code === 'P3310') {
    throw new LoyaltyLedgerError(
      'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT',
      'An active loyalty hold prevents this adjustment.',
    );
  }
  throw error;
}

export class PostgresLoyaltyLedgerTransaction implements LoyaltyLedgerTransaction {
  constructor(private readonly client: PoolClient) {}

  async ensureAccount({ candidate }: { candidate: LoyaltyAccount }): Promise<LoyaltyAccount> {
    try {
      const result = await this.client.query<EnsureAccountRow>(
        `SELECT * FROM fideleo_ensure_loyalty_account($1, $2, $3, $4, $5, $6)`,
        [
          candidate.tenantId,
          candidate.id,
          candidate.membershipId,
          candidate.programId,
          candidate.unit,
          candidate.createdAt,
        ],
      );
      const row = result.rows[0]!;
      return reconstituteLoyaltyAccount({
        id: row.account_id,
        tenantId: candidate.tenantId,
        membershipId: candidate.membershipId,
        programId: candidate.programId,
        unit: row.account_unit,
        balance: BigInt(row.account_balance),
        version: BigInt(row.account_version),
        createdAt: row.account_created_at,
        updatedAt: row.account_updated_at,
      });
    } catch (error) {
      return mapLedgerError(error);
    }
  }

  async findAccount(accountId: string): Promise<LoyaltyAccount | null> {
    const result = await this.client.query<AccountRow>(
      `SELECT ${accountColumns} FROM loyalty_account WHERE id = $1`,
      [accountId],
    );
    return result.rows[0] ? toAccount(result.rows[0]) : null;
  }

  async postEntry(entry: LedgerEntry): Promise<LoyaltyPostingResult> {
    try {
      const result = await this.client.query<PostingRow>(
        `SELECT * FROM fideleo_post_loyalty_entry($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          entry.tenantId,
          entry.id,
          entry.accountId,
          entry.entryKind,
          entry.quantity.toString(),
          entry.sourceKey,
          entry.occurredAt,
          entry.recordedAt,
        ],
      );
      const row = result.rows[0]!;
      return {
        entry: reconstituteLedgerEntry({
          ...entry,
          id: row.entry_id,
          recordedAt: row.entry_recorded_at,
        }),
        balance: BigInt(row.account_balance),
        accountVersion: BigInt(row.account_version),
      };
    } catch (error) {
      return mapLedgerError(error);
    }
  }
}

export class PostgresLoyaltyLedgerRepository implements LoyaltyLedgerRepository {
  constructor(private readonly pool: Pool) {}

  transaction<T>(
    tenantId: string,
    operation: (transaction: LoyaltyLedgerTransaction) => Promise<T>,
  ): Promise<T> {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      operation(new PostgresLoyaltyLedgerTransaction(client)),
    );
  }
}

/** Owner/ops-only adapter. Never construct this with the runtime pool. */
export class PostgresLoyaltyProjectionRebuilder implements LoyaltyProjectionRebuilder {
  constructor(private readonly opsPool: Pool) {}

  async rebuild(tenantId: string, accountId: string, rebuiltAt: Date): Promise<LoyaltyAccount> {
    return withTenantTransaction(this.opsPool, tenantId, async (client) => {
      try {
        const rebuilt = await client.query<RebuildRow>(
          'SELECT * FROM fideleo_rebuild_loyalty_account($1, $2, $3)',
          [tenantId, accountId, rebuiltAt],
        );
        const account = await client.query<AccountRow>(
          `SELECT ${accountColumns} FROM loyalty_account
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, accountId],
        );
        const row = account.rows[0];
        if (!row || !rebuilt.rows[0]) {
          throw new LoyaltyLedgerError(
            'LOYALTY_ACCOUNT_NOT_FOUND',
            'Loyalty account was not found.',
          );
        }
        return toAccount({
          ...row,
          balance: rebuilt.rows[0].account_balance,
          version: rebuilt.rows[0].account_version,
          updated_at: rebuilt.rows[0].account_updated_at,
        });
      } catch (error) {
        return mapLedgerError(error);
      }
    });
  }
}
