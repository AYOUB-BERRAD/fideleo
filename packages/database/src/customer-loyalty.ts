import {
  CustomerLoyaltyHistoryError,
  type ActivityKind,
  type ActivityReversalKind,
  type CustomerLoyaltyHistoryEntry,
  type CustomerLoyaltyHistoryRepository,
  type CustomerLoyaltyHistorySource,
  type CustomerLoyaltyView,
  type LoyaltyEntryKind,
  type LoyaltyUnit,
  type MembershipStatus,
} from '@fideleo/domain';
import type { Pool } from 'pg';
import { withCustomerTransaction } from './tenant-context';

function encodeCursor(value: { occurredAt: Date; ledgerEntryId: string }): string {
  return Buffer.from(
    JSON.stringify({
      occurredAt: value.occurredAt.toISOString(),
      ledgerEntryId: value.ledgerEntryId,
    }),
    'utf8',
  ).toString('base64url');
}

interface PositionRow {
  membership_status: MembershipStatus;
  program_name: string;
  program_status: 'ACTIVE' | 'RETIRED';
  unit: LoyaltyUnit;
  balance: string;
  available: string;
  debt: string;
  active_holds: string;
  as_of: Date;
}

interface HistoryRow {
  ledger_entry_id: string;
  entry_kind: LoyaltyEntryKind;
  quantity: string;
  occurred_at: Date;
  recorded_at: Date;
  source_kind: CustomerLoyaltyHistorySource['kind'];
  adjustment_id: string | null;
  adjustment_kind: ActivityReversalKind | null;
  activity_id: string | null;
  activity_kind: ActivityKind | null;
  activity_occurred_at: Date | null;
  original_quantity: string | null;
  store_id: string | null;
  store_name: string | null;
  redemption_id: string | null;
  reward_name: string | null;
}

function postgresErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function mapError(error: unknown): never {
  switch (postgresErrorCode(error)) {
    case 'P3901':
      throw new CustomerLoyaltyHistoryError(
        'CUSTOMER_LOYALTY_NOT_FOUND',
        'Customer loyalty was not found.',
      );
    case 'P3902':
      throw new CustomerLoyaltyHistoryError(
        'CUSTOMER_LOYALTY_PROGRAM_UNAVAILABLE',
        'The loyalty program is unavailable.',
      );
    case 'P3903':
      throw new CustomerLoyaltyHistoryError(
        'CUSTOMER_LOYALTY_INVALID',
        'Customer loyalty pagination is invalid.',
      );
    default:
      throw error;
  }
}

function source(row: HistoryRow): CustomerLoyaltyHistorySource {
  if (
    row.source_kind === 'ACTIVITY' &&
    row.activity_id &&
    row.activity_kind &&
    row.activity_occurred_at &&
    row.original_quantity &&
    row.store_id &&
    row.store_name
  ) {
    return {
      kind: 'ACTIVITY',
      activityId: row.activity_id,
      activityKind: row.activity_kind,
      activityOccurredAt: row.activity_occurred_at,
      originalQuantity: BigInt(row.original_quantity),
      storeId: row.store_id,
      storeName: row.store_name,
    };
  }
  if (
    row.source_kind === 'ADJUSTMENT' &&
    row.adjustment_id &&
    row.adjustment_kind &&
    row.activity_id &&
    row.activity_kind &&
    row.activity_occurred_at &&
    row.original_quantity &&
    row.store_id &&
    row.store_name
  ) {
    return {
      kind: 'ADJUSTMENT',
      adjustmentId: row.adjustment_id,
      adjustmentKind: row.adjustment_kind,
      activityId: row.activity_id,
      activityKind: row.activity_kind,
      activityOccurredAt: row.activity_occurred_at,
      originalQuantity: BigInt(row.original_quantity),
      storeId: row.store_id,
      storeName: row.store_name,
    };
  }
  if (
    row.source_kind === 'REWARD_FULFILLMENT' &&
    row.redemption_id &&
    row.reward_name &&
    row.store_id &&
    row.store_name
  ) {
    return {
      kind: 'REWARD_FULFILLMENT',
      redemptionId: row.redemption_id,
      rewardName: row.reward_name,
      storeId: row.store_id,
      storeName: row.store_name,
    };
  }
  if (row.source_kind === 'EXPIRATION') return { kind: 'EXPIRATION' };
  return { kind: 'OTHER' };
}

function history(row: HistoryRow): CustomerLoyaltyHistoryEntry {
  return {
    ledgerEntryId: row.ledger_entry_id,
    entryKind: row.entry_kind,
    quantity: BigInt(row.quantity),
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
    source: source(row),
  };
}

export class PostgresCustomerLoyaltyHistoryRepository implements CustomerLoyaltyHistoryRepository {
  constructor(private readonly pool: Pool) {}

  get(
    customerId: string,
    membershipId: string,
    page: { limit: number; cursor: { occurredAt: Date; ledgerEntryId: string } | null },
  ): Promise<Omit<CustomerLoyaltyView, 'tier'>> {
    return withCustomerTransaction(this.pool, customerId, async (client) => {
      try {
        const membership = await client.query<{ tenant_id: string }>(
          `SELECT tenant_id FROM membership WHERE id=$1 AND customer_id=$2`,
          [membershipId, customerId],
        );
        const tenantId = membership.rows[0]?.tenant_id;
        if (!tenantId) {
          throw new CustomerLoyaltyHistoryError(
            'CUSTOMER_LOYALTY_NOT_FOUND',
            'Customer loyalty was not found.',
          );
        }
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
        const position = await client.query<PositionRow>(
          `SELECT * FROM fideleo_customer_loyalty_position($1,$2,$3)`,
          [tenantId, membershipId, new Date()],
        );
        const positionRow = position.rows[0];
        if (!positionRow) {
          throw new CustomerLoyaltyHistoryError(
            'CUSTOMER_LOYALTY_NOT_FOUND',
            'Customer loyalty was not found.',
          );
        }
        const result = await client.query<HistoryRow>(
          `SELECT * FROM fideleo_list_customer_loyalty_history($1,$2,$3,$4,$5)`,
          [
            tenantId,
            membershipId,
            page.limit + 1,
            page.cursor?.occurredAt ?? null,
            page.cursor?.ledgerEntryId ?? null,
          ],
        );
        const hasNextPage = result.rows.length > page.limit;
        const items = result.rows.slice(0, page.limit).map(history);
        return {
          membershipId,
          membershipStatus: positionRow.membership_status,
          programName: positionRow.program_name,
          programStatus: positionRow.program_status,
          unit: positionRow.unit,
          balance: BigInt(positionRow.balance),
          available: BigInt(positionRow.available),
          debt: BigInt(positionRow.debt),
          activeHolds: BigInt(positionRow.active_holds),
          asOf: positionRow.as_of,
          history: {
            items,
            nextCursor:
              hasNextPage && items.length > 0
                ? encodeCursor({
                    occurredAt: items.at(-1)!.occurredAt,
                    ledgerEntryId: items.at(-1)!.ledgerEntryId,
                  })
                : null,
          },
        };
      } catch (error) {
        if (error instanceof CustomerLoyaltyHistoryError) throw error;
        return mapError(error);
      }
    });
  }
}
