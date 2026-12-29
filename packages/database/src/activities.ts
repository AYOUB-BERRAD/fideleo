import { randomUUID } from 'node:crypto';
import { activityResponseSchema, type ActivityAcceptedEventV1 } from '@fideleo/contracts';
import {
  ActivityError,
  type ActivityCommandGateway,
  type ActivityResult,
  type CounterVisitPolicy,
  calculateProgramEarning,
  counterVisitOccurredAt,
  createAcceptedActivity,
  createLedgerEntry,
  createLoyaltyAccount,
  reconstituteActivity,
  reconstituteEarningRule,
  reconstituteProgramVersion,
  type Activity,
  type EarningRuleConfig,
  type EarningRuleTrigger,
  type ProgramMode,
  type ProgramVersionSnapshot,
  type ProgramVersionStatus,
  type RecordActivityCommand,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { PostgresAsyncCommandExecutor, type JsonValue } from './async-reliability';
import { PostgresLoyaltyLedgerTransaction } from './loyalty-ledger';
import { reevaluateMembershipTierIfAvailable } from './tiers';
import { processActivityChallengesIfAvailable } from './challenges';
import { processActivityStreaksIfAvailable } from './streaks';
import { withTenantTransaction } from './tenant-context';

interface ActivityRow {
  id: string;
  tenant_id: string;
  membership_id: string;
  store_id: string;
  program_version_id: string;
  kind: Activity['kind'];
  source: Activity['source'];
  source_ref: string;
  occurred_at: Date;
  received_at: Date;
  status: Activity['status'];
  observed_minor: string | null;
  currency: string | null;
  unit: Activity['unit'];
  earned_quantity: string;
  idempotency_record_id?: string;
}

interface VersionRow {
  id: string;
  tenant_id: string;
  program_id: string;
  version: number;
  mode: ProgramMode;
  status: ProgramVersionStatus;
  timezone: string;
  effective_from: Date;
  expires_after_days: number | null;
  created_at: Date;
  updated_at: Date;
  published_at: Date | null;
  retired_at: Date | null;
}

interface RuleRow {
  id: string;
  tenant_id: string;
  program_version_id: string;
  priority: number;
  trigger: EarningRuleTrigger;
  config: EarningRuleConfig;
  created_at: Date;
  updated_at: Date;
}

export type ActivityFailurePoint =
  | 'after-activity'
  | 'after-account'
  | 'after-ledger'
  | 'after-outbox';

function postgresErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

function mapActivityError(error: unknown): never {
  switch (postgresErrorCode(error)) {
    case 'P2901':
      throw new ActivityError('ACTIVITY_INVALID', 'Activity input is invalid.');
    case 'P2902':
      throw new ActivityError(
        'ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE',
        'Membership is not eligible for earnings.',
      );
    case 'P2903':
      throw new ActivityError('STORE_NOT_OPERATIONAL', 'Store is not operational.');
    case 'P2904':
      throw new ActivityError(
        'PROGRAM_VERSION_NOT_AVAILABLE',
        'No published program version applies to this Activity.',
      );
    default:
      throw error;
  }
}

function toActivity(row: ActivityRow): Activity {
  return reconstituteActivity({
    id: row.id,
    tenantId: row.tenant_id,
    membershipId: row.membership_id,
    storeId: row.store_id,
    programVersionId: row.program_version_id,
    kind: row.kind,
    source: row.source,
    sourceRef: row.source_ref,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    status: row.status,
    observedMinor: row.observed_minor === null ? null : BigInt(row.observed_minor),
    currency: row.currency,
    unit: row.unit,
    earnedQuantity: BigInt(row.earned_quantity),
  });
}

function sameSourceContent(existing: Activity, command: RecordActivityCommand): boolean {
  return (
    existing.membershipId === command.membershipId &&
    existing.storeId === command.storeId &&
    existing.kind === command.kind &&
    existing.source === command.source &&
    existing.sourceRef === command.sourceRef &&
    (existing.occurredAt.getTime() === command.occurredAt.getTime() ||
      // Tablette en avance : le passage a pris l'heure de réception (ADR-023 §7).
      (existing.source === 'STAFF' &&
        existing.occurredAt.getTime() === existing.receivedAt.getTime() &&
        command.occurredAt > existing.receivedAt)) &&
    existing.observedMinor === command.observedMinor &&
    existing.currency === command.currency
  );
}

const activityColumns = `activity.id, activity.tenant_id, activity.membership_id,
  activity.store_id, activity.program_version_id, activity.kind, activity.source,
  activity.source_ref, activity.occurred_at, activity.received_at, activity.status,
  activity.observed_minor, activity.currency, activity.unit, activity.earned_quantity`;

async function findBySource(
  client: PoolClient,
  source: Activity['source'],
  sourceRef: string,
): Promise<(ActivityRow & { idempotency_record_id: string }) | null> {
  const found = await client.query<ActivityRow & { idempotency_record_id: string }>(
    `SELECT ${activityColumns}, event.idempotency_record_id
     FROM activity
     JOIN outbox_event event
       ON event.tenant_id = activity.tenant_id
      AND event.aggregate_type = 'activity'
      AND event.aggregate_id = activity.id
      AND event.aggregate_version = 1
      AND event.event_type = 'activity.accepted'
     WHERE activity.source = $1 AND activity.source_ref = $2`,
    [source, sourceRef],
  );
  return found.rows[0] ?? null;
}

function toSnapshot(versionRow: VersionRow, ruleRows: RuleRow[]): ProgramVersionSnapshot {
  const version = reconstituteProgramVersion({
    id: versionRow.id,
    tenantId: versionRow.tenant_id,
    programId: versionRow.program_id,
    version: versionRow.version,
    mode: versionRow.mode,
    status: versionRow.status,
    timezone: versionRow.timezone,
    effectiveFrom: versionRow.effective_from,
    expiresAfterDays: versionRow.expires_after_days,
    createdAt: versionRow.created_at,
    updatedAt: versionRow.updated_at,
    publishedAt: versionRow.published_at,
    retiredAt: versionRow.retired_at,
  });
  return {
    version,
    rules: ruleRows.map((row) =>
      reconstituteEarningRule(
        {
          id: row.id,
          tenantId: row.tenant_id,
          programVersionId: row.program_version_id,
          priority: row.priority,
          trigger: row.trigger,
          config: row.config,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
        version.mode,
      ),
    ),
  };
}

async function findPublishedSnapshot(
  client: PoolClient,
  occurredAt: Date,
): Promise<ProgramVersionSnapshot> {
  const versions = await client.query<VersionRow>(
    `SELECT version.id, version.tenant_id, version.program_id, version.version,
            version.mode, version.status, version.timezone, version.effective_from,
            version.expires_after_days, version.created_at, version.updated_at,
            version.published_at, version.retired_at
     FROM program_version version
     JOIN loyalty_program program
       ON program.tenant_id = version.tenant_id AND program.id = version.program_id
     WHERE program.status = 'ACTIVE'
       AND version.status IN ('PUBLISHED', 'RETIRED')
       AND version.published_at <= $1
       AND version.effective_from <= $1
       AND (version.retired_at IS NULL OR $1 < version.retired_at)
     ORDER BY version.published_at DESC, version.effective_from DESC,
              version.version DESC, version.id
     LIMIT 1
     FOR KEY SHARE OF version, program`,
    [occurredAt],
  );
  const version = versions.rows[0];
  if (!version) {
    throw new ActivityError(
      'PROGRAM_VERSION_NOT_AVAILABLE',
      'No published program version applies to this Activity.',
    );
  }
  const rules = await client.query<RuleRow>(
    `SELECT id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
     FROM earning_rule WHERE program_version_id = $1 ORDER BY priority, id FOR KEY SHARE`,
    [version.id],
  );
  return toSnapshot(version, rules.rows);
}

async function findHistoricalSnapshot(
  client: PoolClient,
  versionId: string,
): Promise<ProgramVersionSnapshot | null> {
  const versions = await client.query<VersionRow>(
    `SELECT id, tenant_id, program_id, version, mode, status, timezone, effective_from,
            expires_after_days, created_at, updated_at, published_at, retired_at
     FROM program_version WHERE id = $1`,
    [versionId],
  );
  const version = versions.rows[0];
  if (!version) return null;
  const rules = await client.query<RuleRow>(
    `SELECT id, tenant_id, program_version_id, priority, trigger, config, created_at, updated_at
     FROM earning_rule WHERE program_version_id = $1 ORDER BY priority, id`,
    [versionId],
  );
  return toSnapshot(version, rules.rows);
}

export class PostgresActivityCommandGateway implements ActivityCommandGateway {
  private readonly executor: PostgresAsyncCommandExecutor;

  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
    private readonly uuid: () => string = randomUUID,
    private readonly failureHook?: (
      point: ActivityFailurePoint,
      client: PoolClient,
    ) => Promise<void>,
    /** Règles des passages en caisse, appliquées par l'API (ADR-023 §7). */
    private readonly visitPolicy?: CounterVisitPolicy,
  ) {
    this.executor = new PostgresAsyncCommandExecutor(pool, now, uuid);
  }

  private async replayExisting(
    client: PoolClient,
    command: RecordActivityCommand,
    replayFrom: (id: string, aggregateId: string) => Promise<JsonValue>,
  ): Promise<ActivityResult | null> {
    const row = await findBySource(client, command.source, command.sourceRef);
    if (!row) return null;
    if (!sameSourceContent(toActivity(row), command)) {
      throw new ActivityError(
        'ACTIVITY_SOURCE_CONFLICT',
        'The durable Activity source already has different business content.',
      );
    }
    return activityResponseSchema.parse(await replayFrom(row.idempotency_record_id, row.id));
  }

  /** Le verrou de la Membership est déjà pris : deux caisses ne peuvent pas passer ensemble. */
  private async refuseRepeatedVisit(
    client: PoolClient,
    command: RecordActivityCommand,
    occurredAt: Date,
    windowMs: number,
  ): Promise<void> {
    const repeated = await client.query(
      `SELECT 1 FROM activity
       WHERE activity.tenant_id = $1 AND activity.membership_id = $2 AND activity.store_id = $3
         AND activity.source = 'STAFF'
         AND activity.occurred_at > $4::timestamptz - $5::interval
         AND activity.occurred_at < $4::timestamptz + $5::interval
         AND NOT EXISTS (
           SELECT 1 FROM activity_reversal reversal
           WHERE reversal.tenant_id = activity.tenant_id AND reversal.activity_id = activity.id
         )
       LIMIT 1`,
      [
        command.tenantId,
        command.membershipId,
        command.storeId,
        occurredAt,
        `${windowMs} milliseconds`,
      ],
    );
    if (repeated.rows.length > 0) {
      throw new ActivityError(
        'ACTIVITY_VISIT_TOO_SOON',
        'A visit was already recorded for this Membership in this Store a few minutes ago.',
      );
    }
  }

  async record(
    command: RecordActivityCommand,
  ): Promise<{ replayed: boolean; result: ActivityResult }> {
    const validatedRequest = {
      source: command.source,
      kind: command.kind,
      sourceRef: command.sourceRef,
      membershipId: command.membershipId,
      storeId: command.storeId,
      occurredAt: command.occurredAt.toISOString(),
      observedMinor: command.observedMinor?.toString() ?? null,
      currency: command.currency,
    };
    const idempotencyKey = `${command.actorRef}:${command.idempotencyKey}`;
    const execution = await this.executor.execute<ActivityResult>({
      tenantId: command.tenantId,
      commandName: 'activity.record.v1',
      idempotencyKey,
      validatedRequest,
      execute: async (context) => {
        await context.client.query(
          `SELECT pg_advisory_xact_lock(
             hashtextextended(jsonb_build_array($1::text, $2::text, $3::text)::text, 0)
           )`,
          [command.tenantId, command.source, command.sourceRef],
        );
        // Membership is the common lock root for account and engagement projections. Serialize
        // distinct sources before PostgreSQL upgrades the Membership lock in ensureAccount.
        await context.client.query(
          `SELECT pg_advisory_xact_lock(
             hashtextextended(jsonb_build_array('activity-membership', $1::text, $2::text)::text, 0)
           )`,
          [command.tenantId, command.membershipId],
        );
        const replay = await this.replayExisting(context.client, command, context.replayFrom);
        if (replay) return replay;

        const receivedAt = this.now();
        let occurredAt = command.occurredAt;
        if (this.visitPolicy && command.source === 'STAFF') {
          occurredAt = counterVisitOccurredAt(occurredAt, receivedAt, this.visitPolicy);
          await this.refuseRepeatedVisit(
            context.client,
            command,
            occurredAt,
            this.visitPolicy.duplicateWindowMs,
          );
        }
        const snapshot = await findPublishedSnapshot(context.client, occurredAt);
        const earning = calculateProgramEarning(snapshot);
        if (!Number.isSafeInteger(earning.units) || earning.units <= 0) {
          throw new ActivityError('ACTIVITY_INVALID', 'Activity gain must be a positive integer.');
        }
        const activity = createAcceptedActivity({
          id: this.uuid(),
          tenantId: command.tenantId,
          membershipId: command.membershipId,
          storeId: command.storeId,
          programVersionId: snapshot.version.id,
          kind: command.kind,
          source: command.source,
          sourceRef: command.sourceRef,
          occurredAt,
          receivedAt,
          observedMinor: command.observedMinor,
          currency: command.currency,
          unit: earning.mode,
          earnedQuantity: BigInt(earning.units),
        });

        let inserted: boolean;
        try {
          const stored = await context.client.query<{ inserted: boolean }>(
            `SELECT fideleo_insert_accepted_activity(
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
             ) AS inserted`,
            [
              activity.id,
              activity.tenantId,
              activity.membershipId,
              activity.storeId,
              activity.programVersionId,
              activity.kind,
              activity.source,
              activity.sourceRef,
              activity.occurredAt,
              activity.receivedAt,
              activity.observedMinor?.toString() ?? null,
              activity.currency,
              activity.unit,
              activity.earnedQuantity.toString(),
            ],
          );
          inserted = stored.rows[0]!.inserted;
        } catch (error) {
          return mapActivityError(error);
        }
        if (!inserted) {
          const racedReplay = await this.replayExisting(
            context.client,
            command,
            context.replayFrom,
          );
          if (racedReplay) return racedReplay;
          throw new ActivityError('ACTIVITY_SOURCE_CONFLICT', 'Activity source conflict.');
        }
        await this.failureHook?.('after-activity', context.client);

        const ledger = new PostgresLoyaltyLedgerTransaction(context.client);
        const account = await ledger.ensureAccount({
          candidate: createLoyaltyAccount({
            id: this.uuid(),
            tenantId: command.tenantId,
            membershipId: command.membershipId,
            programId: snapshot.version.programId,
            unit: earning.mode,
            now: receivedAt,
          }),
        });
        await this.failureHook?.('after-account', context.client);
        const posting = await ledger.postEntry(
          createLedgerEntry({
            id: this.uuid(),
            tenantId: command.tenantId,
            accountId: account.id,
            entryKind: 'CREDIT',
            quantity: activity.earnedQuantity,
            sourceKey: `activity:${activity.id}`,
            occurredAt: activity.occurredAt,
            recordedAt: receivedAt,
          }),
        );
        await this.failureHook?.('after-ledger', context.client);

        const event: ActivityAcceptedEventV1 = {
          eventId: this.uuid(),
          type: 'activity.accepted',
          schemaVersion: 1,
          tenantId: command.tenantId,
          aggregateType: 'activity',
          aggregateId: activity.id,
          aggregateVersion: '1',
          occurredAt: activity.occurredAt.toISOString(),
          recordedAt: activity.receivedAt.toISOString(),
          correlationId: command.requestId,
          causationId: null,
          actorRef: command.actorRef,
          payload: {
            activityId: activity.id,
            membershipId: activity.membershipId,
            storeId: activity.storeId,
            programVersionId: activity.programVersionId,
            unit: activity.unit,
            earnedQuantity: activity.earnedQuantity.toString(),
            accountId: account.id,
            ledgerEntryId: posting.entry.id,
          },
        };
        await context.publish(event, []);
        await processActivityChallengesIfAvailable(context.client, {
          tenantId: command.tenantId,
          activityId: activity.id,
          actorRef: command.actorRef,
          requestId: command.requestId,
        });
        await processActivityStreaksIfAvailable(context.client, {
          tenantId: command.tenantId,
          activityId: activity.id,
          actorRef: command.actorRef,
          requestId: command.requestId,
        });
        await reevaluateMembershipTierIfAvailable(context.client, {
          tenantId: command.tenantId,
          membershipId: command.membershipId,
          asOf: activity.receivedAt,
          actorRef: command.actorRef,
          requestId: command.requestId,
        });
        await this.failureHook?.('after-outbox', context.client);

        return {
          activityId: activity.id,
          status: 'ACCEPTED',
          programVersionId: snapshot.version.id,
          programVersion: snapshot.version.version,
          unit: activity.unit,
          earnedQuantity: activity.earnedQuantity.toString(),
          accountId: account.id,
          ledgerEntryId: posting.entry.id,
          balance: posting.balance.toString(),
          occurredAt: activity.occurredAt.toISOString(),
        };
      },
    });
    return execution;
  }

  explainHistorical(
    tenantId: string,
    activityId: string,
  ): Promise<{ unit: Activity['unit']; earnedQuantity: string }> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const activities = await client.query<ActivityRow>(
        `SELECT ${activityColumns} FROM activity WHERE activity.id = $1`,
        [activityId],
      );
      const activity = activities.rows[0] ? toActivity(activities.rows[0]) : null;
      if (!activity) throw new ActivityError('ACTIVITY_INVALID', 'Activity was not found.');
      const snapshot = await findHistoricalSnapshot(client, activity.programVersionId);
      if (!snapshot) {
        throw new ActivityError(
          'PROGRAM_VERSION_NOT_AVAILABLE',
          'Historical program version is not available.',
        );
      }
      const earning = calculateProgramEarning(snapshot);
      const earnedQuantity = BigInt(earning.units).toString();
      if (earning.mode !== activity.unit || earnedQuantity !== activity.earnedQuantity.toString()) {
        throw new ActivityError('ACTIVITY_INVALID', 'Historical Activity gain is inconsistent.');
      }
      return { unit: earning.mode, earnedQuantity };
    });
  }
}
