import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { SegmentError } from '@fideleo/domain';
import {
  segmentDefinitionSchema,
  saveSegmentSchema,
  segmentPreviewQuerySchema,
  segmentPageQuerySchema,
  type Segment,
  type SegmentDefinition,
  type SegmentList,
  type SegmentPreview,
  type SegmentCapabilities,
} from '@fideleo/contracts';
import { withTenantSnapshotTransaction, withTenantTransaction } from './tenant-context';

type Context = Omit<SegmentCapabilities, 'tierDefinitions'>;
interface Row {
  id: string;
  name: string;
  version: number;
  definition: SegmentDefinition;
  created_at: Date;
  updated_at: Date;
}
interface Cursor {
  scope: string;
  asOf: string;
  id: string;
  fingerprint: string;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function encode(value: Cursor) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
function decode(value: string | undefined, scope: string, now: Date): Cursor | null {
  if (!value) return null;
  try {
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Cursor;
    if (
      cursor.scope !== scope ||
      !uuid.test(cursor.id) ||
      !/^[a-f0-9]{32}$/u.test(cursor.fingerprint) ||
      !Number.isFinite(Date.parse(cursor.asOf)) ||
      Date.parse(cursor.asOf) > now.getTime() ||
      Date.parse(cursor.asOf) < now.getTime() - 15 * 60_000
    )
      throw new Error();
    return cursor;
  } catch {
    throw new SegmentError('SEGMENT_PREVIEW_CHANGED');
  }
}
function segment(row: Row): Segment {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    definition: segmentDefinitionSchema.parse(row.definition),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}
function dbError(error: unknown): never {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  if (code === '42501') throw new SegmentError('SEGMENT_SCOPE_DENIED');
  if (code === 'P4701' || code === '22P02' || code === '22023' || code === '23514')
    throw new SegmentError('SEGMENT_INVALID');
  if (code === 'P4702') throw new SegmentError('SEGMENT_NOT_FOUND');
  if (code === 'P4703') throw new SegmentError('SEGMENT_VERSION_CONFLICT');
  if (code === 'P4704' || code === '23505') throw new SegmentError('SEGMENT_CONFLICT');
  if (code === '57014') throw new SegmentError('SEGMENT_PREVIEW_UNAVAILABLE');
  throw error;
}
async function context(client: PoolClient, tenant: string, staff: string): Promise<Context> {
  return (
    await client.query<{ value: Context }>('SELECT fideleo_segment_context($1,$2) AS value', [
      tenant,
      staff,
    ])
  ).rows[0]!.value;
}
export async function authorizeSegmentDefinition(
  client: PoolClient,
  tenant: string,
  staff: string,
  definition: SegmentDefinition,
) {
  return (
    await client.query<{ access: SegmentPreview['access'] }>(
      'SELECT fideleo_segment_access($1,$2,$3,$4) AS access',
      [
        tenant,
        staff,
        definition.storeIds,
        definition.rules.some((rule) => rule.field === 'tier' || rule.field === 'consent'),
      ],
    )
  ).rows[0]!.access;
}
const publishedVersion = `SELECT v.id FROM program_version v JOIN loyalty_program p
  ON p.tenant_id=v.tenant_id AND p.id=v.program_id WHERE v.tenant_id=$1 AND p.status='ACTIVE'
  AND v.status IN ('PUBLISHED','RETIRED') AND v.published_at<=$2 AND v.effective_from<=$2
  AND (v.retired_at IS NULL OR $2<v.retired_at)
  ORDER BY v.published_at DESC,v.effective_from DESC,v.version DESC,v.id LIMIT 1`;

/** Shared source guard for every consumer of the canonical selector. */
export async function segmentAudienceAvailable(
  client: PoolClient,
  tenant: string,
  definition: SegmentDefinition,
  asOf: string,
) {
  return (
    !definition.rules.some((rule) => rule.field === 'tier') ||
    (await client.query(publishedVersion, [tenant, asOf])).rowCount !== 0
  );
}

export class PostgresSegmentRepository {
  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  capabilities(tenant: string, staff: string): Promise<SegmentCapabilities> {
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      const actor = await context(client, tenant, staff);
      const tiers = actor.canFilterTenantFacts
        ? await client.query<{ id: string; name: string }>(
            `SELECT id,name FROM tier_definition WHERE tenant_id=$1 AND program_version_id=(${publishedVersion}) ORDER BY rank,id`,
            [tenant, this.now()],
          )
        : { rows: [] };
      return { ...actor, tierDefinitions: tiers.rows };
    }).catch(dbError);
  }
  list(tenant: string, staff: string, input: unknown): Promise<SegmentList> {
    const query = segmentPageQuerySchema.parse(input);
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      const actor = await context(client, tenant, staff);
      const scope = digest([tenant, staff, actor, 'list']);
      const now = this.now(),
        cursor = decode(query.cursor, scope, now),
        asOf = cursor?.asOf ?? now.toISOString();
      const rows = await client.query<Row>(
        `SELECT * FROM segment WHERE tenant_id=$1 AND created_at<=$2
        AND ($3::uuid IS NULL OR id>$3) AND fideleo_segment_visible($1,$4,definition)
        ORDER BY id LIMIT $5`,
        [tenant, asOf, cursor?.id ?? null, staff, query.limit + 1],
      );
      const items = rows.rows.slice(0, query.limit).map(segment),
        last = items.at(-1);
      return {
        items,
        asOf,
        nextCursor:
          rows.rows.length > query.limit && last
            ? encode({ scope, asOf, id: last.id, fingerprint: '0'.repeat(32) })
            : null,
      };
    }).catch(dbError);
  }
  get(tenant: string, staff: string, id: string): Promise<Segment> {
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await context(client, tenant, staff);
      const row = (
        await client.query<Row>(
          'SELECT * FROM segment WHERE tenant_id=$1 AND id=$2 AND fideleo_segment_visible($1,$3,definition)',
          [tenant, id, staff],
        )
      ).rows[0];
      if (!row) throw new SegmentError('SEGMENT_NOT_FOUND');
      return segment(row);
    }).catch(dbError);
  }
  save(
    tenant: string,
    staff: string,
    input: unknown,
    id: string = randomUUID(),
    expected = 0,
  ): Promise<Segment> {
    const value = saveSegmentSchema.parse(input);
    return withTenantTransaction(this.pool, tenant, async (client) => {
      await authorizeSegmentDefinition(client, tenant, staff, value.definition);
      const row = (
        await client.query<Row>('SELECT * FROM fideleo_save_segment($1,$2,$3,$4,$5,$6)', [
          tenant,
          staff,
          id,
          value.name,
          expected,
          JSON.stringify(value.definition),
        ])
      ).rows[0]!;
      return segment(row);
    }).catch(dbError);
  }

  preview(
    tenant: string,
    staff: string,
    input: unknown,
    requestId?: string,
  ): Promise<SegmentPreview> {
    const query = segmentPreviewQuerySchema.parse(input),
      definition = query.definition;
    return withTenantSnapshotTransaction<SegmentPreview>(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      // Authorization precedes cursor errors and includes attributes used only in predicates.
      const actor = await context(client, tenant, staff);
      const access = await authorizeSegmentDefinition(client, tenant, staff, definition);
      if (access === 'CRM' && requestId)
        await client.query('SELECT fideleo_crm_audit($1,$2,$3,NULL,NULL,NULL,$4)', [
          tenant,
          staff,
          'SEGMENT_PREVIEW',
          requestId,
        ]);
      const scope = digest([tenant, staff, actor, definition]);
      const now = this.now(),
        cursor = decode(query.cursor, scope, now),
        asOf = cursor?.asOf ?? now.toISOString();
      if (access === 'AGGREGATE' && query.cursor) throw new SegmentError('SEGMENT_INVALID');
      const available = await segmentAudienceAvailable(client, tenant, definition, asOf);
      if (!available)
        return {
          access,
          items: [],
          total: null,
          totalKind: 'UNAVAILABLE',
          nextCursor: null,
          freshness: { asOf: now.toISOString(), sourceAsOf: null, status: 'UNAVAILABLE' },
          windowAsOf: asOf,
          attachmentDays: 365,
          storeIds: definition.storeIds,
        };
      const row = await readSegmentAudience(
        client,
        tenant,
        definition,
        asOf,
        access === 'AGGREGATE' ? 0 : query.limit + 1,
        cursor?.id ?? null,
      );
      if (cursor && cursor.fingerprint !== row.fingerprint)
        throw new SegmentError('SEGMENT_PREVIEW_CHANGED');
      const items = row.items.slice(0, query.limit),
        last = items.at(-1);
      return {
        access,
        items,
        total: row.total,
        totalKind: 'EXACT',
        attachmentDays: 365,
        storeIds: definition.storeIds,
        freshness: { asOf: now.toISOString(), sourceAsOf: now.toISOString(), status: 'CURRENT' },
        windowAsOf: asOf,
        nextCursor:
          row.items.length > query.limit && last
            ? encode({ scope, asOf, id: last.membershipId, fingerprint: row.fingerprint })
            : null,
      };
    }).catch(dbError);
  }
}

/** Shared bounded selector: preview and CRM export use the same predicates and snapshot. */
export async function readSegmentAudience(
  client: PoolClient,
  tenant: string,
  definition: SegmentDefinition,
  asOf: string,
  pageLimit: number,
  afterId: string | null = null,
  membershipId?: string,
) {
  if (!(await segmentAudienceAvailable(client, tenant, definition, asOf)))
    throw new SegmentError('SEGMENT_PREVIEW_UNAVAILABLE');
  const values: unknown[] = [tenant, asOf, definition.storeIds];
  const param = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  const predicates = [
    `m.tenant_id=$1`,
    `m.created_at<=$2`,
    `($3::uuid[] IS NULL OR EXISTS(SELECT 1 FROM qualified a WHERE a.membership_id=m.id AND a.occurred_at >= $2::timestamptz-interval '365 days'))`,
  ];
  if (membershipId) predicates.push(`m.id=${param(membershipId)}::uuid`);
  for (const rule of definition.rules) {
    if (rule.field === 'status') predicates.push(`m.status=ANY(${param(rule.values)}::text[])`);
    if (rule.field === 'joinedAt')
      predicates.push(
        `m.created_at BETWEEN ${param(rule.from)}::timestamptz AND ${param(rule.to)}::timestamptz`,
      );
    if (rule.field === 'recency')
      predicates.push(
        `${rule.mode === 'NOT_WITHIN' ? 'NOT ' : ''}EXISTS(SELECT 1 FROM qualified a WHERE a.membership_id=m.id AND a.occurred_at >= $2::timestamptz-${param(rule.days)}::integer*interval '1 day')`,
      );
    if (rule.field === 'frequency')
      predicates.push(
        `(SELECT count(*) FROM qualified a WHERE a.membership_id=m.id AND a.occurred_at >= $2::timestamptz-${param(rule.days)}::integer*interval '1 day') BETWEEN ${param(rule.min)}::integer AND ${param(rule.max)}::integer`,
      );
    if (rule.field === 'tier')
      predicates.push(
        `(SELECT tier_definition_id FROM fideleo_read_tier_basis($1,m.id,$2)) IS NOT DISTINCT FROM ${param(rule.tierDefinitionId)}::uuid`,
      );
    if (rule.field === 'consent')
      predicates.push(
        `COALESCE((SELECT decision FROM consent_decision d WHERE d.tenant_id=$1 AND d.membership_id=m.id AND d.channel='EMAIL' ORDER BY d.decision_sequence DESC LIMIT 1),'UNSET')=ANY(${param(rule.values)}::text[])`,
      );
  }
  const maxDays = Math.max(
    365,
    ...definition.rules.flatMap((rule) => ('days' in rule ? [rule.days] : [])),
  );
  const lower = param(maxDays),
    after = param(afterId),
    limit = param(pageLimit);
  const result = await client.query<{
    total: number;
    fingerprint: string;
    items: SegmentPreview['items'];
  }>(
    `
        WITH qualified AS MATERIALIZED (
          SELECT a.membership_id,a.occurred_at FROM activity a
          LEFT JOIN LATERAL(SELECT COALESCE(sum(r.quantity),0) AS quantity FROM activity_reversal r
            WHERE r.tenant_id=a.tenant_id AND r.activity_id=a.id AND r.occurred_at<=$2) reversal ON true
          WHERE a.tenant_id=$1 AND a.status='ACCEPTED' AND a.occurred_at<=$2
            AND a.occurred_at >= $2::timestamptz-${lower}::integer*interval '1 day'
            AND ($3::uuid[] IS NULL OR a.store_id=ANY($3::uuid[])) AND a.earned_quantity>reversal.quantity
        ), matched AS MATERIALIZED (
          SELECT m.id,m.status,c.status AS customer_status,m.created_at
          FROM membership m JOIN customer c ON c.id=m.customer_id WHERE ${predicates.join(' AND ')}
        ), page AS (SELECT * FROM matched WHERE (${after}::uuid IS NULL OR id>${after}::uuid) ORDER BY id LIMIT ${limit})
        SELECT (SELECT count(*)::integer FROM matched) AS total,
          (SELECT md5(COALESCE(string_agg(id::text||':'||status||':'||customer_status||':'||created_at::text,'|' ORDER BY id),'')) FROM matched) AS fingerprint,
          (SELECT COALESCE(jsonb_agg(jsonb_build_object('membershipId',id,'status',status,'customerStatus',customer_status,
            'joinedAt',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY id),'[]'::jsonb) FROM page) AS items`,
    values,
  );
  return result.rows[0]!;
}
