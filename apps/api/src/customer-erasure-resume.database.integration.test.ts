import {
  EraseCustomer,
  ExportCustomerErasureJournal,
  ResumePendingCustomerErasures,
} from '@fideleo/application';
import {
  PostgresCustomerDataRightsRepository,
  PostgresCustomerErasureJournalRepository,
  PostgresCustomerErasureRecoveryRepository,
  PostgresCustomerQrRepository,
} from '@fideleo/database';
import type { Customer, CustomerDataRightsRepository } from '@fideleo/domain';
import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WorkOsCustomerIdentityProvider } from './customer-sessions';

const runtimeUrl =
  process.env.DATABASE_URL ?? 'postgresql://fideleo_app:local_dev_only@localhost:5432/fideleo';
const migrationUrl =
  process.env.DATABASE_MIGRATION_URL ??
  'postgresql://fideleo_owner:local_owner_only@localhost:5432/fideleo';
const prefix = `fid27-resume-${randomUUID().slice(0, 8)}`;
const origin = new Date('2026-09-15T08:00:00.000Z');

function provider(deleteUser: (userId: string) => Promise<void>) {
  return new WorkOsCustomerIdentityProvider('client_customer', 'server-key', {
    createClient: () => ({
      authenticateWithCode: vi.fn(),
      authenticateWithRefreshToken: vi.fn(),
      getUser: vi.fn(),
      createPasswordReset: vi.fn(),
      deleteUser,
    }),
  });
}

describe('PostgreSQL pending Customer erasure recovery', () => {
  const runtime = new Pool({ connectionString: runtimeUrl });
  const owner = new Pool({ connectionString: migrationUrl });
  const rights = new PostgresCustomerDataRightsRepository(runtime);
  const recovery = new PostgresCustomerErasureRecoveryRepository(owner);
  const journal = new PostgresCustomerErasureJournalRepository(owner);
  const qr = new PostgresCustomerQrRepository(runtime);
  const tenantId = randomUUID();
  const customerIds = new Set<string>();

  async function createCustomer(suffix: string): Promise<Customer> {
    const customer: Customer = {
      id: randomUUID(),
      provider: 'workos',
      subject: `${prefix}-${suffix}-subject`,
      verifiedEmail: `${prefix}-${suffix}@example.test`,
      emailVerifiedAt: origin,
      status: 'ACTIVE',
      createdAt: origin,
      updatedAt: origin,
      closedAt: null,
    };
    await owner.query(
      `INSERT INTO customer (
         id, provider, subject, verified_email, email_verified_at,
         status, created_at, updated_at, closed_at
       ) VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $5, $5, NULL)`,
      [
        customer.id,
        customer.provider,
        customer.subject,
        customer.verifiedEmail,
        customer.createdAt,
      ],
    );
    customerIds.add(customer.id);
    return customer;
  }

  async function addHistory(
    customerId: string,
  ): Promise<{ membershipId: string; consentId: string }> {
    const membershipId = randomUUID();
    const consentId = randomUUID();
    await owner.query(
      `INSERT INTO membership (
         id, tenant_id, customer_id, status, created_at, updated_at,
         suspended_at, closed_at, reactivated_at
       ) VALUES ($1, $2, $3, 'ACTIVE', $4, $4, NULL, NULL, NULL)`,
      [membershipId, tenantId, customerId, origin],
    );
    await owner.query(
      `INSERT INTO consent_decision (
         id, tenant_id, membership_id, channel, decision, policy_version,
         policy_text, collection_source, decision_sequence, recorded_at
       ) VALUES ($1, $2, $3, 'EMAIL', 'GRANTED', 'email-marketing-v1',
                 'Texte canonique sans PII.', 'CUSTOMER_APP', 1, $4)`,
      [consentId, tenantId, membershipId, origin],
    );
    return { membershipId, consentId };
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
    await owner.query('DELETE FROM tenant WHERE id = $1', [tenantId]);
  }

  beforeAll(async () => {
    await cleanup();
    await owner.query(
      `INSERT INTO tenant (
         id, name, slug, status, locale, brand_config, created_at, updated_at, suspended_at
       ) VALUES ($1, 'FID-27 resume', $2, 'ACTIVE', 'fr-FR', $3, $4, $4, NULL)`,
      [tenantId, prefix, { primaryColor: '#123ABC' }, origin],
    );
  });

  afterAll(async () => {
    await cleanup();
    await Promise.all([runtime.end(), owner.end()]);
  });

  it('resumes WorkOS-success plus DB-failure through ops, accepts WorkOS 404, and stays idempotent', async () => {
    const customer = await createCustomer('db-failure');
    const history = await addHistory(customer.id);
    const issuedAt = new Date('2026-09-15T10:00:00.000Z');
    const grant = {
      id: randomUUID(),
      customerId: customer.id,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 600_000),
    };
    await rights.createExportGrant(grant);
    await qr.issueForCustomer({
      id: randomUUID(),
      customerId: customer.id,
      tokenHash: createHash('sha256').update('resume-after-db-failure').digest('hex'),
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 60_000),
    });

    const failedApply: CustomerDataRightsRepository = {
      createExportGrant: (value) => rights.createExportGrant(value),
      downloadExport: (value) => rights.downloadExport(value),
      closeCustomer: (customerId, now) => rights.closeCustomer(customerId, now),
      requestErasure: (value) => rights.requestErasure(value),
      applyErasure: vi.fn().mockRejectedValue(new Error('simulated database failure')),
    };
    const deleteUser = vi
      .fn<(userId: string) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ statusCode: 404 });
    const workOs = provider(deleteUser);
    await expect(
      new EraseCustomer(
        { repository: failedApply, newId: randomUUID, now: () => new Date('2026-09-15T10:01:00Z') },
        workOs,
      ).execute(customer),
    ).rejects.toThrow('simulated database failure');

    const interrupted = await owner.query<{
      status: string;
      provider: string;
      subject: string;
      verified_email: string;
      requested: string;
      applied: string;
      qr_revoked: boolean;
      grant_revoked: boolean;
    }>(
      `SELECT customer.status, customer.provider, customer.subject, customer.verified_email,
         (SELECT count(*) FROM customer_erasure_journal
          WHERE customer_id = $1 AND event_type = 'REQUESTED')::text AS requested,
         (SELECT count(*) FROM customer_erasure_journal
          WHERE customer_id = $1 AND event_type = 'APPLIED')::text AS applied,
         (SELECT revoked_at IS NOT NULL FROM customer_qr_token WHERE customer_id = $1)
           AS qr_revoked,
         (SELECT revoked_at IS NOT NULL FROM customer_export_grant WHERE id = $2)
           AS grant_revoked
       FROM customer WHERE id = $1`,
      [customer.id, grant.id],
    );
    expect(interrupted.rows[0]).toEqual({
      status: 'CLOSED',
      provider: customer.provider,
      subject: customer.subject,
      verified_email: customer.verifiedEmail,
      requested: '1',
      applied: '0',
      qr_revoked: true,
      grant_revoked: true,
    });

    const resume = new ResumePendingCustomerErasures(recovery, workOs, randomUUID);
    await expect(resume.execute()).resolves.toEqual({ applied: 1, pending: 0, failed: 0 });
    await expect(resume.execute()).resolves.toEqual({ applied: 0, pending: 0, failed: 0 });
    expect(deleteUser).toHaveBeenCalledTimes(2);

    const completed = await owner.query<{
      provider: string;
      subject: string;
      verified_email: string;
      requested: string;
      applied: string;
      memberships: string;
      consents: string;
    }>(
      `SELECT customer.provider, customer.subject, customer.verified_email,
         (SELECT count(*) FROM customer_erasure_journal
          WHERE customer_id = $1 AND event_type = 'REQUESTED')::text AS requested,
         (SELECT count(*) FROM customer_erasure_journal
          WHERE customer_id = $1 AND event_type = 'APPLIED')::text AS applied,
         (SELECT count(*) FROM membership WHERE id = $2)::text AS memberships,
         (SELECT count(*) FROM consent_decision WHERE id = $3)::text AS consents
       FROM customer WHERE id = $1`,
      [customer.id, history.membershipId, history.consentId],
    );
    expect(completed.rows[0]).toEqual({
      provider: 'erased',
      subject: `erased:${customer.id}`,
      verified_email: `erased+${customer.id}@example.invalid`,
      requested: '1',
      applied: '1',
      memberships: '1',
      consents: '1',
    });
    const exportedJournal = await new ExportCustomerErasureJournal(journal).execute();
    expect(exportedJournal).toContain(`"customerId":"${customer.id}"`);
    for (const pii of [customer.subject, customer.verifiedEmail]) {
      const result = await owner.query<{ found: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM customer WHERE row_to_json(customer)::text LIKE '%' || $1 || '%'
           UNION ALL SELECT 1 FROM membership
             WHERE row_to_json(membership)::text LIKE '%' || $1 || '%'
           UNION ALL SELECT 1 FROM consent_decision
             WHERE row_to_json(consent_decision)::text LIKE '%' || $1 || '%'
           UNION ALL SELECT 1 FROM customer_erasure_journal
             WHERE row_to_json(customer_erasure_journal)::text LIKE '%' || $1 || '%'
           UNION ALL SELECT 1 FROM customer_export_grant
             WHERE row_to_json(customer_export_grant)::text LIKE '%' || $1 || '%'
           UNION ALL SELECT 1 FROM customer_qr_token
             WHERE row_to_json(customer_qr_token)::text LIKE '%' || $1 || '%'
           UNION ALL SELECT 1 FROM qr_operation_context
             WHERE row_to_json(qr_operation_context)::text LIKE '%' || $1 || '%'
         ) AS found`,
        [pii],
      );
      expect(result.rows[0]?.found).toBe(false);
    }
  });

  it('keeps REQUESTED pending on provider failure and completes on the next ops run', async () => {
    const customer = await createCustomer('provider-failure');
    await rights.requestErasure({
      id: randomUUID(),
      customerId: customer.id,
      requestedAt: new Date('2026-09-15T11:00:00Z'),
    });
    const deleteUser = vi
      .fn<(userId: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce(undefined);
    const resume = new ResumePendingCustomerErasures(recovery, provider(deleteUser), randomUUID);

    await expect(resume.execute()).resolves.toEqual({ applied: 0, pending: 1, failed: 1 });
    const pending = await owner.query<{
      provider: string;
      subject: string;
      verified_email: string;
      applied: string;
    }>(
      `SELECT provider, subject, verified_email,
         (SELECT count(*) FROM customer_erasure_journal
          WHERE customer_id = $1 AND event_type = 'APPLIED')::text AS applied
       FROM customer WHERE id = $1`,
      [customer.id],
    );
    expect(pending.rows[0]).toEqual({
      provider: customer.provider,
      subject: customer.subject,
      verified_email: customer.verifiedEmail,
      applied: '0',
    });

    await expect(resume.execute()).resolves.toEqual({ applied: 1, pending: 0, failed: 0 });
    expect(deleteUser).toHaveBeenCalledTimes(2);
    await expect(journal.listAppliedErasures()).resolves.toContainEqual(
      expect.objectContaining({ customerId: customer.id }),
    );
  });

  it('finalizes an already canonical database state without calling WorkOS again', async () => {
    const customer = await createCustomer('canonical-pending');
    await rights.requestErasure({
      id: randomUUID(),
      customerId: customer.id,
      requestedAt: new Date('2026-09-15T12:00:00Z'),
    });
    await owner.query(
      `UPDATE customer
       SET provider = 'erased', subject = 'erased:' || id::text,
           verified_email = 'erased+' || id::text || '@example.invalid'
       WHERE id = $1`,
      [customer.id],
    );
    const deleteUser = vi.fn<(userId: string) => Promise<void>>();
    const resume = new ResumePendingCustomerErasures(recovery, provider(deleteUser), randomUUID);

    await expect(resume.execute()).resolves.toEqual({ applied: 1, pending: 0, failed: 0 });
    expect(deleteUser).not.toHaveBeenCalled();
    await expect(journal.listAppliedErasures()).resolves.toContainEqual(
      expect.objectContaining({ customerId: customer.id }),
    );
  });
});
