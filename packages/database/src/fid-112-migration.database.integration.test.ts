import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from './migrations';

const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const database = `fid112_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
const directory = path.resolve('packages/database/migrations');

describe('migration 0065, prix de départ (FID-112)', () => {
  const admin = new Pool({ connectionString: migrationUrl });
  let owner: Pool;

  beforeAll(async () => {
    await admin.query(`CREATE DATABASE ${database}`);
    const url = new URL(migrationUrl);
    url.pathname = `/${database}`;
    owner = new Pool({ connectionString: url.toString() });
    await runMigrations(owner, directory);
  }, 60_000);

  afterAll(async () => {
    await owner.end();
    await admin.query(`DROP DATABASE ${database}`);
    await admin.end();
  });

  it('publie les prix une seule fois et garde ceux changés dans la console', async () => {
    const plans = () =>
      owner.query(`SELECT code, monthly_price_mad, max_customers, status, version
                   FROM subscription_plan ORDER BY code`);
    expect((await plans()).rows).toEqual([
      {
        code: 'commerce',
        monthly_price_mad: 397,
        max_customers: null,
        status: 'PUBLISHED',
        version: 2,
      },
      {
        code: 'decouverte',
        monthly_price_mad: 0,
        max_customers: 30,
        status: 'PUBLISHED',
        version: 2,
      },
      {
        code: 'reseau',
        monthly_price_mad: null,
        max_customers: null,
        status: 'DRAFT',
        version: 1,
      },
    ]);
    await owner.query(
      "UPDATE subscription_plan SET monthly_price_mad = 249 WHERE code = 'commerce'",
    );
    await owner.query('UPDATE subscription_settings SET annual_discount_percent = 20');
    await owner.query(
      await readFile(path.join(directory, '0065_fid_112_published_prices.sql'), 'utf8'),
    );
    expect((await plans()).rows[0]).toMatchObject({ monthly_price_mad: 249, version: 2 });
    expect(
      (await owner.query('SELECT annual_discount_percent FROM subscription_settings')).rows,
    ).toEqual([{ annual_discount_percent: 20 }]);
  });
});
