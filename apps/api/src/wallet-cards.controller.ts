import {
  createGoogleWalletCardProvider,
  createPassinstanceCardProvider,
  IssueWalletCard,
  ResolveWalletCard,
  RevokeWalletCards,
} from '@fideleo/application';
import {
  parseApiEnvironment,
  parseGoogleWalletEnvironment,
  parsePassinstanceEnvironment,
  parseWalletImageOrigin,
} from '@fideleo/config';
import {
  parseBusinessWalletCardResolutionRequest,
  type BusinessWalletCardResolutionResponse,
  type CustomerWalletCardResponse,
  type CustomerWalletCardRevocationResponse,
} from '@fideleo/contracts';
import { PostgresWalletCardRepository } from '@fideleo/database';
import {
  StaffAccessError,
  WalletCardAccessError,
  type Customer,
  type WalletCardResolution,
} from '@fideleo/domain';
import {
  Body,
  Controller,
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
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { CustomerSessionDependencies } from './customer-sessions';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError, StaffAuthorization } from './staff-authorization';

/** Carte Wallet (FID-78, ADR-014) : code de carte par Membership et lecture en caisse. */
export interface WalletCardOperations {
  issue(
    customer: Customer,
    membershipId: string,
  ): Promise<{
    code: string;
    issuedAt: Date;
    googleWalletSaveUrl: string | null;
    appleWalletSaveUrl: string | null;
  }>;
  revoke(customer: Customer, membershipId: string): Promise<number>;
  resolve(input: {
    code: string;
    tenantId: string;
    storeId: string;
    staffMembershipId: string;
  }): Promise<WalletCardResolution>;
}

@Injectable()
export class WalletCardDependencies implements WalletCardOperations, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly issueCard: IssueWalletCard;
  private readonly revokeCards: RevokeWalletCards;
  private readonly resolveCard: ResolveWalletCard;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    const googleWallet = parseGoogleWalletEnvironment(process.env);
    const appleWallet = parsePassinstanceEnvironment(process.env);
    const imageOrigin = parseWalletImageOrigin(process.env);
    const dependencies = {
      repository: new PostgresWalletCardRepository(this.pool),
      newId: randomUUID,
      now: () => new Date(),
      codeSecret: environment.WALLET_CARD_CODE_SECRET,
      googleWallet: googleWallet
        ? createGoogleWalletCardProvider({ ...googleWallet, imageOrigin }, fetch)
        : null,
      appleWallet: appleWallet
        ? createPassinstanceCardProvider(appleWallet, fetch, imageOrigin)
        : null,
    };
    this.issueCard = new IssueWalletCard(dependencies);
    this.revokeCards = new RevokeWalletCards(dependencies);
    this.resolveCard = new ResolveWalletCard(dependencies);
  }

  issue(customer: Customer, membershipId: string) {
    return this.issueCard.execute(customer, membershipId);
  }

  revoke(customer: Customer, membershipId: string) {
    return this.revokeCards.execute(customer, membershipId);
  }

  resolve(input: Parameters<WalletCardOperations['resolve']>[0]) {
    return this.resolveCard.execute(input);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function membershipIdParam(value: string, currentRequestId: string): string {
  if (!isUuid(value))
    throw problem(
      422,
      'VALIDATION_FAILED',
      'Request validation failed',
      'membershipId must be a UUID.',
      currentRequestId,
    );
  return value;
}

function mapWalletCardError(
  error: unknown,
  currentRequestId: string,
  audience: 'customer' | 'staff',
): never {
  if (error instanceof AuthenticationError || error instanceof StaffAccessError)
    return mapAccessError(error, currentRequestId);
  if (!(error instanceof WalletCardAccessError)) throw error;
  if (error.code === 'WALLET_CARD_SCOPE_INVALID') {
    // Côté Customer, une Membership d'un autre Customer est simplement introuvable.
    if (audience === 'customer')
      throw problem(
        404,
        'MEMBERSHIP_NOT_FOUND',
        'Membership not found',
        'The Membership does not exist for this Customer.',
        currentRequestId,
      );
    throw problem(
      403,
      error.code,
      'Wallet card resolution denied',
      'The authenticated staff identity cannot read a card in this scope.',
      currentRequestId,
    );
  }
  if (error.code === 'WALLET_CARD_MEMBERSHIP_INACTIVE')
    throw problem(
      409,
      error.code,
      'Wallet card unavailable',
      'A wallet card requires an active Membership.',
      currentRequestId,
    );
  throw problem(
    409,
    'WALLET_CARD_CODE_INVALID',
    'Wallet card code invalid',
    'The card code cannot be resolved.',
    currentRequestId,
  );
}

@Controller('me/memberships/:membershipId/wallet-card')
@RequireSessionAudience('customer')
export class CustomerWalletCardController {
  constructor(
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
    @Inject(WalletCardDependencies) private readonly cards: WalletCardOperations,
  ) {}

  @Post()
  async issue(
    @Param('membershipId') membershipValue: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerWalletCardResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const membershipId = membershipIdParam(membershipValue, currentRequestId);
    try {
      const issued = await this.cards.issue(await this.customers.current(identity), membershipId);
      return {
        code: issued.code,
        issuedAt: issued.issuedAt.toISOString(),
        googleWalletSaveUrl: issued.googleWalletSaveUrl,
        appleWalletSaveUrl: issued.appleWalletSaveUrl,
      };
    } catch (error) {
      return mapWalletCardError(error, currentRequestId, 'customer');
    }
  }

  @Post('revocation')
  @HttpCode(200)
  async revoke(
    @Param('membershipId') membershipValue: string,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerWalletCardRevocationResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const membershipId = membershipIdParam(membershipValue, currentRequestId);
    try {
      const revokedCount = await this.cards.revoke(
        await this.customers.current(identity),
        membershipId,
      );
      return { revokedCount };
    } catch (error) {
      return mapWalletCardError(error, currentRequestId, 'customer');
    }
  }
}

@Controller('business/wallet-card-resolutions')
@RequireSessionAudience('staff')
export class BusinessWalletCardResolutionsController {
  constructor(
    @Inject(WalletCardDependencies) private readonly cards: WalletCardOperations,
    @Inject(StaffAuthorization) private readonly authorization: StaffAuthorization,
  ) {}

  @Post()
  @HttpCode(200)
  async resolve(
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<BusinessWalletCardResolutionResponse> {
    const currentRequestId = requestId(requestIdHeader);
    let payload;
    try {
      payload = parseBusinessWalletCardResolutionRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The wallet card resolution payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const staff = await this.authorization.authorize(identity, payload.tenantId, 'qr.resolve', {
        storeId: payload.storeId,
        sensitive: true,
      });
      const resolution = await this.cards.resolve({
        ...payload,
        staffMembershipId: staff.access.membership.id,
      });
      return {
        resolutionId: resolution.resolutionId,
        membershipId: resolution.membershipId,
        membershipStatus: resolution.membershipStatus,
        expiresAt: resolution.expiresAt.toISOString(),
      };
    } catch (error) {
      return mapWalletCardError(error, currentRequestId, 'staff');
    }
  }
}
