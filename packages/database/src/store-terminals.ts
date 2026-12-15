import {
  StoreTerminalError,
  type ActivatedStoreTerminal,
  type AuthenticatedStoreTerminal,
  type StoreTerminal,
  type StoreTerminalRepository,
  type StoreTerminalStatus,
} from '@fideleo/domain';
import type { Pool } from 'pg';
import { withTenantTransaction } from './tenant-context';

/** FID-80 (ADR-015, proposé) : caisses activées par lien ou code. */

function hashBytes(hash: string): Buffer {
  if (!/^[0-9a-f]{64}$/u.test(hash))
    throw new StoreTerminalError('STORE_TERMINAL_INVALID', 'A terminal secret hash is invalid.');
  return Buffer.from(hash, 'hex');
}

interface StoreTerminalRow {
  id: string;
  tenant_id: string;
  store_id: string;
  staff_membership_id: string;
  label: string;
  status: StoreTerminalStatus;
  activation_expires_at: Date | null;
  created_at: Date;
  activated_at: Date | null;
  last_seen_at: Date | null;
  revoked_at: Date | null;
}

const terminalColumns = `id, tenant_id, store_id, staff_membership_id, label, status,
  activation_expires_at, created_at, activated_at, last_seen_at, revoked_at`;

function toStoreTerminal(row: StoreTerminalRow): StoreTerminal {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    storeId: row.store_id,
    staffMembershipId: row.staff_membership_id,
    label: row.label,
    status: row.status,
    activationExpiresAt: row.activation_expires_at,
    createdAt: row.created_at,
    activatedAt: row.activated_at,
    lastSeenAt: row.last_seen_at,
    revokedAt: row.revoked_at,
  };
}

function mapTerminalError(error: unknown): never {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    if (error.code === '42501')
      throw new StoreTerminalError(
        'STORE_TERMINAL_SCOPE_INVALID',
        'The staff identity cannot manage terminals in this tenant.',
      );
    if (error.code === 'P4801')
      throw new StoreTerminalError(
        'STORE_TERMINAL_STORE_INACTIVE',
        'A terminal requires an active store of this tenant.',
      );
    if (error.code === 'P4802')
      throw new StoreTerminalError('STORE_TERMINAL_NOT_FOUND', 'The terminal does not exist.');
  }
  throw error;
}

export class PostgresStoreTerminalRepository implements StoreTerminalRepository {
  constructor(private readonly pool: Pool) {}

  create(input: Parameters<StoreTerminalRepository['create']>[0]): Promise<StoreTerminal> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      try {
        await client.query(
          `SELECT fideleo_create_store_terminal(
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
           )`,
          [
            input.terminalId,
            input.staffUserId,
            input.staffMembershipId,
            input.storeScopeId,
            input.storeId,
            input.label,
            input.creatorMembershipId,
            hashBytes(input.activationTokenHash),
            hashBytes(input.activationCodeHash),
            input.activationExpiresAt,
            input.auditId,
            input.requestId,
            input.now,
          ],
        );
      } catch (error) {
        return mapTerminalError(error);
      }
      const result = await client.query<StoreTerminalRow>(
        `SELECT ${terminalColumns} FROM store_terminal WHERE id = $1`,
        [input.terminalId],
      );
      return toStoreTerminal(result.rows[0]!);
    });
  }

  list(input: { tenantId: string; storeId?: string }): Promise<readonly StoreTerminal[]> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      const result = await client.query<StoreTerminalRow>(
        `SELECT ${terminalColumns}
         FROM store_terminal
         WHERE ($1::uuid IS NULL OR store_id = $1::uuid)
         ORDER BY created_at DESC, id
         LIMIT 200`,
        [input.storeId ?? null],
      );
      return result.rows.map(toStoreTerminal);
    });
  }

  revoke(input: Parameters<StoreTerminalRepository['revoke']>[0]): Promise<boolean> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      try {
        const result = await client.query<{ changed: boolean }>(
          'SELECT fideleo_revoke_store_terminal($1, $2, $3, $4, $5) AS changed',
          [input.terminalId, input.actorMembershipId, input.auditId, input.requestId, input.now],
        );
        return result.rows[0]?.changed === true;
      } catch (error) {
        return mapTerminalError(error);
      }
    });
  }

  async activate(
    input: Parameters<StoreTerminalRepository['activate']>[0],
  ): Promise<ActivatedStoreTerminal | null> {
    const result = await this.pool.query<{
      terminal_id: string;
      terminal_tenant_id: string;
      terminal_store_id: string;
      terminal_label: string;
      tenant_name: string;
      store_name: string;
      terminal_activated_at: Date;
    }>(
      `SELECT terminal_id, terminal_tenant_id, terminal_store_id, terminal_label, tenant_name,
              store_name, terminal_activated_at
       FROM fideleo_activate_store_terminal($1, $2, $3, $4, $5)`,
      [
        input.activationTokenHash === null ? null : hashBytes(input.activationTokenHash),
        input.activationCodeHash === null ? null : hashBytes(input.activationCodeHash),
        hashBytes(input.credentialHash),
        input.auditId,
        input.now,
      ],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      terminalId: row.terminal_id,
      tenantId: row.terminal_tenant_id,
      storeId: row.terminal_store_id,
      label: row.terminal_label,
      tenantName: row.tenant_name,
      storeName: row.store_name,
      activatedAt: row.terminal_activated_at,
    };
  }

  async authenticate(
    input: Parameters<StoreTerminalRepository['authenticate']>[0],
  ): Promise<AuthenticatedStoreTerminal | null> {
    const result = await this.pool.query<{
      terminal_id: string;
      terminal_tenant_id: string;
      terminal_store_id: string;
      terminal_label: string;
      terminal_activated_at: Date;
    }>(
      `SELECT terminal_id, terminal_tenant_id, terminal_store_id, terminal_label,
              terminal_activated_at
       FROM fideleo_authenticate_store_terminal($1, $2)`,
      [hashBytes(input.credentialHash), input.now],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      terminalId: row.terminal_id,
      tenantId: row.terminal_tenant_id,
      storeId: row.terminal_store_id,
      label: row.terminal_label,
      activatedAt: row.terminal_activated_at,
    };
  }
}
