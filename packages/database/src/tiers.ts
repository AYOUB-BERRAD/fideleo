import {
  TierError,
  type MembershipTierView,
  type TierAssignment,
  type TierDefinition,
  type TierGateway,
  type TierReevaluationBatchResult,
  type TierReevaluationProcessor,
  type TierRewardGrantBenefit,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';

interface DefinitionRow {
  id: string;
  tenant_id: string;
  program_version_id: string;
  rank: number;
  name: string;
  threshold: string;
  window_days: number;
  benefits: { rewardGrants: TierRewardGrantBenefit[] };
}
interface AssignmentRow {
  id: string;
  tenant_id: string;
  membership_id: string;
  program_id: string;
  program_version_id: string;
  tier_definition_id: string;
  tier_name: string;
  starts_at: Date;
  ends_at: Date | null;
  qualifying_units: string;
}
interface CustomerTierJson {
  membershipId: string;
  programId: string;
  programVersionId: string;
  qualifyingUnits: string;
  windowDays: 365;
  current: (Omit<TierDefinition, 'threshold'> & { threshold: string }) | null;
  next: (Omit<TierDefinition, 'threshold'> & { threshold: string }) | null;
  unitsToNext: string | null;
  history: Array<
    Omit<TierAssignment, 'startsAt' | 'endsAt' | 'qualifyingUnits' | 'tierName'> & {
      startsAt: string;
      endsAt: string | null;
      qualifyingUnits: string;
    }
  >;
}

function postgresCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}
function mapError(error: unknown): never {
  switch (postgresCode(error)) {
    case 'P4201':
      throw new TierError('TIER_INVALID', 'Tier definitions are invalid.');
    case 'P4202':
      throw new TierError(
        'TIER_VERSION_IMMUTABLE',
        'Only a DRAFT ProgramVersion can configure tiers.',
      );
    case 'P4203':
      throw new TierError('TIER_MEMBERSHIP_NOT_FOUND', 'Membership was not found.');
    case 'P4204':
      throw new TierError('TIER_PROGRAM_UNAVAILABLE', 'Program version is unavailable.');
    case 'P4205':
      throw new TierError(
        'TIER_REEVALUATION_OUT_OF_ORDER',
        'Materialized reevaluation cannot precede the active assignment.',
      );
    default:
      throw error;
  }
}
function definition(row: DefinitionRow): TierDefinition {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    programVersionId: row.program_version_id,
    rank: row.rank,
    name: row.name,
    threshold: BigInt(row.threshold),
    windowDays: 365,
    benefits: row.benefits.rewardGrants,
  };
}
function assignment(row: AssignmentRow): TierAssignment {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    membershipId: row.membership_id,
    programId: row.program_id,
    programVersionId: row.program_version_id,
    tierDefinitionId: row.tier_definition_id,
    tierName: row.tier_name,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    qualifyingUnits: BigInt(row.qualifying_units),
  };
}

function customerView(
  value: CustomerTierJson,
  tierNames: ReadonlyMap<string, string>,
): MembershipTierView {
  const tier = (item: CustomerTierJson['current']): TierDefinition | null =>
    item === null ? null : { ...item, threshold: BigInt(item.threshold), windowDays: 365 };
  return {
    membershipId: value.membershipId,
    programId: value.programId,
    programVersionId: value.programVersionId,
    qualifyingUnits: BigInt(value.qualifyingUnits),
    windowDays: 365,
    current: tier(value.current),
    next: tier(value.next),
    unitsToNext: value.unitsToNext === null ? null : BigInt(value.unitsToNext),
    history: value.history.map((item) => ({
      ...item,
      tierName: tierNames.get(item.tierDefinitionId) ?? item.tierDefinitionId,
      startsAt: new Date(item.startsAt),
      endsAt: item.endsAt === null ? null : new Date(item.endsAt),
      qualifyingUnits: BigInt(item.qualifyingUnits),
    })),
  };
}

const definitionColumns = `id, tenant_id, program_version_id, rank, name, threshold, window_days, benefits`;

export async function reevaluateMembershipTierIfAvailable(
  client: PoolClient,
  input: {
    tenantId: string;
    membershipId: string;
    asOf: Date;
    actorRef: string;
    requestId: string;
  },
): Promise<void> {
  const availability = await client.query<{ available: boolean }>(
    `SELECT to_regprocedure(
       'public.fideleo_reevaluate_membership_tier(uuid,uuid,timestamptz,text,uuid)'
     ) IS NOT NULL AS available`,
  );
  if (!availability.rows[0]?.available) return;
  await client.query('SELECT * FROM fideleo_reevaluate_membership_tier($1,$2,$3,$4,$5)', [
    input.tenantId,
    input.membershipId,
    input.asOf,
    input.actorRef,
    input.requestId,
  ]);
}

export async function listTierDefinitionsInTransaction(
  client: PoolClient,
  programId: string,
  versionId: string,
): Promise<TierDefinition[]> {
  const version = await client.query(
    `SELECT 1 FROM program_version WHERE program_id=$1 AND id=$2`,
    [programId, versionId],
  );
  if (!version.rowCount)
    throw new TierError('TIER_PROGRAM_UNAVAILABLE', 'Program version is unavailable.');
  const rows = await client.query<DefinitionRow>(
    `SELECT ${definitionColumns} FROM tier_definition WHERE program_version_id=$1 ORDER BY rank,id`,
    [versionId],
  );
  return rows.rows.map(definition);
}

export async function readMembershipTierInTransaction(
  client: PoolClient,
  membershipId: string,
  asOf: Date,
  historyLimit: number | null = null,
): Promise<MembershipTierView> {
  const version = await client.query<{ program_id: string; program_version_id: string }>(
    `SELECT version.program_id, version.id AS program_version_id
     FROM program_version version JOIN loyalty_program program
       ON program.tenant_id=version.tenant_id AND program.id=version.program_id
     WHERE program.status='ACTIVE' AND version.status IN ('PUBLISHED','RETIRED')
       AND version.published_at <= $1 AND version.effective_from <= $1
       AND (version.retired_at IS NULL OR $1 < version.retired_at)
     ORDER BY version.published_at DESC,version.effective_from DESC,version.version DESC,version.id LIMIT 1`,
    [asOf],
  );
  const selected = version.rows[0];
  if (!selected) throw new TierError('TIER_PROGRAM_UNAVAILABLE', 'Program version is unavailable.');
  const membership = await client.query(`SELECT 1 FROM membership WHERE id=$1`, [membershipId]);
  if (!membership.rowCount)
    throw new TierError('TIER_MEMBERSHIP_NOT_FOUND', 'Membership was not found.');
  const unitsResult = await client.query<{ units: string }>(
    `SELECT COALESCE(sum(GREATEST(activity.earned_quantity-COALESCE(reversal.quantity,0),0)),0)::bigint AS units
     FROM activity
     JOIN program_version source_version ON source_version.tenant_id=activity.tenant_id AND source_version.id=activity.program_version_id
     LEFT JOIN LATERAL (SELECT COALESCE(sum(item.quantity),0)::bigint AS quantity FROM activity_reversal item
       WHERE item.tenant_id=activity.tenant_id AND item.activity_id=activity.id AND item.occurred_at <= $3) reversal ON true
     WHERE activity.membership_id=$1 AND source_version.program_id=$2 AND activity.status='ACCEPTED'
       AND activity.occurred_at >= $3 - interval '365 days' AND activity.occurred_at <= $3`,
    [membershipId, selected.program_id, asOf],
  );
  const qualifyingUnits = BigInt(unitsResult.rows[0]!.units);
  const definitions = await client.query<DefinitionRow>(
    `SELECT ${definitionColumns} FROM tier_definition WHERE program_version_id=$1 ORDER BY rank,id`,
    [selected.program_version_id],
  );
  const all = definitions.rows.map(definition);
  const current =
    [...all]
      .filter((item) => item.threshold <= qualifyingUnits)
      .sort((a, b) => b.rank - a.rank)[0] ?? null;
  const next = all.find((item) => item.threshold > qualifyingUnits) ?? null;
  const history = await client.query<AssignmentRow>(
    `SELECT assignment.id,assignment.tenant_id,assignment.membership_id,assignment.program_id,
            assignment.program_version_id,assignment.tier_definition_id,definition.name AS tier_name,
            assignment.starts_at,assignment.ends_at,assignment.qualifying_units
     FROM tier_assignment assignment
     JOIN tier_definition definition
       ON definition.tenant_id=assignment.tenant_id AND definition.id=assignment.tier_definition_id
     WHERE assignment.membership_id=$1 AND assignment.program_id=$2
     ORDER BY assignment.starts_at DESC,assignment.id DESC LIMIT $3`,
    [membershipId, selected.program_id, historyLimit],
  );
  return {
    membershipId,
    programId: selected.program_id,
    programVersionId: selected.program_version_id,
    qualifyingUnits,
    windowDays: 365,
    current,
    next,
    unitsToNext: next ? next.threshold - qualifyingUnits : null,
    history: history.rows.map(assignment),
  };
}

export class PostgresTierGateway implements TierGateway {
  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  listDefinitions(tenantId: string, programId: string, versionId: string) {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      listTierDefinitionsInTransaction(client, programId, versionId),
    );
  }
  replaceDefinitions(input: {
    tenantId: string;
    programId: string;
    versionId: string;
    definitions: readonly TierDefinition[];
  }) {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const timestamp = this.now();
      try {
        await client.query('SELECT fideleo_replace_tier_definitions($1,$2,$3,$4,$5)', [
          input.tenantId,
          input.programId,
          input.versionId,
          JSON.stringify(
            input.definitions.map((item) => ({
              id: item.id,
              rank: item.rank,
              name: item.name,
              threshold: item.threshold.toString(),
              windowDays: item.windowDays,
              benefits: { rewardGrants: item.benefits },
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
        return listTierDefinitionsInTransaction(client, input.programId, input.versionId);
      } catch (error) {
        return mapError(error);
      }
    });
  }
  reevaluate(input: {
    tenantId: string;
    membershipId: string;
    asOf: Date;
    actorRef: string;
    requestId: string;
  }) {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      try {
        const result = await client.query<{
          changed: boolean;
          program_id: string;
          program_version_id: string;
          tier_definition_id: string | null;
          qualifying_units: string;
        }>('SELECT * FROM fideleo_reevaluate_membership_tier($1,$2,$3,$4,$5)', [
          input.tenantId,
          input.membershipId,
          input.asOf,
          input.actorRef,
          input.requestId,
        ]);
        const row = result.rows[0]!;
        return {
          changed: row.changed,
          programId: row.program_id,
          programVersionId: row.program_version_id,
          tierDefinitionId: row.tier_definition_id,
          qualifyingUnits: BigInt(row.qualifying_units),
        };
      } catch (error) {
        return mapError(error);
      }
    });
  }
  getBusiness(tenantId: string, membershipId: string, asOf: Date) {
    return withTenantTransaction(this.pool, tenantId, (client) =>
      readMembershipTierInTransaction(client, membershipId, asOf),
    );
  }
  async getCustomer(customerId: string, membershipId: string, asOf: Date) {
    const raw = await withCustomerTransaction(this.pool, customerId, async (client) => {
      try {
        const result = await client.query<{ result: CustomerTierJson }>(
          'SELECT fideleo_read_customer_membership_tier($1,$2,$3) AS result',
          [customerId, membershipId, asOf],
        );
        return result.rows[0]!.result;
      } catch (error) {
        return mapError(error);
      }
    });
    if (raw.history.length === 0) return customerView(raw, new Map());
    const tenantId = raw.history[0]!.tenantId;
    const definitionIds = [...new Set(raw.history.map((item) => item.tierDefinitionId))];
    const names = await withTenantTransaction(this.pool, tenantId, async (client) => {
      const result = await client.query<{ id: string; name: string }>(
        `SELECT id,name FROM tier_definition
         WHERE tenant_id=$1 AND id=ANY($2::uuid[])`,
        [tenantId, definitionIds],
      );
      return new Map(result.rows.map((item) => [item.id, item.name]));
    });
    return customerView(raw, names);
  }
}

export class PostgresTierReevaluationProcessor implements TierReevaluationProcessor {
  constructor(private readonly workerPool: Pool) {}

  async processDue(now: Date, limit: number): Promise<TierReevaluationBatchResult> {
    try {
      const result = await this.workerPool.query<{ claimed: number; changed: number }>(
        'SELECT * FROM fideleo_process_due_tier_reevaluations($1,$2)',
        [now, limit],
      );
      return result.rows[0] ?? { claimed: 0, changed: 0 };
    } catch (error) {
      return mapError(error);
    }
  }
}
