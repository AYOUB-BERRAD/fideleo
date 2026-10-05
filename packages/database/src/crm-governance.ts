import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { CrmError, SegmentError } from '@fideleo/domain';
import {
  createCrmExportSchema,
  crmPageQuerySchema,
  crmExportDocumentSchema,
  segmentDefinitionSchema,
  type CrmExportJob,
  type CrmExportDocument,
  type CrmAuditEvent,
  type SegmentDefinition,
} from '@fideleo/contracts';
import { withTenantSnapshotTransaction, withTenantTransaction } from './tenant-context';
import { authorizeSegmentDefinition, readSegmentAudience } from './segments';
interface Actor {
  role: 'OWNER' | 'MANAGER';
  allStores: boolean;
  storeIds: string[];
}
interface JobRow {
  id: string;
  requested_by: string;
  membership_id: string | null;
  segment_id: string | null;
  segment_version: number | null;
  definition: SegmentDefinition | null;
  scope: Actor;
  max_rows: number;
  status: 'QUEUED' | 'PROCESSING' | 'READY' | 'FAILED';
  created_at: Date;
  expires_at: Date;
  prepared_at: Date | null;
  prepared_count: number | null;
  failure_code: CrmExportJob['failureCode'];
  cursor_at?: string;
}
const signature = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const source = (row: JobRow): CrmExportJob['source'] =>
  row.membership_id
    ? { source: 'MEMBERSHIP', membershipId: row.membership_id }
    : { source: 'SEGMENT', segmentId: row.segment_id!, segmentVersion: row.segment_version! };
const fields = (row: JobRow): CrmExportJob['fields'] =>
  row.scope.allStores
    ? ['membershipId', 'status', 'joinedAt', 'verifiedEmail']
    : ['membershipId', 'status', 'joinedAt'];
function job(row: JobRow, staff: string, actor: Actor, now: Date): CrmExportJob {
  return {
    id: row.id,
    requestedBy: row.requested_by,
    source: source(row),
    status: row.expires_at <= now ? 'EXPIRED' : row.status,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    preparedAt: row.prepared_at?.toISOString() ?? null,
    preparedCount: row.prepared_count,
    failureCode: row.failure_code,
    fields: fields(row),
    canDownload:
      row.requested_by === staff &&
      row.status === 'READY' &&
      row.expires_at > now &&
      signature(row.scope) === signature(actor),
  };
}
function mapError(error: unknown): never {
  if (error instanceof CrmError) throw error;
  if (error instanceof SegmentError)
    throw new CrmError(
      error.code === 'SEGMENT_SCOPE_DENIED' ? 'CRM_ACCESS_CHANGED' : 'CRM_UNAVAILABLE',
    );
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  const mapped: Record<string, CrmError['code']> = {
    '42501': 'CRM_ACCESS_CHANGED',
    P4801: 'CRM_INVALID',
    P4802: 'CRM_NOT_FOUND',
    P4803: 'CRM_CONFLICT',
    P4804: 'CRM_SOURCE_CHANGED',
    '22P02': 'CRM_INVALID',
    '22007': 'CRM_INVALID',
    '22008': 'CRM_INVALID',
    '57014': 'CRM_UNAVAILABLE',
    '40001': 'CRM_ACCESS_CHANGED',
    '40P01': 'CRM_UNAVAILABLE',
  };
  if (mapped[code]) throw new CrmError(mapped[code]);
  throw error;
}
async function actorFor(client: PoolClient, tenant: string, staff: string): Promise<Actor> {
  return (
    await client.query<{ value: Actor }>('SELECT fideleo_crm_actor($1,$2) AS value', [
      tenant,
      staff,
    ])
  ).rows[0]!.value;
}
interface Cursor {
  scope: string;
  at: string;
  id: string;
  asOf: string;
}
const instant = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,6}Z$/u.test(value) &&
  !value.startsWith('0000-') &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === `${value.slice(0, 23)}Z`;
function decode(raw: string | undefined, scope: string): Cursor | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString()) as Cursor;
    if (
      value.scope !== scope ||
      !instant(value.at) ||
      !instant(value.asOf) ||
      !/^[a-f0-9-]{36}$/u.test(value.id)
    )
      throw new Error();
    return value;
  } catch {
    throw new CrmError('CRM_INVALID');
  }
}
const encode = (value: Cursor) => Buffer.from(JSON.stringify(value)).toString('base64url');
export const CRM_EXPORT_MAX_BYTES = 4 * 1024 * 1024;

export class PostgresCrmGovernanceRepository {
  constructor(
    private readonly pool: Pool,
    private readonly options: { accessSeconds?: number; maxRows?: number; now?: () => Date } = {},
  ) {}
  private now() {
    return this.options.now?.() ?? new Date();
  }
  actor(tenant: string, staff: string) {
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      return actorFor(client, tenant, staff);
    }).catch(mapError);
  }
  async create(
    tenant: string,
    staff: string,
    key: string,
    input: unknown,
    requestId: string,
  ): Promise<CrmExportJob> {
    const selection = createCrmExportSchema.parse(input);
    return withTenantTransaction(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      const actor = await actorFor(client, tenant, staff);
      // Authorization of a single restricted-store member is the same 365-day attachment as a segment.
      if (selection.source === 'MEMBERSHIP' && !actor.allStores) {
        const definition: SegmentDefinition = {
          version: 1,
          storeIds: actor.storeIds,
          rules: [],
        };
        const audience = await readSegmentAudience(
          client,
          tenant,
          definition,
          this.now().toISOString(),
          1,
          null,
          selection.membershipId,
        );
        if (audience.total !== 1) throw new CrmError('CRM_NOT_FOUND');
      }
      const row = (
        await client.query<JobRow>(
          'SELECT * FROM fideleo_create_crm_export($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [
            tenant,
            staff,
            key,
            selection.source === 'MEMBERSHIP' ? selection.membershipId : null,
            selection.source === 'SEGMENT' ? selection.segmentId : null,
            selection.source === 'SEGMENT' ? selection.segmentVersion : null,
            this.options.accessSeconds ?? 600,
            this.options.maxRows ?? 1000,
            requestId,
          ],
        )
      ).rows[0]!;
      return job(row, staff, actor, this.now());
    }).catch(mapError);
  }
  list(tenant: string, staff: string, input: unknown) {
    const query = crmPageQuerySchema.parse(input);
    if (query.kind) throw new CrmError('CRM_INVALID');
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      const actor = await actorFor(client, tenant, staff),
        scope = signature([tenant, staff, actor, 'exports']),
        cursor = decode(query.cursor, scope),
        now = this.now();
      const result = await client.query<JobRow>(
        `SELECT *,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at FROM crm_export_job WHERE tenant_id=$1 AND ($2::boolean OR (requested_by=$3 AND scope=$7::jsonb)) AND ($4::timestamptz IS NULL OR (created_at,id)<($4,$5::uuid)) ORDER BY created_at DESC,id DESC LIMIT $6`,
        [
          tenant,
          actor.role === 'OWNER',
          staff,
          cursor?.at ?? null,
          cursor?.id ?? null,
          query.limit + 1,
          JSON.stringify(actor),
        ],
      );
      const rows = result.rows.slice(0, query.limit),
        last = rows.at(-1),
        asOf = now.toISOString();
      return {
        items: rows.map((row) => job(row, staff, actor, now)),
        asOf,
        nextCursor:
          result.rows.length > query.limit && last
            ? encode({ scope, at: last.cursor_at!, id: last.id, asOf })
            : null,
      };
    }).catch(mapError);
  }
  get(tenant: string, staff: string, id: string) {
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      const actor = await actorFor(client, tenant, staff);
      const row = (
        await client.query<JobRow>(
          'SELECT * FROM crm_export_job WHERE tenant_id=$1 AND id=$2 AND ($3::boolean OR (requested_by=$4 AND scope=$5::jsonb))',
          [tenant, id, actor.role === 'OWNER', staff, JSON.stringify(actor)],
        )
      ).rows[0];
      if (!row) throw new CrmError('CRM_NOT_FOUND');
      return job(row, staff, actor, this.now());
    }).catch(mapError);
  }
  audit(tenant: string, staff: string, input: unknown) {
    const query = crmPageQuerySchema.parse(input);
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      const actor = await actorFor(client, tenant, staff);
      if (actor.role !== 'OWNER') throw new CrmError('CRM_ACCESS_CHANGED');
      const scope = signature([tenant, staff, actor, query.kind ?? null, 'audit']),
        cursor = decode(query.cursor, scope),
        asOf = this.now().toISOString();
      const result = await client.query<{
        id: string;
        staff_membership_id: string;
        kind: CrmAuditEvent['kind'];
        membership_id: string | null;
        export_id: string | null;
        item_count: number | null;
        request_id: string;
        occurred_at: Date;
        cursor_at: string;
      }>(
        `SELECT *,to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at FROM fideleo_read_crm_audit($1,$2,$3,$4,$5,$6)`,
        [
          tenant,
          staff,
          query.kind ?? null,
          cursor?.at ?? null,
          cursor?.id ?? null,
          query.limit + 1,
        ],
      );
      const rows = result.rows.slice(0, query.limit),
        last = rows.at(-1);
      return {
        items: rows.map((r) => ({
          id: r.id,
          staffMembershipId: r.staff_membership_id,
          kind: r.kind,
          membershipId: r.membership_id,
          exportId: r.export_id,
          itemCount: r.item_count,
          requestId: r.request_id,
          occurredAt: r.occurred_at.toISOString(),
        })),
        asOf,
        nextCursor:
          result.rows.length > query.limit && last
            ? encode({ scope, at: last.cursor_at, id: last.id, asOf })
            : null,
      };
    }).catch(mapError);
  }
  private async audience(
    client: PoolClient,
    tenant: string,
    staff: string,
    row: JobRow,
    asOf: string,
  ) {
    const actor = await actorFor(client, tenant, staff);
    if (row.requested_by !== staff || signature(actor) !== signature(row.scope))
      throw new CrmError('CRM_ACCESS_CHANGED');
    const definition: SegmentDefinition = row.definition
      ? segmentDefinitionSchema.parse(row.definition)
      : { version: 1, storeIds: actor.allStores ? null : actor.storeIds, rules: [] };
    if (row.definition) await authorizeSegmentDefinition(client, tenant, staff, definition);
    // A missing tier source must not silently become a valid empty/no-tier audience.
    if (definition.rules.some((r) => r.field === 'tier')) {
      const programs = await client.query(
        `SELECT 1 FROM program_version v JOIN loyalty_program p ON p.tenant_id=v.tenant_id AND p.id=v.program_id WHERE v.tenant_id=$1 AND p.status='ACTIVE' AND v.status IN ('PUBLISHED','RETIRED') AND v.published_at<=$2 AND v.effective_from<=$2 AND (v.retired_at IS NULL OR $2<v.retired_at) LIMIT 1`,
        [tenant, asOf],
      );
      if (!programs.rowCount) throw new CrmError('CRM_UNAVAILABLE');
    }
    const result = await readSegmentAudience(
      client,
      tenant,
      definition,
      asOf,
      row.max_rows + 1,
      null,
      row.membership_id ?? undefined,
    );
    if (result.total > row.max_rows) throw new CrmError('CRM_EXPORT_LIMIT');
    if (row.membership_id && result.total !== 1) throw new CrmError('CRM_NOT_FOUND');
    return result;
  }
  prepare(tenant: string, staff: string, id: string) {
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL statement_timeout='5s'");
      const row = (
        await client.query<JobRow>('SELECT * FROM crm_export_job WHERE tenant_id=$1 AND id=$2', [
          tenant,
          id,
        ])
      ).rows[0];
      if (!row) throw new CrmError('CRM_NOT_FOUND');
      if (row.expires_at <= this.now()) throw new CrmError('CRM_EXPORT_EXPIRED');
      return (await this.audience(client, tenant, staff, row, this.now().toISOString())).total;
    }).catch(mapError);
  }
  download(
    tenant: string,
    staff: string,
    id: string,
    requestId: string,
  ): Promise<CrmExportDocument> {
    return withTenantSnapshotTransaction(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL statement_timeout='5s'");
      const row = (
        await client.query<JobRow>(
          'SELECT * FROM crm_export_job WHERE tenant_id=$1 AND id=$2 AND requested_by=$3',
          [tenant, id, staff],
        )
      ).rows[0];
      if (!row) throw new CrmError('CRM_NOT_FOUND');
      const now = this.now();
      if (row.expires_at <= now) throw new CrmError('CRM_EXPORT_EXPIRED');
      if (row.status !== 'READY' || !row.prepared_at) throw new CrmError('CRM_EXPORT_NOT_READY');
      const selected = await this.audience(client, tenant, staff, row, now.toISOString());
      // Lock Customers in deterministic global-ID order against closure/erasure before producing PII.
      const profiles = await client.query<{ membership_id: string; verified_email: string | null }>(
        `SELECT m.id AS membership_id,CASE WHEN $3::boolean AND c.status='ACTIVE' THEN c.verified_email ELSE NULL END AS verified_email FROM customer c JOIN membership m ON m.customer_id=c.id WHERE m.tenant_id=$1 AND m.id=ANY($2::uuid[]) ORDER BY c.id FOR SHARE OF c`,
        [tenant, selected.items.map((x) => x.membershipId), row.scope.allStores],
      );
      const emails = new Map(profiles.rows.map((r) => [r.membership_id, r.verified_email]));
      const document = crmExportDocumentSchema.parse({
        schemaVersion: 1,
        exportId: id,
        asOf: now.toISOString(),
        preparedAt: row.prepared_at.toISOString(),
        source: source(row),
        fields: fields(row),
        items: selected.items.map((item) => ({
          membershipId: item.membershipId,
          status: item.status,
          joinedAt: item.joinedAt,
          ...(row.scope.allStores ? { verifiedEmail: emails.get(item.membershipId) ?? null } : {}),
        })),
      });
      if (Buffer.byteLength(JSON.stringify(document)) > CRM_EXPORT_MAX_BYTES)
        throw new CrmError('CRM_EXPORT_LIMIT');
      if (row.expires_at <= this.now()) throw new CrmError('CRM_EXPORT_EXPIRED');
      await client.query('SELECT fideleo_crm_audit($1,$2,$3,$4,$5,$6,$7)', [
        tenant,
        staff,
        'EXPORT_DOWNLOADED',
        row.membership_id,
        id,
        document.items.length,
        requestId,
      ]);
      return document;
    }).catch(mapError);
  }
}
export class PostgresCrmExportProcessor {
  constructor(
    private readonly worker: Pool,
    private readonly runtime: Pool,
  ) {}
  async processDue(limit = 1) {
    const claimed = await this.worker.query<{
      id: string;
      tenant_id: string;
      requested_by: string;
      lease_id: string;
    }>('SELECT * FROM fideleo_claim_crm_exports($1)', [limit]);
    let prepared = 0,
      failed = 0;
    for (const row of claimed.rows) {
      let count: number | null = null,
        failure: CrmExportJob['failureCode'] = null;
      try {
        count = await new PostgresCrmGovernanceRepository(this.runtime).prepare(
          row.tenant_id,
          row.requested_by,
          row.id,
        );
      } catch (error) {
        failure =
          error instanceof CrmError
            ? error.code === 'CRM_ACCESS_CHANGED'
              ? 'ACCESS_CHANGED'
              : error.code === 'CRM_EXPORT_LIMIT'
                ? 'LIMIT_EXCEEDED'
                : 'SOURCE_UNAVAILABLE'
            : 'PREPARATION_FAILED';
      }
      const complete = await withTenantTransaction(
        this.worker,
        row.tenant_id,
        async (client) =>
          (
            await client.query<{ value: boolean }>(
              'SELECT fideleo_finish_crm_export($1,$2,$3,$4,$5) AS value',
              [row.tenant_id, row.id, row.lease_id, count, failure],
            )
          ).rows[0]!.value,
      );
      if (complete) {
        if (failure) failed++;
        else prepared++;
      }
    }
    return { claimed: claimed.rowCount ?? 0, prepared, failed };
  }
}
