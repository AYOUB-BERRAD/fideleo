import {
  ActivateStoreTerminal,
  AuthenticateStoreTerminal,
  CreateStoreTerminal,
  ListStoreTerminals,
  RevokeStoreTerminal,
  type CreatedStoreTerminal,
  type StoreTerminalActivation,
} from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseCreateStoreTerminalRequest,
  parseStoreTerminalActivationRequest,
  type CreatedStoreTerminalResponse,
  type StoreTerminalActivationResponse,
  type StoreTerminalListResponse,
  type StoreTerminalResponse,
  type StoreTerminalRevocationResponse,
} from '@fideleo/contracts';
import { PostgresStoreTerminalRepository } from '@fideleo/database';
import {
  STORE_TERMINAL_PROVIDER,
  StaffAccessError,
  StoreTerminalError,
  storeTerminalDisplayStatus,
  type AuthenticatedStoreTerminal,
  type StoreTerminal,
} from '@fideleo/domain';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Post,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  AuthenticationError,
  CurrentIdentity,
  PublicRoute,
  RequireSessionAudience,
  type AuthenticatedIdentity,
  type SessionAudience,
  type SessionAuthenticator,
} from './authentication';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

/** Caisses activées par lien ou code (FID-80, ADR-015, proposé). */
export interface StoreTerminalOperations {
  create(input: {
    tenantId: string;
    storeId: string;
    label: string;
    creatorMembershipId: string;
    requestId: string;
  }): Promise<CreatedStoreTerminal>;
  list(input: { tenantId: string; storeId?: string }): Promise<readonly StoreTerminal[]>;
  revoke(input: {
    tenantId: string;
    terminalId: string;
    actorMembershipId: string;
    requestId: string;
  }): Promise<boolean>;
  activate(input: {
    activationToken?: string;
    activationCode?: string;
  }): Promise<StoreTerminalActivation>;
  authenticate(credential: string): Promise<AuthenticatedStoreTerminal | null>;
}

@Injectable()
export class StoreTerminalDependencies implements StoreTerminalOperations, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly createTerminal: CreateStoreTerminal;
  private readonly listTerminals: ListStoreTerminals;
  private readonly revokeTerminal: RevokeStoreTerminal;
  private readonly activateTerminal: ActivateStoreTerminal;
  private readonly authenticateTerminal: AuthenticateStoreTerminal;

  constructor() {
    this.pool = apiPool(parseApiEnvironment(process.env));
    const dependencies = {
      repository: new PostgresStoreTerminalRepository(this.pool),
      newId: randomUUID,
      now: () => new Date(),
    };
    this.createTerminal = new CreateStoreTerminal(dependencies);
    this.listTerminals = new ListStoreTerminals(dependencies);
    this.revokeTerminal = new RevokeStoreTerminal(dependencies);
    this.activateTerminal = new ActivateStoreTerminal(dependencies);
    this.authenticateTerminal = new AuthenticateStoreTerminal(dependencies);
  }

  create(input: Parameters<StoreTerminalOperations['create']>[0]) {
    return this.createTerminal.execute(input);
  }

  list(input: Parameters<StoreTerminalOperations['list']>[0]) {
    return this.listTerminals.execute(input);
  }

  revoke(input: Parameters<StoreTerminalOperations['revoke']>[0]) {
    return this.revokeTerminal.execute(input);
  }

  activate(input: Parameters<StoreTerminalOperations['activate']>[0]) {
    return this.activateTerminal.execute(input);
  }

  authenticate(credential: string) {
    return this.authenticateTerminal.execute(credential);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

/**
 * Ajoute l'identifiant de caisse `Bearer fdt_…` devant l'authentification WorkOS. Une caisse
 * n'est jamais un Customer ; elle devient l'identité Staff technique `fideleo-terminal`, dont les
 * droits CASHIER et le scope magasin sont relus en base par chaque route.
 */
export class StoreTerminalAwareSessionAuthenticator implements SessionAuthenticator {
  constructor(
    private readonly delegate: SessionAuthenticator,
    private readonly terminals: Pick<StoreTerminalOperations, 'authenticate'>,
  ) {}

  async authenticate(
    authorizationHeader: string | undefined,
    audience: SessionAudience = 'staff',
  ): Promise<AuthenticatedIdentity> {
    const match = /^Bearer (fdt_[^\s]+)$/u.exec(authorizationHeader ?? '');
    if (!match?.[1]) return this.delegate.authenticate(authorizationHeader, audience);
    if (audience === 'customer')
      throw new AuthenticationError('SESSION_INVALID', 'The session is invalid.');
    const terminal = await this.terminals.authenticate(match[1]);
    if (!terminal)
      throw new AuthenticationError('SESSION_INVALID', 'The store terminal credential is invalid.');
    return {
      provider: STORE_TERMINAL_PROVIDER,
      subject: terminal.terminalId,
      displayName: terminal.label,
      sessionId: `store-terminal:${terminal.terminalId}`,
      sessionAudience: 'staff',
      authenticatedAt: terminal.activatedAt,
    };
  }

  /** L'état de la caisse vient d'être relu en base pour cette requête même. */
  async assertActive(identity: AuthenticatedIdentity): Promise<void> {
    if (identity.provider !== STORE_TERMINAL_PROVIDER) return this.delegate.assertActive(identity);
  }

  /** Une caisse ne se révoque pas elle-même : seul le propriétaire le fait. */
  async revoke(identity: AuthenticatedIdentity): Promise<void> {
    if (identity.provider !== STORE_TERMINAL_PROVIDER) return this.delegate.revoke(identity);
    throw new StaffAccessError(
      'STAFF_ACCESS_DENIED',
      'A store terminal is revoked by the store owner.',
    );
  }
}

function uuidParam(value: string, name: string, currentRequestId: string): string {
  if (!isUuid(value))
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      `${name} must be a UUID.`,
      currentRequestId,
    );
  return value;
}

function toResponse(terminal: StoreTerminal, now: Date): StoreTerminalResponse {
  return {
    id: terminal.id,
    storeId: terminal.storeId,
    label: terminal.label,
    status: storeTerminalDisplayStatus(terminal, now),
    activationExpiresAt: terminal.activationExpiresAt?.toISOString() ?? null,
    createdAt: terminal.createdAt.toISOString(),
    activatedAt: terminal.activatedAt?.toISOString() ?? null,
    lastSeenAt: terminal.lastSeenAt?.toISOString() ?? null,
    revokedAt: terminal.revokedAt?.toISOString() ?? null,
  };
}

function mapStoreTerminalError(error: unknown, currentRequestId: string): never {
  if (error instanceof AuthenticationError || error instanceof StaffAccessError)
    return mapAccessError(error, currentRequestId);
  if (!(error instanceof StoreTerminalError)) throw error;
  switch (error.code) {
    case 'STORE_TERMINAL_INVALID':
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        error.message,
        currentRequestId,
      );
    case 'STORE_TERMINAL_NOT_FOUND':
      throw problem(
        404,
        error.code,
        'Store terminal not found',
        'The terminal does not exist in this tenant.',
        currentRequestId,
      );
    case 'STORE_TERMINAL_STORE_INACTIVE':
      throw problem(
        409,
        error.code,
        'Store unavailable',
        'A terminal requires an active store of this tenant.',
        currentRequestId,
      );
    case 'STORE_TERMINAL_SCOPE_INVALID':
      throw problem(
        403,
        error.code,
        'Store terminal management denied',
        'Only an active owner of this tenant manages its terminals.',
        currentRequestId,
      );
    case 'STORE_TERMINAL_ACTIVATION_INVALID':
      throw problem(
        409,
        error.code,
        'Activation unavailable',
        'The activation link or code cannot be used.',
        currentRequestId,
      );
  }
}

@Controller('tenants/:tenantId')
@RequireSessionAudience('staff')
export class StoreTerminalsController {
  constructor(
    @Inject(StoreTerminalDependencies) private readonly terminals: StoreTerminalOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Post('stores/:storeId/terminals')
  async create(
    @Param('tenantId') tenantValue: string,
    @Param('storeId') storeValue: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CreatedStoreTerminalResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = uuidParam(tenantValue, 'tenantId', currentRequestId);
    const storeId = uuidParam(storeValue, 'storeId', currentRequestId);
    let payload;
    try {
      payload = parseCreateStoreTerminalRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The store terminal payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorization.authorizeTenantPermission(
        identity,
        tenantId,
        'staff.manage',
        { sensitive: true },
      );
      const created = await this.terminals.create({
        tenantId,
        storeId,
        label: payload.label,
        creatorMembershipId: staff.access.membership.id,
        requestId: currentRequestId,
      });
      return {
        terminal: toResponse(created.terminal, created.terminal.createdAt),
        activationToken: created.activationToken,
        activationCode: created.activationCode,
        activationExpiresAt: created.activationExpiresAt.toISOString(),
      };
    } catch (error) {
      return mapStoreTerminalError(error, currentRequestId);
    }
  }

  @Get('stores/:storeId/terminals')
  async list(
    @Param('tenantId') tenantValue: string,
    @Param('storeId') storeValue: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<StoreTerminalListResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = uuidParam(tenantValue, 'tenantId', currentRequestId);
    const storeId = uuidParam(storeValue, 'storeId', currentRequestId);
    try {
      await this.authorization.authorizeTenantPermission(identity, tenantId, 'staff.manage');
      const now = new Date();
      const terminals = await this.terminals.list({ tenantId, storeId });
      return { items: terminals.map((terminal) => toResponse(terminal, now)) };
    } catch (error) {
      return mapStoreTerminalError(error, currentRequestId);
    }
  }

  @Post('store-terminals/:terminalId/revocation')
  @HttpCode(200)
  async revoke(
    @Param('tenantId') tenantValue: string,
    @Param('terminalId') terminalValue: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<StoreTerminalRevocationResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const tenantId = uuidParam(tenantValue, 'tenantId', currentRequestId);
    const terminalId = uuidParam(terminalValue, 'terminalId', currentRequestId);
    try {
      const staff = await this.authorization.authorizeTenantPermission(
        identity,
        tenantId,
        'staff.manage',
        { sensitive: true },
      );
      const revoked = await this.terminals.revoke({
        tenantId,
        terminalId,
        actorMembershipId: staff.access.membership.id,
        requestId: currentRequestId,
      });
      return { revoked };
    } catch (error) {
      return mapStoreTerminalError(error, currentRequestId);
    }
  }
}

@Controller('terminal-activations')
export class StoreTerminalActivationsController {
  constructor(
    @Inject(StoreTerminalDependencies) private readonly terminals: StoreTerminalOperations,
  ) {}

  @Post()
  @PublicRoute()
  @HttpCode(200)
  async activate(
    @Body() body: unknown,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<StoreTerminalActivationResponse> {
    const currentRequestId = requestId(requestIdHeader);
    let payload;
    try {
      payload = parseStoreTerminalActivationRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'Send exactly one activation link token or activation code.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const activation = await this.terminals.activate(payload);
      return {
        credential: activation.credential,
        terminalId: activation.terminalId,
        tenantId: activation.tenantId,
        storeId: activation.storeId,
        label: activation.label,
        tenantName: activation.tenantName,
        storeName: activation.storeName,
        activatedAt: activation.activatedAt.toISOString(),
      };
    } catch (error) {
      return mapStoreTerminalError(error, currentRequestId);
    }
  }
}
