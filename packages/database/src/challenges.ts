import {
  ChallengeError,
  type ChallengeDefinition,
  type ChallengeGateway,
  type ChallengeMetric,
  type MembershipChallengeView,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';

interface DefinitionRow {
  id: string;
  tenant_id: string;
  program_version_id: string;
  name: string;
  metric: ChallengeMetric;
  target: string;
  starts_at: Date;
  ends_at: Date;
  bonus_units: string;
  reward_version_id: string | null;
  reward_expires_after_days: number | null;
}

interface ChallengeViewJson {
  membershipId: string;
  programVersionId: string;
  items: Array<{
    id: string;
    programVersionId: string;
    name: string;
    metric: ChallengeMetric;
    target: string;
    startsAt: string;
    endsAt: string;
    bonusUnits: string;
    rewardVersionId: string | null;
    rewardExpiresAfterDays: number | null;
    state: 'UPCOMING' | 'ACTIVE' | 'ENDED';
    progress: string;
    completedAt: string | null;
    disqualifiedAt: string | null;
    rewardRevoked: boolean;
  }>;
}

function postgresCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function mapError(error: unknown): never {
  switch (postgresCode(error)) {
    case 'P4301':
      throw new ChallengeError('CHALLENGE_INVALID', 'Challenge definition is invalid.');
    case 'P4302':
      throw new ChallengeError(
        'CHALLENGE_VERSION_IMMUTABLE',
        'Only a DRAFT ProgramVersion can configure challenges.',
      );
    case 'P4303':
      throw new ChallengeError('CHALLENGE_MEMBERSHIP_NOT_FOUND', 'Membership was not found.');
    case 'P4304':
      throw new ChallengeError('CHALLENGE_PROGRAM_UNAVAILABLE', 'Program version is unavailable.');
    case 'P4305':
      throw new ChallengeError(
        'CHALLENGE_MEMBERSHIP_NOT_ELIGIBLE',
        'Membership is not eligible for challenge benefits.',
      );
    default:
      throw error;
  }
}

const columns = `id,tenant_id,program_version_id,name,metric,target,starts_at,ends_at,
  bonus_units,reward_version_id,reward_expires_after_days`;

function definition(row: DefinitionRow): ChallengeDefinition {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    programVersionId: row.program_version_id,
    name: row.name,
    metric: row.metric,
    target: BigInt(row.target),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    bonusUnits: BigInt(row.bonus_units),
    rewardVersionId: row.reward_version_id,
    rewardExpiresAfterDays: row.reward_expires_after_days,
  };
}

function view(value: ChallengeViewJson, tenantId: string): MembershipChallengeView {
  return {
    membershipId: value.membershipId,
    programVersionId: value.programVersionId,
    items: value.items.map((item) => ({
      ...item,
      tenantId,
      target: BigInt(item.target),
      startsAt: new Date(item.startsAt),
      endsAt: new Date(item.endsAt),
      bonusUnits: BigInt(item.bonusUnits),
      progress: BigInt(item.progress),
      completedAt: item.completedAt === null ? null : new Date(item.completedAt),
      disqualifiedAt: item.disqualifiedAt === null ? null : new Date(item.disqualifiedAt),
    })),
  };
}

export async function listChallengeDefinitionsInTransaction(
  client: PoolClient,
  programId: string,
  versionId: string,
) {
  const available = await client.query(
    'SELECT 1 FROM program_version WHERE program_id=$1 AND id=$2',
    [programId, versionId],
  );
  if (!available.rowCount) {
    throw new ChallengeError('CHALLENGE_PROGRAM_UNAVAILABLE', 'Program version is unavailable.');
  }
  const result = await client.query<DefinitionRow>(
    `SELECT ${columns} FROM challenge WHERE program_version_id=$1 ORDER BY starts_at,id`,
    [versionId],
  );
  return result.rows.map(definition);
}

export async function processActivityChallengesIfAvailable(
  client: PoolClient,
  input: { tenantId: string; activityId: string; actorRef: string; requestId: string },
): Promise<void> {
  const available = await client.query<{ available: boolean }>(
    `SELECT to_regprocedure(
      'public.fideleo_process_activity_challenges(uuid,uuid,text,uuid)'
    ) IS NOT NULL AS available`,
  );
  if (!available.rows[0]?.available) return;
  await client.query('SELECT fideleo_process_activity_challenges($1,$2,$3,$4)', [
    input.tenantId,
    input.activityId,
    input.actorRef,
    input.requestId,
  ]);
}

export async function processReversalChallengesIfAvailable(
  client: PoolClient,
  input: { tenantId: string; reversalId: string; actorRef: string; requestId: string },
): Promise<void> {
  const available = await client.query<{ available: boolean }>(
    `SELECT to_regprocedure(
      'public.fideleo_process_reversal_challenges(uuid,uuid,text,uuid)'
    ) IS NOT NULL AS available`,
  );
  if (!available.rows[0]?.available) return;
  await client.query('SELECT fideleo_process_reversal_challenges($1,$2,$3,$4)', [
    input.tenantId,
    input.reversalId,
    input.actorRef,
    input.requestId,
  ]);
}

export class PostgresChallengeGateway implements ChallengeGateway {
  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  listDefinitions(tenantId: string, programId: string, versionId: string) {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      listChallengeDefinitionsInTransaction(client, programId, versionId),
    );
  }

  replaceDefinitions(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    challenges: readonly ChallengeDefinition[];
  }) {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const timestamp = this.now();
      try {
        await client.query('SELECT fideleo_replace_challenges($1,$2,$3,$4,$5)', [
          input.tenantId,
          input.programId,
          input.versionId,
          JSON.stringify(
            input.challenges.map((item) => ({
              id: item.id,
              name: item.name,
              metric: item.metric,
              target: item.target.toString(),
              startsAt: item.startsAt.toISOString(),
              endsAt: item.endsAt.toISOString(),
              bonusUnits: item.bonusUnits.toString(),
              rewardVersionId: item.rewardVersionId,
              rewardExpiresAfterDays: item.rewardExpiresAfterDays,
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
        return listChallengeDefinitionsInTransaction(client, input.programId, input.versionId);
      } catch (error) {
        return mapError(error);
      }
    });
  }

  getBusiness(tenantId: string, membershipId: string, asOf: Date) {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      try {
        const result = await client.query<{ result: ChallengeViewJson }>(
          'SELECT fideleo_read_membership_challenges($1,$2,$3,NULL) AS result',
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
          throw new ChallengeError('CHALLENGE_MEMBERSHIP_NOT_FOUND', 'Membership was not found.');
        }
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
        const result = await client.query<{ result: ChallengeViewJson }>(
          'SELECT fideleo_read_membership_challenges($1,$2,$3,$4) AS result',
          [tenantId, membershipId, asOf, customerId],
        );
        return view(result.rows[0]!.result, tenantId);
      } catch (error) {
        if (error instanceof ChallengeError) throw error;
        return mapError(error);
      }
    });
  }
}
