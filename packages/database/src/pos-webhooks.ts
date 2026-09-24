import type { PosEventV1 } from '@fideleo/domain';
import type { Pool } from 'pg';
import { withTenantTransaction } from './tenant-context';

interface ActiveConnectionRow {
  connection_id: string;
  tenant_id: string;
  primary_secret_ref: string;
  secondary_secret_ref: string | null;
  secondary_secret_valid_until: Date | null;
}

interface QuotaRow {
  outcome: 'ALLOWED' | 'RATE_LIMITED' | 'UNAUTHORIZED';
  retry_after_seconds: number;
}

interface InboxRow {
  inbox_id: string | null;
  outcome: 'RECEIVED' | 'DUPLICATE' | 'QUARANTINED' | 'UNAUTHORIZED';
}

export class PostgresPosWebhookRepository {
  constructor(private readonly pool: Pool) {}

  async resolveActive(connectionId: string): Promise<{
    connectionId: string;
    tenantId: string;
    primarySecretRef: string;
    secondarySecretRef: string | null;
    secondarySecretValidUntil: Date | null;
  } | null> {
    const result = await this.pool.query<ActiveConnectionRow>(
      `SELECT connection_id, tenant_id, primary_secret_ref,
              secondary_secret_ref, secondary_secret_valid_until
       FROM fideleo_resolve_active_pos_connection($1)`,
      [connectionId],
    );
    const row = result.rows[0];
    return row
      ? {
          connectionId: row.connection_id,
          tenantId: row.tenant_id,
          primarySecretRef: row.primary_secret_ref,
          secondarySecretRef: row.secondary_secret_ref,
          secondarySecretValidUntil: row.secondary_secret_valid_until,
        }
      : null;
  }

  consume(input: {
    tenantId: string;
    connectionId: string;
    receivedAt: Date;
    windowSeconds: number;
    requestLimit: number;
  }): Promise<
    | { outcome: 'ALLOWED' }
    | { outcome: 'RATE_LIMITED'; retryAfterSeconds: number }
    | { outcome: 'UNAUTHORIZED' }
  > {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const result = await client.query<QuotaRow>(
        `SELECT outcome, retry_after_seconds
         FROM fideleo_consume_pos_ingress_quota($1, $2, $3, $4, $5)`,
        [
          input.tenantId,
          input.connectionId,
          input.receivedAt,
          input.windowSeconds,
          input.requestLimit,
        ],
      );
      const row = result.rows[0];
      if (!row || row.outcome === 'UNAUTHORIZED') return { outcome: 'UNAUTHORIZED' };
      if (row.outcome === 'RATE_LIMITED') {
        return { outcome: 'RATE_LIMITED', retryAfterSeconds: row.retry_after_seconds };
      }
      return { outcome: 'ALLOWED' };
    });
  }

  receive(input: {
    tenantId: string;
    connectionId: string;
    inboxId: string;
    conflictId: string;
    event: PosEventV1;
    payloadHash: string;
    receivedAt: Date;
  }): Promise<{
    inboxId: string;
    outcome: 'RECEIVED' | 'DUPLICATE' | 'QUARANTINED' | 'UNAUTHORIZED';
  }> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const result = await client.query<InboxRow>(
        `SELECT inbox_id, outcome
         FROM fideleo_receive_pos_event($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          input.tenantId,
          input.connectionId,
          input.inboxId,
          input.conflictId,
          input.event.eventId,
          input.event.type,
          input.payloadHash,
          input.event,
          input.receivedAt,
        ],
      );
      const row = result.rows[0];
      if (!row || row.outcome === 'UNAUTHORIZED' || !row.inbox_id) {
        return { inboxId: input.inboxId, outcome: 'UNAUTHORIZED' };
      }
      return { inboxId: row.inbox_id, outcome: row.outcome };
    });
  }
}
