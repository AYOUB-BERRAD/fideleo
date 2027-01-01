import {
  returnWindowDays,
  type BusinessResultsQuery,
  type BusinessResultsReader,
  type ResultsCounts,
  type ResultsPeriod,
  type StoreResultsCounts,
} from '@fideleo/domain';
import type { Pool } from 'pg';
import { withTenantTransaction } from './tenant-context';

/** Passage net : accepté et pas entièrement annulé depuis (ADR-006), comme dans les segments. */
const netVisit = `activity.status = 'ACCEPTED' AND activity.earned_quantity > (
  SELECT COALESCE(sum(reversal.quantity), 0) FROM activity_reversal reversal
  WHERE reversal.tenant_id = activity.tenant_id AND reversal.activity_id = activity.id
)`;

/**
 * Résultats agrégés d'un commerce (FID-87, ADR-019), lus par le runtime dans le contexte
 * du Tenant : la sécurité par ligne limite chaque requête au commerce courant. Seuls des comptes
 * sortent d'ici, jamais un identifiant de client.
 */
export class PostgresBusinessResultsReader implements BusinessResultsReader {
  constructor(private readonly pool: Pool) {}

  timezone(tenantId: string, storeId: string | null): Promise<string | null> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const result = await client.query<{ timezone: string }>(
        storeId
          ? 'SELECT timezone FROM store WHERE tenant_id = $1 AND id = $2'
          : `SELECT timezone FROM store WHERE tenant_id = $1
             ORDER BY (status = 'ACTIVE') DESC, created_at, id LIMIT 1`,
        storeId ? [tenantId, storeId] : [tenantId],
      );
      return result.rows[0]?.timezone ?? null;
    });
  }

  counts(query: BusinessResultsQuery & { timezone: string }): Promise<ResultsCounts> {
    const { tenantId, storeId, period, timezone } = query;
    // Bornes locales : du premier jour 00:00 au lendemain du dernier jour 00:00, dans le fuseau.
    const parameters = [tenantId, storeId, period.from, period.to, timezone];
    const bounds = `($3::date)::timestamp AT TIME ZONE $5`;
    const end = `($4::date + 1)::timestamp AT TIME ZONE $5`;
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const totals = await client.query<{
        visits: string;
        active_members: string;
        returning_members: string;
      }>(
        `WITH visit AS (
           SELECT membership_id, (occurred_at AT TIME ZONE $5)::date AS day
           FROM activity
           WHERE tenant_id = $1 AND ${netVisit}
             AND ($2::uuid IS NULL OR store_id = $2::uuid)
             AND occurred_at >= ${bounds} AND occurred_at < ${end}
         ), member AS (
           SELECT membership_id, count(DISTINCT day) AS days FROM visit GROUP BY membership_id
         )
         SELECT (SELECT count(*) FROM visit)::text AS visits,
                (SELECT count(*) FROM member)::text AS active_members,
                (SELECT count(*) FROM member WHERE days >= 2)::text AS returning_members`,
        parameters,
      );
      const newcomers = await client.query<{ new_members: string }>(
        `SELECT count(*)::text AS new_members
         FROM (
           SELECT membership_id, min(occurred_at) AS first_visit
           FROM activity
           WHERE tenant_id = $1 AND ${netVisit}
             AND ($2::uuid IS NULL OR store_id = $2::uuid)
           GROUP BY membership_id
         ) first
         WHERE first_visit >= ${bounds} AND first_visit < ${end}`,
        parameters,
      );
      // Compte seul, via une fonction dédiée : le runtime ne lit jamais la table des remises.
      const rewards = await client.query<{ fulfilled: string }>(
        `SELECT fideleo_business_results_fulfilled_count(
           $1, $2::uuid, ${bounds}, ${end}
         )::text AS fulfilled`,
        parameters,
      );
      const daily = await client.query<{ day: string; visits: string; active_members: string }>(
        `SELECT to_char((occurred_at AT TIME ZONE $5)::date, 'YYYY-MM-DD') AS day,
                count(*)::text AS visits,
                count(DISTINCT membership_id)::text AS active_members
         FROM activity
         WHERE tenant_id = $1 AND ${netVisit}
           AND ($2::uuid IS NULL OR store_id = $2::uuid)
           AND occurred_at >= ${bounds} AND occurred_at < ${end}
         GROUP BY 1 ORDER BY 1`,
        parameters,
      );
      const row = totals.rows[0]!;
      return {
        visits: Number(row.visits),
        activeMembers: Number(row.active_members),
        returningMembers: Number(row.returning_members),
        newMembers: Number(newcomers.rows[0]!.new_members),
        rewardsFulfilled: Number(rewards.rows[0]!.fulfilled),
        daily: daily.rows.map((entry) => ({
          day: entry.day,
          visits: Number(entry.visits),
          activeMembers: Number(entry.active_members),
        })),
      };
    });
  }

  returnCohort(
    query: BusinessResultsQuery & { timezone: string },
  ): Promise<{ members: number; returned: number }> {
    return withTenantTransaction(this.pool, query.tenantId, async (client) => {
      const result = await client.query<{ members: string; returned: string }>(
        `WITH visit AS (
           SELECT DISTINCT membership_id, (occurred_at AT TIME ZONE $5)::date AS day
           FROM activity
           WHERE tenant_id = $1 AND ${netVisit}
             AND ($2::uuid IS NULL OR store_id = $2::uuid)
         ), cohort AS (
           SELECT membership_id, min(day) AS first_day FROM visit GROUP BY membership_id
           HAVING min(day) BETWEEN $3::date AND $4::date
         )
         SELECT count(*)::text AS members,
                count(*) FILTER (WHERE EXISTS (
                  SELECT 1 FROM visit
                  WHERE visit.membership_id = cohort.membership_id
                    AND visit.day > cohort.first_day AND visit.day <= cohort.first_day + $6::integer
                ))::text AS returned
         FROM cohort`,
        [
          query.tenantId,
          query.storeId,
          query.period.from,
          query.period.to,
          query.timezone,
          returnWindowDays,
        ],
      );
      const row = result.rows[0]!;
      return { members: Number(row.members), returned: Number(row.returned) };
    });
  }

  storeCounts(query: {
    tenantId: string;
    storeIds: readonly string[] | null;
    period: ResultsPeriod;
  }): Promise<StoreResultsCounts[]> {
    return withTenantTransaction(this.pool, query.tenantId, async (client) => {
      const result = await client.query<{
        id: string;
        name: string;
        visits: string;
        active_members: string;
        returning_members: string;
        new_members: string;
        fulfilled: string;
      }>(
        `WITH scope AS (
           SELECT id, name, status, timezone,
                  ($3::date)::timestamp AT TIME ZONE timezone AS starts_at,
                  ($4::date + 1)::timestamp AT TIME ZONE timezone AS ends_at
           FROM store
           WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
         ), visit AS (
           SELECT activity.store_id, activity.membership_id, activity.occurred_at,
                  (activity.occurred_at AT TIME ZONE scope.timezone)::date AS day,
                  activity.occurred_at >= scope.starts_at AS inside
           FROM activity JOIN scope ON scope.id = activity.store_id
           WHERE activity.tenant_id = $1 AND ${netVisit} AND activity.occurred_at < scope.ends_at
         ), member AS (
           SELECT store_id, membership_id,
                  count(*) FILTER (WHERE inside) AS visits,
                  count(DISTINCT day) FILTER (WHERE inside) AS days,
                  bool_and(inside) AS is_new
           FROM visit GROUP BY store_id, membership_id
         ), totals AS (
           SELECT store_id, sum(visits) AS visits,
                  count(*) FILTER (WHERE days >= 1) AS active_members,
                  count(*) FILTER (WHERE days >= 2) AS returning_members,
                  count(*) FILTER (WHERE is_new) AS new_members
           FROM member GROUP BY store_id
         ), counted AS (
           SELECT scope.id, scope.name, scope.status,
                  COALESCE(totals.visits, 0) AS visits,
                  COALESCE(totals.active_members, 0) AS active_members,
                  COALESCE(totals.returning_members, 0) AS returning_members,
                  COALESCE(totals.new_members, 0) AS new_members,
                  fideleo_business_results_fulfilled_count(
                    $1, scope.id, scope.starts_at, scope.ends_at
                  ) AS fulfilled
           FROM scope LEFT JOIN totals ON totals.store_id = scope.id
         )
         SELECT id, name, visits::text, active_members::text, returning_members::text,
                new_members::text, fulfilled::text
         FROM counted
         WHERE status = 'ACTIVE' OR visits > 0 OR fulfilled > 0
         ORDER BY counted.visits DESC, name, id`,
        [query.tenantId, query.storeIds, query.period.from, query.period.to],
      );
      return result.rows.map((row) => ({
        storeId: row.id,
        name: row.name,
        visits: Number(row.visits),
        activeMembers: Number(row.active_members),
        returningMembers: Number(row.returning_members),
        newMembers: Number(row.new_members),
        rewardsFulfilled: Number(row.fulfilled),
      }));
    });
  }
}
