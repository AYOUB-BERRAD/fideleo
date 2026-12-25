import {
  WalletCardAccessError,
  type ActiveWalletCardRecord,
  type IssuedWalletCardRecord,
  type MembershipStatus,
  type WalletCardRepository,
  type WalletCardResolution,
} from '@fideleo/domain';
import type { Pool } from 'pg';
import { staffCanOperateStore } from './store-operation-scope';
import { withCustomerTransaction, withTenantTransaction } from './tenant-context';
import { loadWalletCardSource } from './wallet-card-sync';

function hashBytes(codeHash: string): Buffer {
  if (!/^[0-9a-f]{64}$/u.test(codeHash))
    throw new WalletCardAccessError('WALLET_CARD_CODE_INVALID', 'The card code is invalid.');
  return Buffer.from(codeHash, 'hex');
}

function mapIssueError(error: unknown): never {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    if (error.code === '42501')
      throw new WalletCardAccessError(
        'WALLET_CARD_SCOPE_INVALID',
        'The Membership is not owned by this Customer.',
      );
    if (error.code === 'P4781')
      throw new WalletCardAccessError(
        'WALLET_CARD_MEMBERSHIP_INACTIVE',
        'A wallet card requires an active Membership.',
      );
  }
  throw error;
}

export class PostgresWalletCardRepository implements WalletCardRepository {
  constructor(private readonly pool: Pool) {}

  issue(input: Parameters<WalletCardRepository['issue']>[0]): Promise<IssuedWalletCardRecord> {
    return withCustomerTransaction(this.pool, input.customerId, async (client) => {
      try {
        const result = await client.query<{ card_tenant_id: string; card_revision: string }>(
          `SELECT card_tenant_id, card_revision::text AS card_revision
           FROM fideleo_issue_wallet_card($1, $2, $3, $4)`,
          [input.id, input.membershipId, hashBytes(input.codeHash), input.issuedAt],
        );
        const row = result.rows[0];
        if (!row) throw new Error('Wallet card issuance returned no row.');
        return { tenantId: row.card_tenant_id, revision: BigInt(row.card_revision) };
      } catch (error) {
        return mapIssueError(error);
      }
    });
  }

  findActive(
    input: Parameters<WalletCardRepository['findActive']>[0],
  ): Promise<ActiveWalletCardRecord | null> {
    return withCustomerTransaction(this.pool, input.customerId, async (client) => {
      try {
        const result = await client.query<{
          card_id: string;
          card_tenant_id: string;
          card_code_hash: Buffer;
          card_revision: string;
          card_issued_at: Date;
        }>(
          `SELECT card_id, card_tenant_id, card_code_hash,
                  card_revision::text AS card_revision, card_issued_at
           FROM fideleo_current_wallet_card($1)`,
          [input.membershipId],
        );
        const row = result.rows[0];
        if (!row) return null;
        return {
          id: row.card_id,
          tenantId: row.card_tenant_id,
          codeHash: row.card_code_hash.toString('hex'),
          revision: BigInt(row.card_revision),
          issuedAt: row.card_issued_at,
        };
      } catch (error) {
        return mapIssueError(error);
      }
    });
  }

  revoke(input: Parameters<WalletCardRepository['revoke']>[0]): Promise<number> {
    return withCustomerTransaction(this.pool, input.customerId, async (client) => {
      try {
        const result = await client.query<{ count: string }>(
          'SELECT fideleo_revoke_wallet_cards($1, $2)::text AS count',
          [input.membershipId, input.revokedAt],
        );
        return Number(result.rows[0]?.count ?? 0);
      } catch (error) {
        return mapIssueError(error);
      }
    });
  }

  resolve(
    input: Parameters<WalletCardRepository['resolve']>[0],
  ): Promise<WalletCardResolution | null> {
    return withTenantTransaction(this.pool, input.tenantId, async (client) => {
      if (!(await staffCanOperateStore(client, input)))
        throw new WalletCardAccessError(
          'WALLET_CARD_SCOPE_INVALID',
          'The card resolution scope is invalid.',
        );

      // RLS limite la recherche au tenant courant : un code d'un autre commerce est introuvable.
      const card = await client.query<{
        id: string;
        membership_id: string;
        status: MembershipStatus;
      }>(
        `SELECT wallet_card.id, wallet_card.membership_id, membership.status
         FROM wallet_card
         JOIN membership
           ON membership.tenant_id = wallet_card.tenant_id
          AND membership.id = wallet_card.membership_id
         WHERE wallet_card.code_hash = $1
           AND wallet_card.tenant_id = $2
           AND wallet_card.revoked_at IS NULL`,
        [hashBytes(input.codeHash), input.tenantId],
      );
      const row = card.rows[0];
      if (!row) return null;

      await client.query(
        `INSERT INTO wallet_card_resolution (
           id, tenant_id, store_id, staff_membership_id, wallet_card_id,
           membership_id, created_at, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          input.resolutionId,
          input.tenantId,
          input.storeId,
          input.staffMembershipId,
          row.id,
          row.membership_id,
          input.now,
          input.expiresAt,
        ],
      );
      return {
        resolutionId: input.resolutionId,
        membershipId: row.membership_id,
        membershipStatus: row.status,
        expiresAt: new Date(input.expiresAt),
      };
    });
  }

  loadSource(input: Parameters<WalletCardRepository['loadSource']>[0]) {
    return withTenantTransaction(this.pool, input.tenantId, (client) =>
      loadWalletCardSource(client, input.tenantId, input.walletCardId, input.now),
    );
  }

  async registerSync(input: Parameters<WalletCardRepository['registerSync']>[0]): Promise<void> {
    await withCustomerTransaction(this.pool, input.customerId, async (client) => {
      try {
        await client.query('SELECT fideleo_register_wallet_card_sync($1, $2, $3, $4)', [
          input.walletCardId,
          input.provider,
          input.registeredAt,
          input.startSynced,
        ]);
      } catch (error) {
        mapIssueError(error);
      }
    });
  }
}
