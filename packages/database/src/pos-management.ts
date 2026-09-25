import { randomUUID } from 'node:crypto';
import type {
  BusinessPosConnectionDetailResponse,
  BusinessPosConnectionListResponse,
  PosMappingResponse,
} from '@fideleo/contracts';
import type { Pool } from 'pg';
import { withTenantTransaction } from './tenant-context';

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

export class PosMappingError extends Error {
  constructor(readonly code: 'POS_MAPPING_NOT_FOUND' | 'POS_MAPPING_VERSION_CONFLICT') {
    super(code);
    this.name = 'PosMappingError';
  }
}

interface MappingRow {
  mapping_id: string;
  version: string;
  outcome: PosMappingResponse['outcome'];
}

export class PostgresPosManagementRepository {
  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
    private readonly uuid: () => string = randomUUID,
  ) {}

  async listConnections(tenantId: string): Promise<BusinessPosConnectionListResponse> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const result = await client.query<{
        connection_id: string;
        provider_key: string;
        name: string;
        status: 'ACTIVE' | 'SUSPENDED';
        secret_configured: boolean;
        rotation_active: boolean;
        store_mapping_count: string;
        member_mapping_count: string;
        pending_count: string;
      }>('SELECT * FROM fideleo_list_pos_connections($1)', [tenantId]);
      return {
        items: result.rows.map((row) => ({
          connectionId: row.connection_id,
          providerKey: row.provider_key,
          name: row.name,
          status: row.status,
          secretConfigured: row.secret_configured,
          rotationActive: row.rotation_active,
          storeMappingCount: row.store_mapping_count,
          memberMappingCount: row.member_mapping_count,
          pendingCount: row.pending_count,
        })),
      };
    });
  }

  async detail(
    tenantId: string,
    connectionId: string,
  ): Promise<BusinessPosConnectionDetailResponse> {
    return withTenantTransaction(this.pool, tenantId, async (client) => {
      const [mappings, diagnostics] = await Promise.all([
        client.query<{
          mapping_kind: 'STORE' | 'MEMBER';
          mapping_id: string;
          external_ref: string;
          target_id: string;
          target_name: string;
          target_status: 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
          version: string;
          updated_at: Date;
        }>('SELECT * FROM fideleo_pos_mapping_snapshot($1,$2)', [tenantId, connectionId]),
        client.query<{
          inbox_id: string;
          event_type: 'SaleObserved' | 'VisitObserved' | 'SaleReversed';
          external_event_id: string;
          status: BusinessPosConnectionDetailResponse['diagnostics'][number]['status'];
          reason: string | null;
          external_store_ref: string;
          external_member_ref: string | null;
          received_at: Date;
          processed_at: Date | null;
        }>('SELECT * FROM fideleo_pos_diagnostics($1,$2)', [tenantId, connectionId]),
      ]);
      return {
        mappings: mappings.rows.map((row) => ({
          kind: row.mapping_kind,
          mappingId: row.mapping_id,
          externalRef: row.external_ref,
          targetId: row.target_id,
          targetName: row.target_name,
          targetStatus: row.target_status,
          version: row.version,
          updatedAt: row.updated_at.toISOString(),
        })),
        diagnostics: diagnostics.rows.map((row) => ({
          inboxId: row.inbox_id,
          eventType: row.event_type,
          externalEventId: row.external_event_id,
          status: row.status,
          reason: row.reason,
          externalStoreRef: row.external_store_ref,
          externalMemberRef: row.external_member_ref,
          receivedAt: row.received_at.toISOString(),
          processedAt: row.processed_at?.toISOString() ?? null,
        })),
      };
    });
  }

  private async upsert(
    functionName: 'fideleo_upsert_pos_store_mapping' | 'fideleo_upsert_pos_member_mapping',
    input: {
      tenantId: string;
      connectionId: string;
      externalRef: string;
      targetId: string;
      expectedVersion: bigint | null;
      actorRef: string;
      requestId: string;
    },
  ): Promise<PosMappingResponse> {
    try {
      return await withTenantTransaction(this.pool, input.tenantId, async (client) => {
        const result = await client.query<MappingRow>(
          `SELECT * FROM ${functionName}($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            input.tenantId,
            this.uuid(),
            input.connectionId,
            input.externalRef,
            input.targetId,
            input.expectedVersion?.toString() ?? null,
            input.actorRef,
            input.requestId,
            this.now(),
          ],
        );
        const row = result.rows[0]!;
        return { mappingId: row.mapping_id, version: row.version, outcome: row.outcome };
      });
    } catch (error) {
      if (errorCode(error) === 'P5702') throw new PosMappingError('POS_MAPPING_NOT_FOUND');
      if (errorCode(error) === 'P5703') throw new PosMappingError('POS_MAPPING_VERSION_CONFLICT');
      throw error;
    }
  }

  upsertStore(input: {
    tenantId: string;
    connectionId: string;
    externalStoreRef: string;
    storeId: string;
    expectedVersion: bigint | null;
    actorRef: string;
    requestId: string;
  }) {
    return this.upsert('fideleo_upsert_pos_store_mapping', {
      ...input,
      externalRef: input.externalStoreRef,
      targetId: input.storeId,
    });
  }

  upsertMember(input: {
    tenantId: string;
    connectionId: string;
    externalMemberRef: string;
    membershipId: string;
    expectedVersion: bigint | null;
    actorRef: string;
    requestId: string;
  }) {
    return this.upsert('fideleo_upsert_pos_member_mapping', {
      ...input,
      externalRef: input.externalMemberRef,
      targetId: input.membershipId,
    });
  }
}
