import { AuthorizeStaffAccess, type AuthenticatedStaffContext } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import { PostgresStaffAccessRepository } from '@fideleo/database';
import {
  assertStaffAuthorized,
  CustomerError,
  StaffAccessError,
  type StaffPermission,
} from '@fideleo/domain';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  AuthenticationError,
  SESSION_AUTHENTICATOR,
  type AuthenticatedIdentity,
  type SessionAuthenticator,
} from './authentication';
import { problem } from './problem';

@Injectable()
export class StaffAuthorization implements OnModuleDestroy {
  private readonly pool: Pool;
  private readonly authorizeStaff: AuthorizeStaffAccess;

  constructor(@Inject(SESSION_AUTHENTICATOR) private readonly sessions: SessionAuthenticator) {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    this.authorizeStaff = new AuthorizeStaffAccess(new PostgresStaffAccessRepository(this.pool));
  }

  async authorize(
    identity: AuthenticatedIdentity,
    tenantId: string,
    permission: StaffPermission,
    options: { storeId?: string; sensitive?: boolean } = {},
  ): Promise<AuthenticatedStaffContext> {
    const context = await this.authorizeStaff.execute(
      identity,
      tenantId,
      permission,
      options.storeId,
    );
    if (options.sensitive) await this.sessions.assertActive(identity);
    return context;
  }

  async authorizeTenantPermission(
    identity: AuthenticatedIdentity,
    tenantId: string,
    permission: StaffPermission,
    options: { sensitive?: boolean } = {},
  ): Promise<AuthenticatedStaffContext> {
    const context = await this.authorizeStaff.executeTenantPermission(
      identity,
      tenantId,
      permission,
    );
    if (options.sensitive) await this.sessions.assertActive(identity);
    return context;
  }

  assertStoreScope(
    context: AuthenticatedStaffContext,
    permission: StaffPermission,
    storeId: string,
  ): void {
    assertStaffAuthorized(context.access, permission, storeId);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

export function mapAccessError(error: unknown, currentRequestId: string): never {
  if (error instanceof CustomerError && error.code === 'CUSTOMER_CLOSED') {
    throw problem(
      409,
      error.code,
      'Customer account closed',
      'The Customer account is no longer operational.',
      currentRequestId,
    );
  }
  if (error instanceof AuthenticationError) {
    const status = error.code === 'IDENTITY_PROVIDER_UNAVAILABLE' ? 503 : 401;
    throw problem(
      status,
      error.code,
      status === 401 ? 'Authentication required' : 'Identity provider unavailable',
      error.message,
      currentRequestId,
    );
  }
  if (error instanceof StaffAccessError) {
    throw problem(
      403,
      error.code,
      'Staff access denied',
      'The authenticated staff identity cannot perform this operation.',
      currentRequestId,
    );
  }
  throw error;
}
