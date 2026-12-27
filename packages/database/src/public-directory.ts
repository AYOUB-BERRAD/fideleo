import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { DirectoryError } from '@fideleo/domain';
import {
  directorySearchSchema,
  directoryStoreInputSchema,
  type DirectorySettings,
  type PublicDirectoryPage,
  type PublicStore,
} from '@fideleo/contracts';
import { rollback, withTenantTransaction } from './tenant-context';
function mapped(error: unknown): never {
  if (error instanceof DirectoryError) throw error;
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  const codes: Record<string, DirectoryError['code']> = {
    '42501': 'DIRECTORY_ACCESS_DENIED',
    P7301: 'DIRECTORY_INVALID',
    P7302: 'DIRECTORY_NOT_FOUND',
    P7303: 'DIRECTORY_VERSION_CONFLICT',
    '22P02': 'DIRECTORY_INVALID',
    '23514': 'DIRECTORY_INVALID',
    '23502': 'DIRECTORY_INVALID',
    '57014': 'DIRECTORY_UNAVAILABLE',
    '40001': 'DIRECTORY_ACCESS_DENIED',
    '40P01': 'DIRECTORY_UNAVAILABLE',
  };
  if (codes[code]) throw new DirectoryError(codes[code]);
  throw error;
}
export class PostgresPublicDirectoryRepository {
  constructor(private readonly pool: Pool) {}
  settings(tenant: string, staff: string): Promise<DirectorySettings> {
    return withTenantTransaction(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      return (
        await client.query('SELECT fideleo_directory_settings($1,$2) AS value', [tenant, staff])
      ).rows[0].value;
    }).catch(mapped);
  }
  saveTenant(
    tenant: string,
    staff: string,
    version: number,
    published: boolean,
    requestId: string,
  ) {
    return withTenantTransaction(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query('SELECT fideleo_save_directory_tenant($1,$2,$3,$4,$5)', [
        tenant,
        staff,
        version,
        published,
        requestId,
      ]);
    }).catch(mapped);
  }
  saveStore(
    tenant: string,
    staff: string,
    store: string,
    version: number,
    input: unknown,
    requestId: string,
  ) {
    const body = directoryStoreInputSchema.parse(input);
    return withTenantTransaction(this.pool, tenant, async (client) => {
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query('SELECT fideleo_save_directory_store($1,$2,$3,$4,$5,$6)', [
        tenant,
        staff,
        store,
        version,
        body,
        requestId,
      ]);
    }).catch(mapped);
  }
  async search(input: unknown, storeId?: string): Promise<PublicDirectoryPage> {
    const query = directorySearchSchema.parse(input),
      { cursor, ...criteria } = query;
    const scope = createHash('sha256')
      .update(JSON.stringify({ ...criteria, limit: undefined, storeId }))
      .digest('hex');
    let after: { id: string; distance: number } | null = null;
    if (cursor) {
      try {
        const value = JSON.parse(Buffer.from(cursor, 'base64url').toString());
        if (
          value.scope !== scope ||
          !Number.isFinite(value.distance) ||
          value.distance < 0 ||
          value.distance > 21000 ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(value.id)
        )
          throw new Error();
        after = value;
      } catch {
        throw new DirectoryError('DIRECTORY_INVALID');
      }
    }
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query(
        "SELECT set_config('app.tenant_id','',true),set_config('app.customer_id','',true)",
      );
      const result = await client.query<{
        items: Array<{ payload: PublicStore; sort_distance: number; store_id: string }>;
        as_of: Date;
      }>(
        `SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.sort_distance,d.store_id),'[]'::jsonb) AS items,statement_timestamp() AS as_of FROM fideleo_public_directory($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) d`,
        [
          query.query,
          query.city,
          query.category ?? null,
          query.tenantId ?? null,
          query.nearby?.latitude ?? null,
          query.nearby?.longitude ?? null,
          query.nearby?.radiusKm ?? null,
          query.nearby?.consent ?? false,
          after?.distance ?? null,
          after?.id ?? null,
          storeId ?? null,
          query.limit + 1,
        ],
      );
      await client.query('COMMIT');
      const value = result.rows[0]!,
        rows = value.items.slice(0, query.limit),
        last = rows.at(-1);
      return {
        items: rows.map((x) => x.payload),
        asOf: value.as_of.toISOString(),
        nextCursor:
          value.items.length > query.limit && last
            ? Buffer.from(
                JSON.stringify({ scope, id: last.store_id, distance: last.sort_distance }),
              ).toString('base64url')
            : null,
      };
    } catch (error) {
      broken = await rollback(client);
      return mapped(error);
    } finally {
      client.release(broken);
    }
  }
  async get(storeId: string): Promise<PublicStore> {
    const page = await this.search({ limit: 1 }, storeId);
    if (!page.items[0]) throw new DirectoryError('DIRECTORY_NOT_FOUND');
    return page.items[0];
  }
}
