import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PostgresCustomerDataRightsRepository,
  PostgresCustomerErasureJournalRepository,
} from './customer-data-rights';
import { PostgresConsentRepository } from './consents';
import { PostgresCustomerQrRepository } from './customer-qr';
import { PostgresMembershipRepository } from './memberships';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid27-db-${randomUUID().slice(0, 8)}`;
const origin = new Date('2026-09-15T08:00:00.000Z');

describe('PostgreSQL Customer data rights', () => {
  const runtime = new Pool({ connectionString: runtimeUrl, max: 16 });
  const owner = new Pool({ connectionString: migrationUrl });
  const rights = new PostgresCustomerDataRightsRepository(runtime);
  const journal = new PostgresCustomerErasureJournalRepository(owner);
  const memberships = new PostgresMembershipRepository(runtime);
  const consents = new PostgresConsentRepository(runtime);
  const qr = new PostgresCustomerQrRepository(runtime);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const customerIds = new Set<string>();

  async function customer(suffix: string): Promise<{ id: string; email: string; subject: string }> {
    const value = {
      id: randomUUID(),
      email: `${prefix}-${suffix}@example.test`,
      subject: `${prefix}-${suffix}-subject`,
    };
    await owner.query(
      `INSERT INTO customer (
         id, provider, subject, verified_email, email_verified_at,
         status, created_at, updated_at, closed_at
       ) VALUES ($1, 'workos', $2, $3, $4, 'ACTIVE', $4, $4, NULL)`,
      [value.id, value.subject, value.email, origin],
    );
    customerIds.add(value.id);
    return value;
  }

  async function membership(tenantId: string, customerId: string, suffix: string): Promise<string> {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO membership (
         id, tenant_id, customer_id, status, created_at, updated_at,
         suspended_at, closed_at, reactivated_at
       ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
      [id, tenantId, customerId, new Date(origin.getTime() + suffix.length)],
    );
    return id;
  }

  async function consent(
    tenantId: string,
    membershipId: string,
    emailMarker: string,
  ): Promise<string> {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO consent_decision (
         id, tenant_id, membership_id, channel, decision, policy_version,
         policy_text, collection_source, decision_sequence, recorded_at
       ) VALUES ($1, $2, $3, 'EMAIL', 'GRANTED', 'email-marketing-v1',
                 $4, 'CUSTOMER_APP', 1, $5)`,
      [id, tenantId, membershipId, `Consent policy for ${emailMarker}`, origin],
    );
    return id;
  }

  async function grant(customerId: string, issuedAt: Date) {
    const value = {
      id: randomUUID(),
      customerId,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 600_000),
    };
    await expect(rights.createExportGrant(value)).resolves.toEqual(value);
    return value;
  }

  async function erase(customerId: string, at: Date) {
    const tombstone = await rights.requestErasure({
      id: randomUUID(),
      customerId,
      requestedAt: at,
    });
    expect(tombstone).not.toBeNull();
    const erased = await rights.applyErasure({ id: randomUUID(), customerId });
    expect(erased).not.toBeNull();
    return { tombstone: tombstone!, erased: erased! };
  }

  async function cleanup(): Promise<void> {
    const ids = [...customerIds];
    if (ids.length > 0) {
      await owner.query(
        'DELETE FROM customer_erasure_journal WHERE customer_id = ANY($1::uuid[])',
        [ids],
      );
      await owner.query('DELETE FROM customer_export_grant WHERE customer_id = ANY($1::uuid[])', [
        ids,
      ]);
      await owner.query('DELETE FROM qr_operation_context WHERE customer_id = ANY($1::uuid[])', [
        ids,
      ]);
      await owner.query('DELETE FROM customer_qr_token WHERE customer_id = ANY($1::uuid[])', [ids]);
      await owner.query(
        `DELETE FROM consent_decision
         WHERE membership_id IN (SELECT id FROM membership WHERE customer_id = ANY($1::uuid[]))`,
        [ids],
      );
      await owner.query('DELETE FROM membership WHERE customer_id = ANY($1::uuid[])', [ids]);
      await owner.query('DELETE FROM customer WHERE id = ANY($1::uuid[])', [ids]);
      customerIds.clear();
    }
    await owner.query('DELETE FROM tenant WHERE slug LIKE $1', [`${prefix}%`]);
  }

  beforeAll(async () => {
    await cleanup();
    for (const [id, suffix] of [
      [tenantA, 'a'],
      [tenantB, 'b'],
    ] as const) {
      await owner.query(
        `INSERT INTO tenant (
           id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
         ) VALUES ($1, $2, $3, 'ACTIVE', 'fr-FR', $4, $5, $5, NULL)`,
        [id, `FID-27 ${suffix}`, `${prefix}-${suffix}`, { primaryColor: '#123ABC' }, origin],
      );
    }
  });

  afterAll(async () => {
    await cleanup();
    await Promise.all([runtime.end(), owner.end()]);
  });

  it('exports the authenticated Customer across tenants and recursively excludes every other Customer', async () => {
    const x = await customer('export-x');
    const y = await customer('export-y');
    const xA = await membership(tenantA, x.id, 'xa');
    const xB = await membership(tenantB, x.id, 'xb');
    const yA = await membership(tenantA, y.id, 'ya');
    const xConsentA = await consent(tenantA, xA, 'X-A');
    const xConsentB = await consent(tenantB, xB, 'X-B');
    const yConsent = await consent(tenantA, yA, 'Y-A');
    const issued = await grant(x.id, new Date('2026-09-15T10:00:00.000Z'));

    const exported = await rights.downloadExport({
      customerId: x.id,
      exportId: issued.id,
      now: new Date('2026-09-15T10:00:01.000Z'),
    });
    expect(exported).toMatchObject({
      schemaVersion: 1,
      customer: { id: x.id, verifiedEmail: x.email },
    });
    expect(
      new Map(
        exported?.memberships.map(({ membership: value }) => [value.id, value.tenantId]) ?? [],
      ),
    ).toEqual(
      new Map([
        [xA, tenantA],
        [xB, tenantB],
      ]),
    );
    const payload = JSON.stringify(exported);
    for (const expected of [x.id, x.email, xA, xB, xConsentA, xConsentB]) {
      expect(payload).toContain(expected);
    }
    for (const forbidden of [y.id, y.email, y.subject, yA, yConsent]) {
      expect(payload).not.toContain(forbidden);
    }
    expect(payload).not.toMatch(/tokenHash|token_hash|provider|subject/iu);
  });

  it('accepts expiresAt minus one millisecond and rejects at and after expiresAt', async () => {
    const value = await customer('expiry');
    const before = await grant(value.id, new Date('2026-09-15T11:00:00.000Z'));
    await expect(
      rights.downloadExport({
        customerId: value.id,
        exportId: before.id,
        now: new Date(before.expiresAt.getTime() - 1),
      }),
    ).resolves.not.toBeNull();
    const exact = await grant(value.id, new Date('2026-09-15T12:00:00.000Z'));
    await expect(
      rights.downloadExport({ customerId: value.id, exportId: exact.id, now: exact.expiresAt }),
    ).resolves.toBeNull();
    const after = await grant(value.id, new Date('2026-09-15T13:00:00.000Z'));
    await expect(
      rights.downloadExport({
        customerId: value.id,
        exportId: after.id,
        now: new Date(after.expiresAt.getTime() + 1),
      }),
    ).resolves.toBeNull();
  });

  it('serializes 12 closures, preserves one closed_at, and revokes QR plus export grants', async () => {
    const value = await customer('closure-race');
    const membershipId = await membership(tenantA, value.id, 'closure');
    const exportGrant = await grant(value.id, new Date('2026-09-15T14:00:00.000Z'));
    const qrValue = 'closure-race-token';
    await qr.issueForCustomer({
      id: randomUUID(),
      customerId: value.id,
      tokenHash: createHash('sha256').update(qrValue).digest('hex'),
      issuedAt: new Date('2026-09-15T14:00:00.000Z'),
      expiresAt: new Date('2026-09-15T15:00:00.000Z'),
    });
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        rights.closeCustomer(value.id, new Date(Date.parse('2026-09-15T14:01:00.000Z') + index)),
      ),
    );
    expect(new Set(results.map((result) => result?.closedAt?.toISOString()))).toHaveLength(1);
    expect(results.every((result) => result?.status === 'CLOSED')).toBe(true);
    const state = await owner.query<{
      memberships: string;
      qr_revoked_at: Date | null;
      export_revoked_at: Date | null;
    }>(
      `SELECT
         (SELECT count(*) FROM membership WHERE id = $1)::text AS memberships,
         (SELECT revoked_at FROM customer_qr_token WHERE customer_id = $2) AS qr_revoked_at,
         (SELECT revoked_at FROM customer_export_grant WHERE id = $3) AS export_revoked_at`,
      [membershipId, value.id, exportGrant.id],
    );
    expect(state.rows[0]).toMatchObject({
      memberships: '1',
      qr_revoked_at: expect.any(Date),
      export_revoked_at: expect.any(Date),
    });
    await expect(
      qr.issueForCustomer({
        id: randomUUID(),
        customerId: value.id,
        tokenHash: createHash('sha256').update('stale-active-customer').digest('hex'),
        issuedAt: new Date('2026-09-15T14:02:00.000Z'),
        expiresAt: new Date('2026-09-15T14:03:00.000Z'),
      }),
    ).rejects.toMatchObject({ code: 'QR_STATE_INVALID' });
  });

  it('serializes 12 erasures into one stable identity and two append-only journal events', async () => {
    const value = await customer('erasure-race');
    const at = new Date('2026-09-15T15:00:00.000Z');
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) => erase(value.id, new Date(at.getTime() + index))),
    );
    expect(new Set(results.map(({ erased }) => erased.subject))).toEqual(
      new Set([`erased:${value.id}`]),
    );
    const rows = await owner.query<{ count: string }>(
      'SELECT count(*) FROM customer_erasure_journal WHERE customer_id = $1',
      [value.id],
    );
    expect(rows.rows[0]?.count).toBe('2');
    expect(JSON.stringify(results)).not.toContain(value.email);
    expect(JSON.stringify(results)).not.toContain(value.subject);
  });

  it('closes safely at REQUESTED before provider work while retaining PII for retry', async () => {
    const value = await customer('pending-provider');
    const issued = await grant(value.id, new Date('2026-09-15T15:30:00.000Z'));
    await qr.issueForCustomer({
      id: randomUUID(),
      customerId: value.id,
      tokenHash: createHash('sha256').update('pending-provider-token').digest('hex'),
      issuedAt: new Date('2026-09-15T15:30:00.000Z'),
      expiresAt: new Date('2026-09-15T15:40:00.000Z'),
    });
    await rights.requestErasure({
      id: randomUUID(),
      customerId: value.id,
      requestedAt: new Date('2026-09-15T15:31:00.000Z'),
    });
    const state = await owner.query<{
      status: string;
      subject: string;
      verified_email: string;
      journal_events: string;
      qr_revoked: boolean;
      grant_revoked: boolean;
    }>(
      `SELECT customer.status, customer.subject, customer.verified_email,
         (SELECT count(*) FROM customer_erasure_journal WHERE customer_id = $1)::text
           AS journal_events,
         (SELECT revoked_at IS NOT NULL FROM customer_qr_token WHERE customer_id = $1)
           AS qr_revoked,
         (SELECT revoked_at IS NOT NULL FROM customer_export_grant WHERE id = $2)
           AS grant_revoked
       FROM customer WHERE id = $1`,
      [value.id, issued.id],
    );
    expect(state.rows[0]).toEqual({
      status: 'CLOSED',
      subject: value.subject,
      verified_email: value.email,
      journal_events: '1',
      qr_revoked: true,
      grant_revoked: true,
    });
    await expect(
      rights.createExportGrant({
        id: randomUUID(),
        customerId: value.id,
        issuedAt: new Date('2026-09-15T15:32:00.000Z'),
        expiresAt: new Date('2026-09-15T15:42:00.000Z'),
      }),
    ).resolves.toBeNull();
    await rights.applyErasure({ id: randomUUID(), customerId: value.id });
  });

  it('makes concurrent closure plus erasure and export plus erasure converge to erased CLOSED', async () => {
    const value = await customer('mixed-race');
    const exportGrant = await grant(value.id, new Date('2026-09-15T16:00:00.000Z'));
    const requestedAt = new Date('2026-09-15T16:00:01.000Z');
    const erasure = async () => erase(value.id, requestedAt);
    await Promise.all([
      rights.closeCustomer(value.id, requestedAt),
      erasure(),
      rights.downloadExport({
        customerId: value.id,
        exportId: exportGrant.id,
        now: new Date(requestedAt.getTime() - 1),
      }),
    ]);
    const row = await owner.query<CustomerRow>(
      'SELECT provider, subject, verified_email, status FROM customer WHERE id = $1',
      [value.id],
    );
    expect(row.rows[0]).toMatchObject({
      provider: 'erased',
      subject: `erased:${value.id}`,
      verified_email: `erased+${value.id}@example.invalid`,
      status: 'CLOSED',
    });
    await expect(
      rights.downloadExport({ customerId: value.id, exportId: exportGrant.id, now: requestedAt }),
    ).resolves.toBeNull();
  });

  it('reapplies an externally retained tombstone after simulated old-backup restore, twice', async () => {
    const value = await customer('restore');
    const membershipId = await membership(tenantA, value.id, 'restore');
    const consentId = await consent(tenantA, membershipId, 'restore-policy');
    const { tombstone } = await erase(value.id, new Date('2026-09-15T17:00:00.000Z'));
    const external = (await journal.listAppliedErasures()).find(
      (entry) => entry.customerId === value.id,
    );
    expect(external).toEqual(tombstone);

    await owner.query('DELETE FROM customer_erasure_journal WHERE customer_id = $1', [value.id]);
    await owner.query(
      `UPDATE customer
       SET provider = 'workos', subject = $2, verified_email = $3,
           email_verified_at = $4, status = 'ACTIVE', updated_at = $4, closed_at = NULL
       WHERE id = $1`,
      [value.id, value.subject, value.email, origin],
    );

    await expect(
      journal.replayErasure(external!, { requested: randomUUID(), applied: randomUUID() }),
    ).resolves.toEqual({ customerId: value.id, kind: 'APPLIED' });
    await expect(
      journal.replayErasure(external!, { requested: randomUUID(), applied: randomUUID() }),
    ).resolves.toEqual({ customerId: value.id, kind: 'APPLIED' });

    const restored = await owner.query<{
      provider: string;
      subject: string;
      verified_email: string;
      memberships: string;
      consents: string;
      journal_events: string;
    }>(
      `SELECT customer.provider, customer.subject, customer.verified_email,
         (SELECT count(*) FROM membership WHERE id = $2)::text AS memberships,
         (SELECT count(*) FROM consent_decision WHERE id = $3)::text AS consents,
         (SELECT count(*) FROM customer_erasure_journal WHERE customer_id = $1)::text
           AS journal_events
       FROM customer WHERE customer.id = $1`,
      [value.id, membershipId, consentId],
    );
    expect(restored.rows[0]).toEqual({
      provider: 'erased',
      subject: `erased:${value.id}`,
      verified_email: `erased+${value.id}@example.invalid`,
      memberships: '1',
      consents: '1',
      journal_events: '2',
    });
    for (const pii of [value.email, value.subject]) {
      const search = await owner.query<{ found: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM customer WHERE row_to_json(customer)::text LIKE '%' || $1 || '%'
           UNION ALL
           SELECT 1 FROM membership WHERE row_to_json(membership)::text LIKE '%' || $1 || '%'
           UNION ALL
           SELECT 1 FROM consent_decision
             WHERE row_to_json(consent_decision)::text LIKE '%' || $1 || '%'
           UNION ALL
           SELECT 1 FROM customer_erasure_journal
             WHERE row_to_json(customer_erasure_journal)::text LIKE '%' || $1 || '%'
         ) AS found`,
        [pii],
      );
      expect(search.rows[0]?.found).toBe(false);
    }
  });

  it('returns no Business email and no marketing authorization for a closed Customer', async () => {
    const value = await customer('downstream');
    const membershipId = await membership(tenantA, value.id, 'downstream');
    await consent(tenantA, membershipId, 'downstream');
    await rights.closeCustomer(value.id, new Date('2026-09-15T18:00:00.000Z'));
    await expect(memberships.findForTenant(tenantA, membershipId)).resolves.toMatchObject({
      verifiedEmail: null,
    });
    await expect(consents.findCurrentForTenant(tenantA, membershipId, 'EMAIL')).resolves.toBeNull();
    await expect(
      consents.recordForCustomer({
        id: randomUUID(),
        customerId: value.id,
        membershipId,
        channel: 'EMAIL',
        decision: 'DENIED',
        policyVersion: 'email-marketing-v1',
        policyText: 'Texte canonique sans PII.',
        source: 'CUSTOMER_APP',
      }),
    ).resolves.toEqual({ kind: 'CUSTOMER_CLOSED' });
    await expect(
      memberships.activateForTenant(tenantA, membershipId, new Date('2026-09-15T18:00:01.000Z')),
    ).resolves.toBeNull();
  });

  it('gives runtime no direct mutation or scan privileges on global data-rights tables', async () => {
    const privileges = await owner.query<{
      grant_select: boolean;
      journal_insert: boolean;
      journal_select: boolean;
      journal_update: boolean;
      journal_delete: boolean;
      journal_truncate: boolean;
      app_superuser: boolean;
      app_bypassrls: boolean;
    }>(`SELECT
      has_table_privilege('fideleo_app', 'customer_export_grant', 'SELECT') AS grant_select,
      has_table_privilege('fideleo_app', 'customer_erasure_journal', 'INSERT') AS journal_insert,
      has_table_privilege('fideleo_app', 'customer_erasure_journal', 'SELECT') AS journal_select,
      has_table_privilege('fideleo_app', 'customer_erasure_journal', 'UPDATE') AS journal_update,
      has_table_privilege('fideleo_app', 'customer_erasure_journal', 'DELETE') AS journal_delete,
      has_table_privilege('fideleo_app', 'customer_erasure_journal', 'TRUNCATE') AS journal_truncate,
      rolsuper AS app_superuser,
      rolbypassrls AS app_bypassrls
      FROM pg_roles WHERE rolname = 'fideleo_app'`);
    expect(privileges.rows[0]).toEqual({
      grant_select: false,
      journal_insert: false,
      journal_select: false,
      journal_update: false,
      journal_delete: false,
      journal_truncate: false,
      app_superuser: false,
      app_bypassrls: false,
    });
  });
});

interface CustomerRow {
  provider: string;
  subject: string;
  verified_email: string;
  status: string;
}
