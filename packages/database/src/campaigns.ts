import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { CampaignError, type CampaignPreparationProcessor } from '@fideleo/domain';
import {
  saveCampaignSchema,
  campaignPageQuerySchema,
  type Campaign,
  type CampaignList,
  type CampaignPreview,
  type SaveCampaign,
  type SegmentDefinition,
} from '@fideleo/contracts';
import { rollback, withTenantTransaction, withTenantSnapshotTransaction } from './tenant-context';
import { authorizeSegmentDefinition, readSegmentAudience } from './segments';
interface Row {
  id: string;
  name: string;
  revision: number;
  version: number;
  status: Campaign['status'];
  content: Campaign['content'];
  definition: SegmentDefinition;
  segment_id: string;
  segment_version: number;
  scheduled_at: Date | null;
  approved_at: Date | null;
  audience_as_of: Date | null;
  audience_count: number | null;
  prepared_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
function campaign(row: Row, accessContext: string): Campaign {
  return {
    accessContext,
    id: row.id,
    name: row.name,
    revision: row.revision,
    version: row.version,
    status: row.status,
    content: row.content,
    definition: row.definition,
    segmentId: row.segment_id,
    segmentVersion: row.segment_version,
    channel: 'EMAIL',
    delivery: 'NOT_CONFIGURED',
    scheduledAt: row.scheduled_at?.toISOString() ?? null,
    approvedAt: row.approved_at?.toISOString() ?? null,
    audienceAsOf: row.audience_as_of?.toISOString() ?? null,
    audienceCount: row.audience_count,
    preparedAt: row.prepared_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}
function mapError(error: unknown): never {
  if (error instanceof CampaignError) throw error;
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  const mapped: Record<string, CampaignError['code']> = {
    '42501': 'CAMPAIGN_ACCESS_DENIED',
    SEGMENT_PREVIEW_UNAVAILABLE: 'CAMPAIGN_UNAVAILABLE',
    SEGMENT_SCOPE_DENIED: 'CAMPAIGN_ACCESS_DENIED',
    P4901: 'CAMPAIGN_INVALID',
    P4902: 'CAMPAIGN_NOT_FOUND',
    P4903: 'CAMPAIGN_VERSION_CONFLICT',
    P4904: 'CAMPAIGN_SOURCE_CHANGED',
    P4905: 'CAMPAIGN_STATE_CONFLICT',
    '23505': 'CAMPAIGN_STATE_CONFLICT',
    '23514': 'CAMPAIGN_INVALID',
    '23503': 'CAMPAIGN_STATE_CONFLICT',
    '22P02': 'CAMPAIGN_INVALID',
    '22007': 'CAMPAIGN_INVALID',
    '22008': 'CAMPAIGN_INVALID',
    '55P03': 'CAMPAIGN_UNAVAILABLE',
    '57014': 'CAMPAIGN_UNAVAILABLE',
    '40P01': 'CAMPAIGN_UNAVAILABLE',
    '40001': 'CAMPAIGN_STATE_CONFLICT',
  };
  if (mapped[code]) throw new CampaignError(mapped[code]);
  throw error;
}
async function bounded(client: PoolClient) {
  await client.query("SET LOCAL statement_timeout='5s'");
  await client.query("SET LOCAL lock_timeout='4s'");
}
async function now(client: PoolClient) {
  return (
    await client.query<{ now: Date }>('SELECT clock_timestamp() AS now')
  ).rows[0]!.now.toISOString();
}
async function accessContext(client: PoolClient, tenant: string, staff: string) {
  const actor = (
    await client.query('SELECT fideleo_campaign_actor($1,$2) AS value', [tenant, staff])
  ).rows[0].value;
  return createHash('sha256')
    .update(JSON.stringify([tenant, staff, actor]))
    .digest('hex');
}
export class PostgresCampaignRepository {
  constructor(private readonly pool: Pool) {}
  list(tenant: string, staff: string, input: unknown): Promise<CampaignList> {
    const query = campaignPageQuerySchema.parse(input);
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await bounded(client);
      const result = await client.query<Row>(
        'SELECT * FROM fideleo_campaign_read($1,$2,NULL,$3,$4)',
        [tenant, staff, query.after ?? null, query.limit + 1],
      );
      const context = await accessContext(client, tenant, staff);
      const items = result.rows.slice(0, query.limit).map((row) => campaign(row, context));
      return {
        accessContext: context,
        items,
        nextAfter: result.rows.length > query.limit ? items.at(-1)!.id : null,
        asOf: await now(client),
      };
    }).catch(mapError);
  }
  get(tenant: string, staff: string, id: string): Promise<Campaign> {
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await bounded(client);
      const row = (
        await client.query<Row>('SELECT * FROM fideleo_campaign_read($1,$2,$3,NULL,1)', [
          tenant,
          staff,
          id,
        ])
      ).rows[0];
      if (!row) throw new CampaignError('CAMPAIGN_NOT_FOUND');
      return campaign(row, await accessContext(client, tenant, staff));
    }).catch(mapError);
  }
  save(
    tenant: string,
    staff: string,
    id: string,
    expected: number,
    input: unknown,
  ): Promise<Campaign> {
    const value = saveCampaignSchema.parse(input);
    return withTenantTransaction(this.pool, tenant, async (client) => {
      await bounded(client);
      const row = (
        await client.query<Row>('SELECT * FROM fideleo_save_campaign($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
          tenant,
          staff,
          id,
          expected,
          value.name,
          value.segmentId,
          value.segmentVersion,
          JSON.stringify(value.content),
          value.scheduledAt,
        ])
      ).rows[0]!;
      return campaign(row, await accessContext(client, tenant, staff));
    }).catch(mapError);
  }
  private async source(client: PoolClient, tenant: string, staff: string, value: SaveCampaign) {
    await client.query('SELECT fideleo_campaign_actor($1,$2)', [tenant, staff]);
    const row = (
      await client.query<{ version: number; definition: SegmentDefinition }>(
        'SELECT version,definition FROM segment WHERE tenant_id=$1 AND id=$2 AND fideleo_segment_visible($1,$3,definition)',
        [tenant, value.segmentId, staff],
      )
    ).rows[0];
    if (!row) throw new CampaignError('CAMPAIGN_NOT_FOUND');
    if (row.version !== value.segmentVersion) throw new CampaignError('CAMPAIGN_SOURCE_CHANGED');
    await authorizeSegmentDefinition(client, tenant, staff, row.definition);
    return row.definition;
  }
  preview(tenant: string, staff: string, input: unknown): Promise<CampaignPreview> {
    const value = saveCampaignSchema.parse(input);
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await bounded(client);
      const definition = await this.source(client, tenant, staff, value),
        asOf = await now(client);
      const selected = await readSegmentAudience(client, tenant, definition, asOf, 1);
      return {
        accessContext: await accessContext(client, tenant, staff),
        content: value.content,
        channel: 'EMAIL' as const,
        totalCandidates: selected.total,
        asOf,
        delivery: 'NOT_CONFIGURED' as const,
      };
    }).catch(mapError);
  }
  approve(tenant: string, staff: string, id: string, expected: number): Promise<Campaign> {
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await bounded(client);
      const row = (
        await client.query<Row>('SELECT * FROM fideleo_campaign_lock($1,$2,$3,$4)', [
          tenant,
          staff,
          id,
          expected,
        ])
      ).rows[0]!;
      const asOf = await now(client);
      await authorizeSegmentDefinition(client, tenant, staff, row.definition);
      const selected = await readSegmentAudience(client, tenant, row.definition, asOf, 1001);
      if (selected.total > 1000) throw new CampaignError('CAMPAIGN_AUDIENCE_LIMIT');
      // No consent filter here: never expose a consent-dependent count to Marketing.
      const ids = selected.items
        .filter((item) => item.status === 'ACTIVE' && item.customerStatus === 'ACTIVE')
        .map((item) => item.membershipId);
      const result = (
        await client.query<Row>('SELECT * FROM fideleo_approve_campaign($1,$2,$3,$4,$5,$6,$7)', [
          tenant,
          staff,
          id,
          expected,
          ids,
          selected.total,
          asOf,
        ])
      ).rows[0]!;
      return campaign(result, await accessContext(client, tenant, staff));
    }).catch(mapError);
  }
  transition(
    tenant: string,
    staff: string,
    id: string,
    expected: number,
    action: 'SCHEDULE' | 'PAUSE',
  ): Promise<Campaign> {
    return withTenantTransaction(this.pool, tenant, async (client) => {
      await bounded(client);
      return campaign(
        (
          await client.query<Row>('SELECT * FROM fideleo_campaign_transition($1,$2,$3,$4,$5)', [
            tenant,
            staff,
            id,
            expected,
            action,
          ])
        ).rows[0]!,
        await accessContext(client, tenant, staff),
      );
    }).catch(mapError);
  }
}
/** No provider dependency or network transport. Each campaign completes in one DB transaction. */
export class PostgresCampaignPreparationProcessor implements CampaignPreparationProcessor {
  constructor(private readonly pool: Pool) {}
  async processDue(stamp = new Date(), limit = 20) {
    const due = await this.pool.query<{ tenant_id: string; id: string }>(
      'SELECT * FROM fideleo_due_campaigns($1,$2)',
      [stamp, limit],
    );
    let prepared = 0;
    for (const row of due.rows) {
      // A separate transaction from discovery. READ COMMITTED is enforced by the SQL routine.
      const client = await this.pool.connect();
      let broken: Error | undefined;
      try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await bounded(client);
        const result = await client.query<{ prepared: boolean }>(
          'SELECT fideleo_prepare_campaign($1,$2,$3) AS prepared',
          [row.tenant_id, row.id, stamp],
        );
        await client.query('COMMIT');
        if (result.rows[0]!.prepared) prepared++;
      } catch (error) {
        broken = await rollback(client);
        const code =
          typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
        if (!['40P01', '40001', '55P03', '57014'].includes(code)) throw error;
        // Durable SCHEDULED state survives a transient failure and is retried by the next poll.
      } finally {
        client.release(broken);
      }
    }
    return { claimed: prepared, prepared };
  }
}
