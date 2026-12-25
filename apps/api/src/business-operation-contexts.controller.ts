import { ListStaffOperationContexts } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import type { BusinessOperationContextListResponse } from '@fideleo/contracts';
import { PostgresStaffOperationContextRepository } from '@fideleo/database';
import { permissionsForRole } from '@fideleo/domain';
import { Controller, Get, Headers, Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  CurrentIdentity,
  RequireSessionAudience,
  SESSION_AUTHENTICATOR,
  type AuthenticatedIdentity,
  type SessionAuthenticator,
} from './authentication';
import { requestId } from './problem';
import { mapAccessError } from './staff-authorization';

@Injectable()
export class BusinessOperationContextDependencies implements OnModuleDestroy {
  private readonly pool: Pool;
  private readonly listContexts: ListStaffOperationContexts;

  constructor() {
    this.pool = apiPool(parseApiEnvironment(process.env));
    this.listContexts = new ListStaffOperationContexts(
      new PostgresStaffOperationContextRepository(this.pool),
    );
  }

  execute(identity: AuthenticatedIdentity) {
    return this.listContexts.execute(identity);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

@Controller('business/operation-contexts')
@RequireSessionAudience('staff')
export class BusinessOperationContextsController {
  constructor(
    @Inject(BusinessOperationContextDependencies)
    private readonly contexts: BusinessOperationContextDependencies,
    @Inject(SESSION_AUTHENTICATOR) private readonly sessions: SessionAuthenticator,
  ) {}

  @Get()
  async list(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessOperationContextListResponse> {
    let contexts;
    try {
      await this.sessions.assertActive(identity);
      contexts = await this.contexts.execute(identity);
    } catch (error) {
      return mapAccessError(error, requestId(requestIdHeader));
    }
    return {
      contexts: contexts.map((context) => {
        const permissions = permissionsForRole(context.role);
        return {
          tenantId: context.tenantId,
          tenantName: context.tenantName,
          staffMembershipId: context.staffMembershipId,
          role: context.role,
          stores: context.stores.map((store) => ({
            storeId: store.id,
            storeName: store.name,
            canResolveQr: permissions.has('qr.resolve'),
            canEarn: permissions.has('loyalty.earn'),
            canFulfill: permissions.has('rewards.fulfill'),
          })),
        };
      }),
    };
  }
}
