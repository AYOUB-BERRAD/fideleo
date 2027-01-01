import {
  customer360DetailSchema,
  customer360TimelineSchema,
  type Customer360Detail,
  type Customer360List,
  type Customer360ListQuery,
  type Customer360PageQuery,
  type Customer360Profile,
  type Customer360Timeline,
  type CustomerNote,
  type CustomerNotePage,
} from '@fideleo/contracts';
import { Customer360Error, departureRisk, TierError } from '@fideleo/domain';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { withCrmRead, type CrmReadAudit } from './crm-audit';
const localCursorSecret = randomBytes(32);
import type { Pool, PoolClient } from 'pg';
import { netVisit } from './net-visit';
import { withTenantTransaction } from './tenant-context';
import { readMembershipTierInTransaction } from './tiers';

interface Cursor {
  scope: string;
  asOf: string;
  snapshot: string;
  at: string;
  id: string;
}
const instant = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,6}Z$/u.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === `${value.slice(0, 23)}Z`;
function decode(value: string | undefined, scope: string): Cursor | null {
  if (!value) return null;
  try {
    if (value.length > 4096 || !/^[\w-]+$/u.test(value)) throw new Error();
    const item = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Cursor;
    if (
      item.scope !== scope ||
      !instant(item.asOf) ||
      !instant(item.at) ||
      Date.parse(item.asOf) > Date.now() ||
      typeof item.id !== 'string' ||
      item.id.length > 100 ||
      !/^[\w:-]+$/u.test(item.id) ||
      typeof item.snapshot !== 'string' ||
      item.snapshot.length > 2048 ||
      !/^\d+:\d+:(?:\d+(?:,\d+)*)?$/u.test(item.snapshot)
    )
      throw new Error();
    return item;
  } catch {
    throw new Customer360Error('CUSTOMER_360_INVALID');
  }
}
function encode(value: Cursor): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
async function snapshot(client: PoolClient, cursor: Cursor | null) {
  if (cursor) return { asOf: cursor.asOf, snapshot: cursor.snapshot };
  const result = await client.query<{ as_of: Date; snapshot: string }>(
    'SELECT clock_timestamp() AS as_of,pg_current_snapshot()::text AS snapshot',
  );
  return { asOf: result.rows[0]!.as_of.toISOString(), snapshot: result.rows[0]!.snapshot };
}
interface ProfileRow {
  id: string;
  status: Customer360Profile['status'];
  customer_status: Customer360Profile['customerStatus'];
  verified_email: string | null;
  created_at: Date;
  updated_at: Date;
  cursor_at: string;
}
function profile(row: ProfileRow): Customer360Profile {
  return {
    membershipId: row.id,
    status: row.status,
    customerStatus: row.customer_status,
    verifiedEmail: row.verified_email,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}
const profileColumns = `m.id,m.status,c.status AS customer_status,
  CASE WHEN $2::boolean AND c.status='ACTIVE' THEN c.verified_email ELSE NULL END AS verified_email,m.created_at,m.updated_at,to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at`;
async function getProfile(
  client: PoolClient,
  tenantId: string,
  membershipId: string,
  crm: boolean,
) {
  const result = await client.query<ProfileRow>(
    `SELECT ${profileColumns} FROM membership m JOIN customer c ON c.id=m.customer_id WHERE m.tenant_id=$1 AND m.id=$3`,
    [tenantId, crm, membershipId],
  );
  if (!result.rows[0]) throw new Customer360Error('CUSTOMER_360_NOT_FOUND');
  return profile(result.rows[0]);
}
async function readDepartureRisk(
  client: PoolClient,
  tenantId: string,
  membershipId: string,
  memberSince: Date,
  asOf: string,
): Promise<NonNullable<Customer360Detail['departureRisk']>> {
  const result = await client.query<{
    total: string;
    last_visit: Date | null;
    recent: string;
    previous: string;
  }>(
    `SELECT count(*)::text AS total, max(occurred_at) AS last_visit,
            count(*) FILTER (WHERE occurred_at > $3::timestamptz - interval '30 days')::text AS recent,
            count(*) FILTER (WHERE occurred_at <= $3::timestamptz - interval '30 days'
              AND occurred_at > $3::timestamptz - interval '60 days')::text AS previous
     FROM activity
     WHERE tenant_id = $1 AND membership_id = $2 AND occurred_at <= $3::timestamptz
       AND ${netVisit}`,
    [tenantId, membershipId, asOf],
  );
  const row = result.rows[0]!;
  return {
    ...departureRisk(
      {
        memberSince,
        totalVisits: Number(row.total),
        lastVisitAt: row.last_visit,
        visitsLast30Days: Number(row.recent),
        visitsPrevious30Days: Number(row.previous),
      },
      new Date(asOf),
    ),
    asOf,
  };
}
interface NoteRow {
  id: string;
  membership_id: string;
  author_staff_membership_id: string;
  updated_by_staff_membership_id: string;
  body: string;
  revision: number;
  created_at: Date;
  updated_at: Date;
  cursor_at: string;
}
function note(row: NoteRow): CustomerNote {
  return {
    id: row.id,
    membershipId: row.membership_id,
    authorStaffMembershipId: row.author_staff_membership_id,
    updatedByStaffMembershipId: row.updated_by_staff_membership_id,
    body: row.body,
    revision: row.revision,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}
function dbError(error: unknown): never {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
  if (code === 'P4601') throw new Customer360Error('CUSTOMER_360_NOT_FOUND');
  if (code === 'P4602' || code === '22023' || code === '22P02')
    throw new Customer360Error('CUSTOMER_360_INVALID');
  if (code === 'P4603') throw new Customer360Error('CUSTOMER_NOTE_CONFLICT');
  throw error;
}

export class PostgresCustomer360Repository {
  constructor(
    private readonly pool: Pool,
    private readonly cursorSecret: string | Buffer = localCursorSecret,
  ) {}

  list(
    tenantId: string,
    crm: boolean,
    query: Customer360ListQuery,
    audit?: CrmReadAudit,
  ): Promise<Customer360List> {
    const scope = createHmac('sha256', this.cursorSecret)
      .update(JSON.stringify([tenantId, crm, query.status ?? null, query.search ?? null]))
      .digest('hex');
    const cursor = decode(query.cursor, scope);
    if (
      cursor &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(cursor.id)
    )
      throw new Customer360Error('CUSTOMER_360_INVALID');
    return withCrmRead(this.pool, tenantId, audit, async (client) => {
      const readStamp = await snapshot(client, null);
      const stamp = cursor ?? readStamp;
      const rows = await client.query<ProfileRow>(
        `SELECT ${profileColumns}
        FROM membership m JOIN customer c ON c.id=m.customer_id WHERE m.tenant_id=$1
          AND ($3::text IS NULL OR m.status=$3) AND m.created_at<=$4
          AND ($5::timestamptz IS NULL OR (m.created_at,m.id)>($5::timestamptz,$6::uuid))
          AND ($7::text IS NULL OR m.id::text=lower($7) OR ($2::boolean AND c.status='ACTIVE' AND lower(c.verified_email)=lower($7)))
        ORDER BY m.created_at,m.id LIMIT $8`,
        [
          tenantId,
          crm,
          query.status ?? null,
          stamp.asOf,
          cursor?.at ?? null,
          cursor?.id ?? null,
          query.search ?? null,
          query.limit + 1,
        ],
      );
      const items = rows.rows.slice(0, query.limit).map(profile);
      const last = items.at(-1);
      return {
        items,
        asOf: readStamp.asOf,
        access: crm ? 'CRM' : 'MINIMAL',
        nextCursor:
          rows.rows.length > query.limit && last
            ? encode({
                scope,
                ...stamp,
                at: rows.rows[items.length - 1]!.cursor_at,
                id: last.membershipId,
              })
            : null,
      };
    });
  }

  async get(
    tenantId: string,
    membershipId: string,
    crm: boolean,
    audit?: CrmReadAudit,
  ): Promise<Customer360Detail> {
    // Existing canonical loyalty reads settle due expirations. Retry a serialization race rather
    // than mixing different snapshots or substituting the CRM payload for an authoritative balance.
    for (let attempt = 0; ; attempt++) {
      try {
        return await withCrmRead(this.pool, tenantId, audit, async (client) => {
          const stamp = await snapshot(client, null);
          const fresh = { asOf: stamp.asOf, sourceAsOf: stamp.asOf, status: 'CURRENT' as const };
          const member = await getProfile(client, tenantId, membershipId, crm);
          const result: Customer360Detail = {
            profile: member,
            access: crm ? 'CRM' : 'MINIMAL',
            freshness: fresh,
            loyalty: null,
            consent: null,
            engagement: null,
            departureRisk: null,
          };
          if (!crm) return result;
          if (member.status === 'ACTIVE' && member.customerStatus === 'ACTIVE')
            result.departureRisk = await readDepartureRisk(
              client,
              tenantId,
              membershipId,
              new Date(member.createdAt),
              stamp.asOf,
            );
          const accounts = await client.query<{ id: string; unit: 'POINTS' | 'VISITS' }>(
            `SELECT a.id,a.unit FROM loyalty_account a JOIN loyalty_program p ON p.tenant_id=a.tenant_id AND p.id=a.program_id WHERE a.tenant_id=$1 AND a.membership_id=$2 ORDER BY (p.status='ACTIVE') DESC,a.created_at DESC,a.id DESC LIMIT 1`,
            [tenantId, membershipId],
          );
          const account = accounts.rows[0];
          if (account) {
            const position = await client.query<{
              balance: string;
              available: string;
              debt: string;
              active_holds: string;
            }>('SELECT * FROM fideleo_loyalty_position($1,$2,$3)', [
              tenantId,
              account.id,
              stamp.asOf,
            ]);
            const row = position.rows[0]!;
            result.loyalty = {
              unit: account.unit,
              balance: row.balance,
              available: row.available,
              debt: row.debt,
              activeHolds: row.active_holds,
              freshness: fresh,
            };
          }
          const consent = await client.query<{ decision: 'GRANTED' | 'DENIED'; recorded_at: Date }>(
            `SELECT decision,recorded_at FROM consent_decision WHERE tenant_id=$1 AND membership_id=$2 AND channel='EMAIL' ORDER BY decision_sequence DESC LIMIT 1`,
            [tenantId, membershipId],
          );
          result.consent = {
            decision: consent.rows[0]?.decision ?? null,
            decidedAt: consent.rows[0]?.recorded_at.toISOString() ?? null,
            freshness: fresh,
          };
          try {
            const tier = await readMembershipTierInTransaction(
              client,
              membershipId,
              new Date(stamp.asOf),
              21,
            );
            const projection = await client.query<{ current: boolean }>(
              'SELECT fideleo_customer_360_tier_current($1,$2,$3,$4,$5,$6) AS current',
              [
                tenantId,
                membershipId,
                tier.programId,
                tier.programVersionId,
                tier.current?.id ?? null,
                stamp.asOf,
              ],
            );
            const challenges = await client.query<{
              value: {
                items: Array<{
                  id: string;
                  name: string;
                  progress: string;
                  target: string;
                  completedAt: string | null;
                  disqualifiedAt: string | null;
                }>;
              };
            }>('SELECT fideleo_read_membership_challenges($1,$2,$3,NULL) AS value', [
              tenantId,
              membershipId,
              stamp.asOf,
            ]);
            const streaks = await client.query<{
              value: {
                items: Array<{
                  id: string;
                  name: string;
                  consecutiveSuccesses: number;
                  targetPeriods: number;
                  timezone: string;
                }>;
              };
            }>('SELECT fideleo_read_membership_streaks($1,$2,$3,NULL) AS value', [
              tenantId,
              membershipId,
              stamp.asOf,
            ]);
            result.engagement = {
              // Backfill also updates state.updated_at without processing assignments. A pending
              // projection has no trustworthy source watermark; never substitute the request time.
              freshness: projection.rows[0]!.current
                ? fresh
                : { asOf: stamp.asOf, sourceAsOf: null, status: 'STALE' },
              tier: {
                name: tier.current?.name ?? null,
                nextName: tier.next?.name ?? null,
                qualifyingUnits: tier.qualifyingUnits.toString(),
                unitsToNext: tier.unitsToNext?.toString() ?? null,
                history: tier.history.slice(0, 20).map((item) => ({
                  id: item.id,
                  name: item.tierName,
                  startsAt: item.startsAt.toISOString(),
                  endsAt: item.endsAt?.toISOString() ?? null,
                  qualifyingUnits: item.qualifyingUnits.toString(),
                })),
                historyTruncated: tier.history.length > 20,
              },
              challenges: challenges.rows[0]!.value.items.map(
                ({ id, name, progress, target, completedAt, disqualifiedAt }) => ({
                  id,
                  name,
                  progress,
                  target,
                  completedAt: completedAt ? new Date(completedAt).toISOString() : null,
                  disqualifiedAt: disqualifiedAt ? new Date(disqualifiedAt).toISOString() : null,
                }),
              ),
              streaks: streaks.rows[0]!.value.items.map(
                ({ id, name, consecutiveSuccesses, targetPeriods, timezone }) => ({
                  id,
                  name,
                  consecutiveSuccesses,
                  targetPeriods,
                  timezone,
                }),
              ),
            };
          } catch (error) {
            if (!(error instanceof TierError) || error.code !== 'TIER_PROGRAM_UNAVAILABLE')
              throw error;
            result.engagement = {
              freshness: { asOf: stamp.asOf, sourceAsOf: null, status: 'UNAVAILABLE' },
              tier: null,
              challenges: [],
              streaks: [],
            };
          }
          return customer360DetailSchema.parse(result);
        });
      } catch (error) {
        if (
          attempt < 2 &&
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === '40001'
        )
          continue;
        throw error;
      }
    }
  }

  timeline(
    tenantId: string,
    membershipId: string,
    query: Customer360PageQuery,
    audit?: CrmReadAudit,
  ): Promise<Customer360Timeline> {
    const scope = JSON.stringify([tenantId, membershipId, 'timeline']);
    const cursor = decode(query.cursor, scope);
    return withCrmRead(this.pool, tenantId, audit, async (client) => {
      const stamp = await snapshot(client, cursor);
      try {
        const rows = await client.query<{
          id: string;
          kind: Customer360Timeline['items'][number]['kind'];
          occurred_at: Date;
          quantity: string | null;
          cursor_at: string;
        }>(
          `SELECT *,to_char(occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at FROM fideleo_customer_360_timeline($1,$2,$3,$4::pg_snapshot,$5,$6,$7)`,
          [
            tenantId,
            membershipId,
            stamp.asOf,
            stamp.snapshot,
            cursor?.at ?? null,
            cursor?.id ?? null,
            query.limit + 1,
          ],
        );
        const items = rows.rows.slice(0, query.limit).map((r) => ({
          id: r.id,
          kind: r.kind,
          occurredAt: r.occurred_at.toISOString(),
          quantity: r.quantity,
        }));
        const last = items.at(-1);
        return customer360TimelineSchema.parse({
          items,
          asOf: stamp.asOf,
          nextCursor:
            rows.rows.length > query.limit && last
              ? encode({ scope, ...stamp, at: rows.rows[items.length - 1]!.cursor_at, id: last.id })
              : null,
        });
      } catch (error) {
        return dbError(error);
      }
    });
  }

  notes(
    tenantId: string,
    membershipId: string,
    query: Customer360PageQuery,
    audit?: CrmReadAudit,
  ): Promise<CustomerNotePage> {
    const scope = JSON.stringify([tenantId, membershipId, 'notes']);
    const cursor = decode(query.cursor, scope);
    if (
      cursor &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(cursor.id)
    )
      throw new Customer360Error('CUSTOMER_360_INVALID');
    return withCrmRead(this.pool, tenantId, audit, async (client) => {
      const readStamp = await snapshot(client, null);
      const stamp = cursor ?? readStamp;
      const member = await getProfile(client, tenantId, membershipId, true);
      // Historical free text may contain PII. Never return it after global closure/erasure.
      if (member.customerStatus === 'CLOSED')
        return { items: [], nextCursor: null, asOf: readStamp.asOf };
      const rows = await client.query<NoteRow>(
        `SELECT *,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at FROM customer_note WHERE tenant_id=$1 AND membership_id=$2 AND created_at<=$3 AND ($4::timestamptz IS NULL OR (created_at,id)>($4::timestamptz,$5::uuid)) ORDER BY created_at,id LIMIT $6`,
        [
          tenantId,
          membershipId,
          stamp.asOf,
          cursor?.at ?? null,
          cursor?.id ?? null,
          query.limit + 1,
        ],
      );
      const items = rows.rows.slice(0, query.limit).map(note);
      const last = items.at(-1);
      return {
        items,
        asOf: readStamp.asOf,
        nextCursor:
          rows.rows.length > query.limit && last
            ? encode({ scope, ...stamp, at: rows.rows[items.length - 1]!.cursor_at, id: last.id })
            : null,
      };
    });
  }

  writeNote(
    tenantId: string,
    membershipId: string,
    staffId: string,
    body: string,
    requestId: string,
    noteId?: string,
    revision = 0,
  ): Promise<CustomerNote> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      try {
        const result = await client.query<NoteRow>(
          'SELECT * FROM fideleo_write_customer_note($1,$2,$3,$4,$5,$6,$7)',
          [tenantId, membershipId, noteId ?? randomUUID(), staffId, body, revision, requestId],
        );
        return note(result.rows[0]!);
      } catch (error) {
        return dbError(error);
      }
    });
  }
}
