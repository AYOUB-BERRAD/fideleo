import {
  reconstituteConsentDecision,
  type ConsentChannel,
  type ConsentDecision,
  type ConsentDecisionValue,
  type ConsentRepository,
  type ConsentSource,
  type CurrentConsent,
  type RecordConsentResult,
} from '@fideleo/domain';
import type { Pool } from 'pg';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';

interface ConsentDecisionRow {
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

const columns = `
  id, tenant_id, membership_id, channel, decision, policy_version,
  policy_text, collection_source, decision_sequence, recorded_at`;
const qualifiedColumns = `
  consent_decision.id, consent_decision.tenant_id, consent_decision.membership_id,
  consent_decision.channel, consent_decision.decision, consent_decision.policy_version,
  consent_decision.policy_text, consent_decision.collection_source,
  consent_decision.decision_sequence, consent_decision.recorded_at`;

function toDecision(row: ConsentDecisionRow): ConsentDecision {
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

export class PostgresConsentRepository implements ConsentRepository {
  constructor(private readonly pool: Pool) {}

  recordForCustomer(input: {
    id: string;
    customerId: string;
    membershipId: string;
    channel: ConsentChannel;
    decision: ConsentDecisionValue;
    policyVersion: string;
    policyText: string;
    source: ConsentSource;
  }): Promise<RecordConsentResult> {
    return withCustomerTransaction(this.pool, input.customerId, async (client) => {
      const customer = await client.query<{ status: string }>(
        'SELECT status FROM customer WHERE id = $1 FOR SHARE',
        [input.customerId],
      );
      if (customer.rows[0]?.status !== 'ACTIVE') return { kind: 'CUSTOMER_CLOSED' };
      const membership = await client.query<{ tenant_id: string; status: string }>(
        `SELECT tenant_id, status
         FROM membership
         WHERE id = $1 AND customer_id = $2
         FOR UPDATE`,
        [input.membershipId, input.customerId],
      );
      const row = membership.rows[0];
      if (!row) return { kind: 'MEMBERSHIP_NOT_FOUND' };
      if (row.status === 'CLOSED') return { kind: 'MEMBERSHIP_CLOSED' };

      const inserted = await client.query<ConsentDecisionRow>(
        `INSERT INTO consent_decision (
           id, tenant_id, membership_id, channel, decision, policy_version,
           policy_text, collection_source, decision_sequence
         )
         SELECT $1, $2, $3, $4, $5, $6, $7, $8,
                COALESCE(MAX(decision_sequence), 0) + 1
         FROM consent_decision
         WHERE tenant_id = $2 AND membership_id = $3 AND channel = $4
         RETURNING ${columns}`,
        [
          input.id,
          row.tenant_id,
          input.membershipId,
          input.channel,
          input.decision,
          input.policyVersion,
          input.policyText,
          input.source,
        ],
      );
      return { kind: 'RECORDED', decision: toDecision(inserted.rows[0]!) };
    });
  }

  listCurrentForCustomer(
    customerId: string,
    membershipId: string,
  ): Promise<CurrentConsent[] | null> {
    return withCustomerTransaction(this.pool, customerId, async (client) => {
      const membership = await client.query(
        'SELECT id FROM membership WHERE id = $1 AND customer_id = $2',
        [membershipId, customerId],
      );
      if (membership.rowCount === 0) return null;
      const current = await client.query<ConsentDecisionRow>(
        `SELECT DISTINCT ON (channel) ${columns}
         FROM consent_decision
         WHERE membership_id = $1
         ORDER BY channel, decision_sequence DESC`,
        [membershipId],
      );
      return current.rows.map(toDecision);
    });
  }

  findCurrentForTenant(
    tenantId: string,
    membershipId: string,
    channel: ConsentChannel,
  ): Promise<CurrentConsent | null> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const current = await client.query<ConsentDecisionRow>(
        `SELECT ${qualifiedColumns}
         FROM consent_decision
         JOIN membership
           ON membership.tenant_id = consent_decision.tenant_id
          AND membership.id = consent_decision.membership_id
         JOIN customer ON customer.id = membership.customer_id
         WHERE consent_decision.tenant_id = $1
           AND consent_decision.membership_id = $2
           AND consent_decision.channel = $3
           AND membership.status = 'ACTIVE'
           AND customer.status = 'ACTIVE'
         ORDER BY consent_decision.decision_sequence DESC
         LIMIT 1`,
        [tenantId, membershipId, channel],
      );
      return current.rows[0] ? toDecision(current.rows[0]) : null;
    });
  }
}
