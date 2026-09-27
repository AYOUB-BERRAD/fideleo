import {
  StreakError,
  type MembershipStreakView,
  type StreakGateway,
  type StreakPeriodicity,
  type StreakRuleDefinition,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';

interface RuleRow {
  id: string;
  tenant_id: string;
  program_version_id: string;
  name: string;
  period: StreakPeriodicity;
  timezone: string;
  target_periods: number;
  bonus_units: string;
}

interface StreakViewJson {
  membershipId: string;
  programVersionId: string;
  historicalPendingReviewCount: number;
  historicalLateReviews: Array<{
    id: string;
    streakRuleId: string;
    programVersionId: string;
    activityId: string;
    periodStartLocal: string;
    periodEndsAt: string;
    receivedAt: string;
    status: 'PENDING';
  }>;
  items: Array<{
    id: string;
    programVersionId: string;
    name: string;
    period: StreakPeriodicity;
    timezone: string;
    targetPeriods: number;
    bonusUnits: string;
    currentPeriodStartLocal: string;
    currentPeriodStartsAt: string;
    currentPeriodEndsAt: string;
    currentPeriodSuccess: boolean;
    consecutiveSuccesses: number;
    longestStreak: number;
    seriesStartedOn: string | null;
    lastBreakPeriodStartLocal: string | null;
    pendingReviewCount: number;
    history: Array<{
      periodStartLocal: string;
      startsAt: string;
      endsAt: string;
      success: boolean;
      consecutiveSuccesses: number;
      seriesStartedOn: string | null;
      firstSucceededAt: string | null;
      invalidatedAt: string | null;
    }>;
    lateReviews: Array<{
      id: string;
      activityId: string;
      periodStartLocal: string;
      periodEndsAt: string;
      receivedAt: string;
      status: 'PENDING';
    }>;
  }>;
}

function postgresCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function mapError(error: unknown): never {
  switch (postgresCode(error)) {
    case 'P4401':
      throw new StreakError('STREAK_INVALID', 'Streak rule definition is invalid.');
    case 'P4402':
      throw new StreakError(
        'STREAK_VERSION_IMMUTABLE',
        'Only a DRAFT ProgramVersion can configure streak rules.',
      );
    case 'P4403':
      throw new StreakError('STREAK_MEMBERSHIP_NOT_FOUND', 'Membership was not found.');
    case 'P4404':
      throw new StreakError('STREAK_PROGRAM_UNAVAILABLE', 'Program version is unavailable.');
    default:
      throw error;
  }
}

const columns = `id,tenant_id,program_version_id,name,period,timezone,target_periods,bonus_units`;

function definition(row: RuleRow): StreakRuleDefinition {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    programVersionId: row.program_version_id,
    name: row.name,
    period: row.period,
    timezone: row.timezone,
    targetPeriods: row.target_periods,
    bonusUnits: BigInt(row.bonus_units),
  };
}

function view(value: StreakViewJson, tenantId: string): MembershipStreakView {
  return {
    membershipId: value.membershipId,
    programVersionId: value.programVersionId,
    historicalPendingReviewCount: value.historicalPendingReviewCount,
    historicalLateReviews: value.historicalLateReviews.map((review) => ({
      ...review,
      periodEndsAt: new Date(review.periodEndsAt),
      receivedAt: new Date(review.receivedAt),
    })),
    items: value.items.map((item) => ({
      ...item,
      tenantId,
      bonusUnits: BigInt(item.bonusUnits),
      currentPeriodStartsAt: new Date(item.currentPeriodStartsAt),
      currentPeriodEndsAt: new Date(item.currentPeriodEndsAt),
      history: item.history.map((period) => ({
        ...period,
        startsAt: new Date(period.startsAt),
        endsAt: new Date(period.endsAt),
        firstSucceededAt:
          period.firstSucceededAt === null ? null : new Date(period.firstSucceededAt),
        invalidatedAt: period.invalidatedAt === null ? null : new Date(period.invalidatedAt),
      })),
      lateReviews: item.lateReviews.map((review) => ({
        ...review,
        periodEndsAt: new Date(review.periodEndsAt),
        receivedAt: new Date(review.receivedAt),
      })),
    })),
  };
}

export async function listStreakRuleDefinitionsInTransaction(
  client: PoolClient,
  programId: string,
  versionId: string,
) {
  const available = await client.query(
    'SELECT 1 FROM program_version WHERE program_id=$1 AND id=$2',
    [programId, versionId],
  );
  if (!available.rowCount) {
    throw new StreakError('STREAK_PROGRAM_UNAVAILABLE', 'Program version is unavailable.');
  }
  const result = await client.query<RuleRow>(
    `SELECT ${columns} FROM streak_rule WHERE program_version_id=$1 ORDER BY id`,
    [versionId],
  );
  return result.rows.map(definition);
}

export async function processActivityStreaksIfAvailable(
  client: PoolClient,
  input: { tenantId: string; activityId: string; actorRef: string; requestId: string },
): Promise<void> {
  const available = await client.query<{ available: boolean }>(
    `SELECT to_regprocedure(
      'public.fideleo_process_activity_streaks(uuid,uuid,text,uuid)'
    ) IS NOT NULL AS available`,
  );
  if (!available.rows[0]?.available) return;
  await client.query('SELECT fideleo_process_activity_streaks($1,$2,$3,$4)', [
    input.tenantId,
    input.activityId,
    input.actorRef,
    input.requestId,
  ]);
}

export async function processReversalStreaksIfAvailable(
  client: PoolClient,
  input: { tenantId: string; reversalId: string; actorRef: string; requestId: string },
): Promise<void> {
  const available = await client.query<{ available: boolean }>(
    `SELECT to_regprocedure(
      'public.fideleo_process_reversal_streaks(uuid,uuid,text,uuid)'
    ) IS NOT NULL AS available`,
  );
  if (!available.rows[0]?.available) return;
  await client.query('SELECT fideleo_process_reversal_streaks($1,$2,$3,$4)', [
    input.tenantId,
    input.reversalId,
    input.actorRef,
    input.requestId,
  ]);
}

export class PostgresStreakGateway implements StreakGateway {
  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  listDefinitions(tenantId: string, programId: string, versionId: string) {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      listStreakRuleDefinitionsInTransaction(client, programId, versionId),
    );
  }

  replaceDefinitions(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    rules: readonly StreakRuleDefinition[];
  }) {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const timestamp = this.now();
      try {
        await client.query('SELECT fideleo_replace_streak_rules($1,$2,$3,$4,$5)', [
          input.tenantId,
          input.programId,
          input.versionId,
          JSON.stringify(
            input.rules.map((item) => ({
              id: item.id,
              name: item.name,
              period: item.period,
              timezone: item.timezone,
              targetPeriods: item.targetPeriods,
              bonusUnits: item.bonusUnits.toString(),
            })),
          ),
          timestamp,
        ]);
        await client.query(
          `UPDATE program_version
           SET updated_at = GREATEST(updated_at + interval '1 millisecond', $4)
           WHERE tenant_id = $1 AND program_id = $2 AND id = $3 AND status = 'DRAFT'`,
          [input.tenantId, input.programId, input.versionId, timestamp],
        );
        return listStreakRuleDefinitionsInTransaction(client, input.programId, input.versionId);
      } catch (error) {
        return mapError(error);
      }
    });
  }

  getBusiness(tenantId: string, membershipId: string, asOf: Date) {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      try {
        const result = await client.query<{ result: StreakViewJson }>(
          'SELECT fideleo_read_membership_streaks($1,$2,$3,NULL) AS result',
          [tenantId, membershipId, asOf],
        );
        return view(result.rows[0]!.result, tenantId);
      } catch (error) {
        return mapError(error);
      }
    });
  }

  getCustomer(customerId: string, membershipId: string, asOf: Date) {
    return withCustomerTransaction(this.pool, customerId, async (client) => {
      try {
        const membership = await client.query<{ tenant_id: string }>(
          'SELECT tenant_id FROM membership WHERE id=$1 AND customer_id=$2',
          [membershipId, customerId],
        );
        const tenantId = membership.rows[0]?.tenant_id;
        if (!tenantId) {
          throw new StreakError('STREAK_MEMBERSHIP_NOT_FOUND', 'Membership was not found.');
        }
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
        const result = await client.query<{ result: StreakViewJson }>(
          'SELECT fideleo_read_membership_streaks($1,$2,$3,$4) AS result',
          [tenantId, membershipId, asOf, customerId],
        );
        return view(result.rows[0]!.result, tenantId);
      } catch (error) {
        if (error instanceof StreakError) throw error;
        return mapError(error);
      }
    });
  }
}
