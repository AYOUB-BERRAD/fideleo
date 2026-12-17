import type { BusinessResultsQuery, BusinessResultsReader, ResultsCounts } from '@fideleo/domain';
import type { Pool } from 'pg';
import { withTenantTransaction } from './tenant-context';

/**
 * Résultats agrégés d'un commerce (FID-87, ADR-019 proposé), lus par le runtime dans le contexte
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
           WHERE tenant_id = $1 AND status = 'ACCEPTED'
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
           WHERE tenant_id = $1 AND status = 'ACCEPTED'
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
         WHERE tenant_id = $1 AND status = 'ACCEPTED'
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
}
