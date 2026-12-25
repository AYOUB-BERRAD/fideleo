import { randomInt, randomUUID } from 'node:crypto';
import { ListPendingMerchantSignups, SignUpMerchant } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parseMerchantSignupRequest,
  type MerchantSignupResponse,
  type PendingMerchantSignupsResponse,
} from '@fideleo/contracts';
import { PostgresMerchantSignupRepository } from '@fideleo/database';
import { MerchantSignupError, StaffAccessError, TenantError } from '@fideleo/domain';
import {
  Body,
  Controller,
  Headers,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Get,
  Post,
} from '@nestjs/common';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import { AuthenticationError, CurrentIdentity, type AuthenticatedIdentity } from './authentication';
import { asValidationErrors, problem, requestId } from './problem';
import { mapAccessError } from './staff-authorization';

const slugAlphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function merchantSlugSuffix(): string {
  return Array.from({ length: 6 }, () => slugAlphabet[randomInt(slugAlphabet.length)]).join('');
}

@Injectable()
export class MerchantSignupDependencies implements OnModuleDestroy {
  private readonly pool: Pool;
  readonly signUp: SignUpMerchant;
  readonly listPending: ListPendingMerchantSignups;

  constructor() {
    this.pool = apiPool(parseApiEnvironment(process.env));
    const repository = new PostgresMerchantSignupRepository(this.pool);
    this.listPending = new ListPendingMerchantSignups(repository);
    this.signUp = new SignUpMerchant({
      repository,
      newId: randomUUID,
      now: () => new Date(),
      slugSuffix: merchantSlugSuffix,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

/**
 * FID-81 (ADR-016, proposé) : une personne connectée par WorkOS crée son enseigne et en devient
 * Owner. Aucun en-tête d'enseigne : l'enseigne n'existe pas encore.
 */
@Controller('business/signup')
export class MerchantSignupController {
  constructor(
    @Inject(MerchantSignupDependencies) private readonly dependencies: MerchantSignupDependencies,
  ) {}

  /** Enseignes créées par l'inscription et encore sans magasin : le parcours reprend ici. */
  @Get()
  async pending(
    @CurrentIdentity() identity: AuthenticatedIdentity,
  ): Promise<PendingMerchantSignupsResponse> {
    const items = await this.dependencies.listPending.execute(identity);
    return {
      items: items.map((item) => ({
        tenantId: item.tenantId,
        tenantName: item.tenantName,
        createdAt: item.createdAt.toISOString(),
      })),
    };
  }

  @Post()
  async create(
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestHeader?: string,
  ): Promise<MerchantSignupResponse> {
    const currentRequestId = requestId(requestHeader);
    let command;
    try {
      command = parseMerchantSignupRequest(body);
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The signup payload is invalid.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    try {
      const result = await this.dependencies.signUp.execute(
        {
          ...command,
          identity: {
            provider: identity.provider,
            subject: identity.subject,
            displayName: identity.displayName,
          },
        },
        currentRequestId,
      );
      return {
        tenantId: result.tenant.id,
        tenantName: result.tenant.name,
        slug: result.tenant.slug,
        profile: {
          activity: result.profile.activity,
          city: result.profile.city,
          district: result.profile.district,
          whatsappPhone: result.profile.whatsappPhone,
        },
        createdAt: result.tenant.createdAt.toISOString(),
      };
    } catch (error) {
      if (error instanceof StaffAccessError || error instanceof AuthenticationError)
        return mapAccessError(error, currentRequestId);
      if (error instanceof MerchantSignupError)
        throw problem(
          422,
          'VALIDATION_FAILED',
          'Request validation failed',
          error.message,
          currentRequestId,
          [{ path: error.field ?? '$', code: 'INVALID_VALUE' }],
        );
      if (error instanceof TenantError && error.code === 'TENANT_SLUG_CONFLICT')
        throw problem(409, error.code, 'Tenant slug conflict', error.message, currentRequestId);
      throw error;
    }
  }
}
