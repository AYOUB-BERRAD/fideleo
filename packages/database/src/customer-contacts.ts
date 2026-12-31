import type {
  CustomerContactPage,
  CustomerContactPurger,
  CustomerContactRecord,
  CustomerContactRepository,
  CustomerContactStatus,
  ImportCustomerContactsResult,
} from '@fideleo/domain';
import type { Pool } from 'pg';
import { withTenantTransaction } from './tenant-context';

interface ContactRow {
  id: string;
  position: string;
  display_name: string | null;
  phone: string;
  status: CustomerContactStatus;
  imported_at: Date;
  invited_at: Date | null;
  expires_at: Date | null;
}

const columns = `id, position::text AS position, display_name, phone, status,
  imported_at, invited_at, expires_at`;

function toContact(row: ContactRow): CustomerContactRecord {
  return {
    id: row.id,
    name: row.display_name,
    phone: row.phone,
    status: row.status,
    importedAt: row.imported_at,
    invitedAt: row.invited_at,
    expiresAt: row.expires_at,
  };
}

/** Contacts importés à inviter (FID-107, ADR-025), lus et écrits dans le contexte du Tenant. */
export class PostgresCustomerContactRepository implements CustomerContactRepository {
  constructor(private readonly pool: Pool) {}

  list(input: Parameters<CustomerContactRepository['list']>[0]): Promise<CustomerContactPage> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const counts = await client.query<{ status: CustomerContactStatus; total: number }>(
        `SELECT status, count(*)::integer AS total FROM customer_contact
         WHERE tenant_id = $1 AND (expires_at IS NULL OR expires_at > $2)
         GROUP BY status`,
        [input.tenantId, input.now],
      );
      const total = (status: CustomerContactStatus) =>
        counts.rows.find((row) => row.status === status)?.total ?? 0;
      const page = await client.query<ContactRow>(
        `SELECT ${columns} FROM customer_contact
         WHERE tenant_id = $1 AND status = $2 AND (expires_at IS NULL OR expires_at > $3)
           AND ($4::bigint IS NULL OR position > $4::bigint)
         ORDER BY customer_contact.position
         LIMIT $5`,
        [input.tenantId, input.status, input.now, input.cursor, input.limit + 1],
      );
      const items = page.rows.slice(0, input.limit);
      return {
        counts: {
          pending: total('PENDING'),
          invited: total('INVITED'),
          optedOut: total('OPTED_OUT'),
        },
        items: items.map(toContact),
        nextCursor: page.rows.length > input.limit ? items.at(-1)!.position : null,
      };
    });
  }

  import(
    input: Parameters<CustomerContactRepository['import']>[0],
  ): Promise<ImportCustomerContactsResult> {
    // Un même numéro répété dans la demande ne compte qu'une fois ; le premier nom est gardé.
    const unique = new Map<string, string | null>();
    for (const { phone, name } of input.contacts)
      if (!unique.get(phone)) unique.set(phone, unique.get(phone) ?? name);
    const phones = [...unique.keys()];
    const names = [...unique.values()];
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      // Un import à la fois par commerce : le plafond reste exact.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('customer_contact:' || $1::text, 0))",
        [input.tenantId],
      );
      // Un contact expiré que le worker n'a pas encore supprimé peut être importé de nouveau.
      await client.query('DELETE FROM customer_contact WHERE tenant_id = $1 AND expires_at <= $2', [
        input.tenantId,
        input.now,
      ]);
      const known = await client.query<{ stored: number; opted_out: number; matching: number }>(
        `SELECT count(*) FILTER (WHERE status <> 'OPTED_OUT')::integer AS stored,
                count(*) FILTER (WHERE status = 'OPTED_OUT' AND phone = ANY($2))::integer
                  AS opted_out,
                count(*) FILTER (WHERE phone = ANY($2))::integer AS matching
         FROM customer_contact WHERE tenant_id = $1`,
        [input.tenantId, phones],
      );
      const { stored, opted_out: optedOut, matching } = known.rows[0]!;
      const added = phones.length - matching;
      if (stored + added > input.limit) return { status: 'LIMIT_REACHED' };
      await client.query(
        `INSERT INTO customer_contact_import (id, tenant_id, attestation_version, submitted_count,
           added_count, created_by_staff_membership_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          input.id,
          input.tenantId,
          input.attestationVersion,
          input.contacts.length,
          added,
          input.staffMembershipId,
          input.now,
        ],
      );
      await client.query(
        `INSERT INTO customer_contact (tenant_id, phone, display_name, imported_at, expires_at)
         SELECT $1, contact.phone, contact.name, $4, $5
         FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS contact(phone, name, line)
         ORDER BY contact.line
         ON CONFLICT (tenant_id, phone) DO NOTHING`,
        [input.tenantId, phones, names, input.now, input.expiresAt],
      );
      return {
        status: 'IMPORTED',
        added,
        alreadyKnown: input.contacts.length - added - optedOut,
        optedOut,
      };
    });
  }

  setStatus(
    input: Parameters<CustomerContactRepository['setStatus']>[0],
  ): Promise<CustomerContactRecord | null> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const result = await client.query<ContactRow>(
        `UPDATE customer_contact SET
           status = $3,
           display_name = CASE WHEN $3 = 'OPTED_OUT' THEN NULL ELSE display_name END,
           invited_at = CASE $3 WHEN 'PENDING' THEN NULL
                                WHEN 'INVITED' THEN COALESCE(invited_at, $4::timestamptz)
                                ELSE invited_at END,
           expires_at = CASE WHEN $3 = 'OPTED_OUT' THEN NULL ELSE expires_at END
         WHERE tenant_id = $1 AND id = $2 AND status <> 'OPTED_OUT' AND expires_at > $4
         RETURNING ${columns}`,
        [input.tenantId, input.contactId, input.status, input.now],
      );
      return result.rows[0] ? toContact(result.rows[0]) : null;
    });
  }

  remove(input: { tenantId: string; contactId: string }): Promise<boolean> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const result = await client.query(
        `DELETE FROM customer_contact
         WHERE tenant_id = $1 AND id = $2 AND status <> 'OPTED_OUT'`,
        [input.tenantId, input.contactId],
      );
      return result.rowCount === 1;
    });
  }

  async clear(tenantId: string): Promise<void> {
    await withTenantTransaction(this.pool, tenantId, (client) =>
      client.query("DELETE FROM customer_contact WHERE tenant_id = $1 AND status <> 'OPTED_OUT'", [
        tenantId,
      ]),
    );
  }
}

/** Suppression automatique par le worker (fideleo_worker), tous commerces confondus. */
export class PostgresCustomerContactPurger implements CustomerContactPurger {
  constructor(private readonly pool: Pool) {}

  async purgeExpired(input: { now: Date; limit: number }): Promise<number> {
    const result = await this.pool.query<{ purged: number }>(
      'SELECT fideleo_purge_customer_contacts($1, $2) AS purged',
      [input.now, input.limit],
    );
    return result.rows[0]?.purged ?? 0;
  }
}
