import {
  reconstituteConsentDecision,
  reconstituteCustomer,
  reconstituteCustomerErasureTombstone,
  reconstituteMembership,
  type ConsentChannel,
  type ConsentDecision,
  type ConsentDecisionValue,
  type ConsentSource,
  type Customer,
  type CustomerDataExport,
  type CustomerDataRightsRepository,
  type CustomerErasureJournalRepository,
  type CustomerErasureRecoveryRepository,
  type CustomerErasureReplayResult,
  type CustomerErasureTombstone,
  type CustomerExportGrant,
  type CustomerStatus,
  type Membership,
  type MembershipStatus,
} from '@fideleo/domain';
import type { Pool, PoolClient } from 'pg';
import { rollback, withCustomerTransaction } from './tenant-context';

interface CustomerRow {
  id: string;
  provider: string;
  subject: string;
  verified_email: string;
  email_verified_at: Date;
  status: CustomerStatus;
  created_at: Date;
  updated_at: Date;
  closed_at: Date | null;
}

interface MembershipRow {
  id: string;
  tenant_id: string;
  customer_id: string;
  status: MembershipStatus;
  created_at: Date;
  updated_at: Date;
  suspended_at: Date | null;
  closed_at: Date | null;
  reactivated_at: Date | null;
}

interface ConsentRow {
  id: string;
  tenant_id: string;
  membership_id: string;
  channel: ConsentChannel;
  decision: ConsentDecisionValue;
  policy_version: string;
  policy_text: string;
  collection_source: ConsentSource;
  decision_sequence: string;
  recorded_at: Date;
}

const customerColumns = `
  id, provider, subject, verified_email, email_verified_at,
  status, created_at, updated_at, closed_at`;
const membershipColumns = `
  id, tenant_id, customer_id, status, created_at, updated_at,
  suspended_at, closed_at, reactivated_at`;

function toCustomer(row: CustomerRow): Customer {
  return reconstituteCustomer({
    id: row.id,
    provider: row.provider,
    subject: row.subject,
    verifiedEmail: row.verified_email,
    emailVerifiedAt: row.email_verified_at,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
  });
}

function toMembership(row: MembershipRow): Membership {
  return reconstituteMembership({
    id: row.id,
    tenantId: row.tenant_id,
    customerId: row.customer_id,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    suspendedAt: row.suspended_at,
    closedAt: row.closed_at,
    reactivatedAt: row.reactivated_at,
  });
}

function toConsent(row: ConsentRow): ConsentDecision {
  return reconstituteConsentDecision({
    id: row.id,
    tenantId: row.tenant_id,
    membershipId: row.membership_id,
    channel: row.channel,
    decision: row.decision,
    policyVersion: row.policy_version,
    policyText: row.policy_text,
    source: row.collection_source,
    decisionSequence: row.decision_sequence,
    recordedAt: row.recorded_at,
  });
}

async function findCustomer(client: PoolClient, customerId: string): Promise<Customer | null> {
  const result = await client.query<CustomerRow>(
    `SELECT ${customerColumns} FROM customer WHERE id = $1`,
    [customerId],
  );
  return result.rows[0] ? toCustomer(result.rows[0]) : null;
}

export class PostgresCustomerDataRightsRepository implements CustomerDataRightsRepository {
  constructor(private readonly pool: Pool) {}

  createExportGrant(grant: CustomerExportGrant): Promise<CustomerExportGrant | null> {
    return withCustomerTransaction(this.pool, grant.customerId, async (client) => {
      const created = await client.query<{ created: boolean }>(
        `SELECT fideleo_create_customer_export_grant($1, $2, $3, $4) AS created`,
        [grant.id, grant.customerId, grant.issuedAt, grant.expiresAt],
      );
      return created.rows[0]?.created ? grant : null;
    });
  }

  downloadExport(input: {
    customerId: string;
    exportId: string;
    now: Date;
  }): Promise<CustomerDataExport | null> {
    return withCustomerTransaction(this.pool, input.customerId, async (client) => {
      const allowed = await client.query<{ allowed: boolean }>(
        `SELECT fideleo_lock_customer_export_download($1, $2, $3) AS allowed`,
        [input.customerId, input.exportId, input.now],
      );
      if (!allowed.rows[0]?.allowed) return null;

      const customer = await findCustomer(client, input.customerId);
      if (!customer || customer.status !== 'ACTIVE') return null;
      const membershipRows = await client.query<MembershipRow>(
        `SELECT ${membershipColumns}
         FROM membership
         WHERE customer_id = $1
         ORDER BY created_at, id`,
        [input.customerId],
      );
      const consentRows = await client.query<ConsentRow>(
        `SELECT consent_decision.id, consent_decision.tenant_id,
                consent_decision.membership_id, consent_decision.channel,
                consent_decision.decision, consent_decision.policy_version,
                consent_decision.policy_text, consent_decision.collection_source,
                consent_decision.decision_sequence, consent_decision.recorded_at
         FROM consent_decision
         JOIN membership
           ON membership.tenant_id = consent_decision.tenant_id
          AND membership.id = consent_decision.membership_id
         WHERE membership.customer_id = $1
         ORDER BY consent_decision.membership_id, consent_decision.channel,
                  consent_decision.decision_sequence`,
        [input.customerId],
      );
      const history = new Map<string, ConsentDecision[]>();
      for (const row of consentRows.rows) {
        const decisions = history.get(row.membership_id) ?? [];
        decisions.push(toConsent(row));
        history.set(row.membership_id, decisions);
      }
      return {
        schemaVersion: 1,
        exportedAt: new Date(input.now),
        customer: {
          id: customer.id,
          verifiedEmail: customer.verifiedEmail,
          emailVerifiedAt: customer.emailVerifiedAt,
          status: customer.status,
          createdAt: customer.createdAt,
          updatedAt: customer.updatedAt,
          closedAt: customer.closedAt,
        },
        memberships: membershipRows.rows.map((row) => ({
          membership: toMembership(row),
          consentHistory: history.get(row.id) ?? [],
        })),
      };
    });
  }

  closeCustomer(customerId: string, now: Date): Promise<Customer | null> {
    return withCustomerTransaction(this.pool, customerId, async (client) => {
      const closed = await client.query<{ closed: boolean }>(
        'SELECT fideleo_close_customer($1, $2) AS closed',
        [customerId, now],
      );
      return closed.rows[0]?.closed ? findCustomer(client, customerId) : null;
    });
  }

  requestErasure(input: {
    id: string;
    customerId: string;
    requestedAt: Date;
  }): Promise<CustomerErasureTombstone | null> {
    return withCustomerTransaction(this.pool, input.customerId, async (client) => {
      const result = await client.query<{ erased_at: Date }>(
        'SELECT erased_at FROM fideleo_request_customer_erasure($1, $2, $3)',
        [input.id, input.customerId, input.requestedAt],
      );
      const row = result.rows[0];
      return row
        ? reconstituteCustomerErasureTombstone({
            schemaVersion: 1,
            customerId: input.customerId,
            erasedAt: row.erased_at,
          })
        : null;
    });
  }

  applyErasure(input: { id: string; customerId: string }): Promise<Customer | null> {
    return withCustomerTransaction(this.pool, input.customerId, async (client) => {
      const applied = await client.query<{ applied: boolean }>(
        'SELECT fideleo_apply_customer_erasure($1, $2) AS applied',
        [input.id, input.customerId],
      );
      return applied.rows[0]?.applied ? findCustomer(client, input.customerId) : null;
    });
  }
}

export class PostgresCustomerErasureJournalRepository implements CustomerErasureJournalRepository {
  constructor(private readonly pool: Pool) {}

  async listAppliedErasures(): Promise<CustomerErasureTombstone[]> {
    const result = await this.pool.query<{ customer_id: string; occurred_at: Date }>(
      `SELECT customer_id, occurred_at
       FROM customer_erasure_journal
       WHERE erasure_version = 1 AND event_type = 'APPLIED'
       ORDER BY occurred_at, customer_id`,
    );
    return result.rows.map((row) =>
      reconstituteCustomerErasureTombstone({
        schemaVersion: 1,
        customerId: row.customer_id,
        erasedAt: row.occurred_at,
      }),
    );
  }

  async replayErasure(
    tombstone: CustomerErasureTombstone,
    ids: { requested: string; applied: string },
  ): Promise<CustomerErasureReplayResult> {
    const value = reconstituteCustomerErasureTombstone(tombstone);
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      const customer = await client.query('SELECT id FROM customer WHERE id = $1 FOR UPDATE', [
        value.customerId,
      ]);
      if (customer.rowCount === 0) {
        await client.query('COMMIT');
        return { customerId: value.customerId, kind: 'MISSING' };
      }

      await client.query(
        `INSERT INTO customer_erasure_journal (
           id, customer_id, erasure_version, event_type, occurred_at
         ) VALUES ($1, $2, 1, 'REQUESTED', $3)
         ON CONFLICT (customer_id, erasure_version, event_type) DO NOTHING`,
        [ids.requested, value.customerId, value.erasedAt],
      );
      await client.query(
        `UPDATE customer
         SET provider = 'erased',
             subject = 'erased:' || id::text,
             verified_email = 'erased+' || id::text || '@example.invalid',
             email_verified_at = $2,
             status = 'CLOSED',
             updated_at = GREATEST(updated_at, $2),
             closed_at = COALESCE(closed_at, GREATEST($2, created_at))
         WHERE id = $1`,
        [value.customerId, value.erasedAt],
      );
      await client.query(
        `UPDATE customer_qr_token
         SET revoked_at = GREATEST($2, issued_at)
         WHERE customer_id = $1 AND revoked_at IS NULL AND consumed_at IS NULL`,
        [value.customerId, value.erasedAt],
      );
      await client.query(
        `UPDATE customer_export_grant
         SET revoked_at = GREATEST($2, issued_at)
         WHERE customer_id = $1 AND revoked_at IS NULL`,
        [value.customerId, value.erasedAt],
      );
      await client.query(
        `INSERT INTO customer_erasure_journal (
           id, customer_id, erasure_version, event_type, occurred_at
         ) VALUES ($1, $2, 1, 'APPLIED', $3)
         ON CONFLICT (customer_id, erasure_version, event_type) DO NOTHING`,
        [ids.applied, value.customerId, value.erasedAt],
      );
      await client.query('COMMIT');
      return { customerId: value.customerId, kind: 'APPLIED' };
    } catch (error) {
      broken = await rollback(client);
      throw error;
    } finally {
      client.release(broken);
    }
  }
}

interface PendingErasureIdentityRow {
  customer_id: string;
  provider: string;
  subject: string;
  verified_email: string;
  status: CustomerStatus;
}

export class PostgresCustomerErasureRecoveryRepository implements CustomerErasureRecoveryRepository {
  constructor(private readonly pool: Pool) {}

  async listPendingCustomerErasureIds(): Promise<string[]> {
    const result = await this.pool.query<{ customer_id: string }>(
      `SELECT requested.customer_id
       FROM customer_erasure_journal AS requested
       WHERE requested.erasure_version = 1
         AND requested.event_type = 'REQUESTED'
         AND NOT EXISTS (
           SELECT 1
           FROM customer_erasure_journal AS applied
           WHERE applied.customer_id = requested.customer_id
             AND applied.erasure_version = requested.erasure_version
             AND applied.event_type = 'APPLIED'
         )
       ORDER BY requested.occurred_at, requested.customer_id`,
    );
    return result.rows.map(({ customer_id }) => customer_id);
  }

  async resumePendingCustomerErasure(
    input: { customerId: string; appliedEventId: string },
    eraseProviderIdentity: (identity: {
      customerId: string;
      provider: string;
      subject: string;
    }) => Promise<void>,
  ): Promise<'APPLIED' | 'NOT_PENDING'> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.customer_id', $1, true)`, [input.customerId]);
      const pending = await client.query<PendingErasureIdentityRow>(
        `SELECT customer.id AS customer_id, customer.provider, customer.subject,
                customer.verified_email, customer.status
         FROM customer
         WHERE customer.id = $1
           AND EXISTS (
             SELECT 1 FROM customer_erasure_journal AS requested
             WHERE requested.customer_id = customer.id
               AND requested.erasure_version = 1
               AND requested.event_type = 'REQUESTED'
           )
           AND NOT EXISTS (
             SELECT 1 FROM customer_erasure_journal AS applied
             WHERE applied.customer_id = customer.id
               AND applied.erasure_version = 1
               AND applied.event_type = 'APPLIED'
           )
         FOR UPDATE OF customer`,
        [input.customerId],
      );
      const row = pending.rows[0];
      if (!row) {
        await client.query('COMMIT');
        return 'NOT_PENDING';
      }

      const canonical =
        row.provider === 'erased' &&
        row.subject === `erased:${row.customer_id}` &&
        row.verified_email === `erased+${row.customer_id}@example.invalid` &&
        row.status === 'CLOSED';
      if (!canonical) {
        await eraseProviderIdentity({
          customerId: row.customer_id,
          provider: row.provider,
          subject: row.subject,
        });
      }

      const applied = await client.query<{ applied: boolean }>(
        'SELECT fideleo_apply_customer_erasure($1, $2) AS applied',
        [input.appliedEventId, input.customerId],
      );
      if (!applied.rows[0]?.applied) {
        throw new Error('Pending Customer erasure could not be applied.');
      }
      await client.query('COMMIT');
      return 'APPLIED';
    } catch (error) {
      broken = await rollback(client);
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async countPendingCustomerErasures(): Promise<number> {
    const result = await this.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count
       FROM customer_erasure_journal AS requested
       WHERE requested.erasure_version = 1
         AND requested.event_type = 'REQUESTED'
         AND NOT EXISTS (
           SELECT 1
           FROM customer_erasure_journal AS applied
           WHERE applied.customer_id = requested.customer_id
             AND applied.erasure_version = requested.erasure_version
             AND applied.event_type = 'APPLIED'
         )`,
    );
    return Number(result.rows[0]?.count ?? 0);
  }
}
