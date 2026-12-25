import { parseApiEnvironment } from '@fideleo/config';
import {
  parseMembershipBirthdayRequest,
  type MembershipBirthdayResponse,
} from '@fideleo/contracts';
import { PostgresMembershipBirthdayRepository, type SetBirthdayResult } from '@fideleo/database';
import { normalizeBirthday, type Birthday, type Customer } from '@fideleo/domain';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  type OnModuleDestroy,
  Param,
  Put,
} from '@nestjs/common';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import {
  CurrentIdentity,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { CustomerSessionDependencies } from './customer-sessions';
import { asValidationErrors, isUuid, problem, requestId } from './problem';
import { mapAccessError } from './staff-authorization';

export interface BirthdayOperations {
  set(customer: Customer, membershipId: string, birthday: Birthday): Promise<SetBirthdayResult>;
}

/**
 * Anniversaire du client pour un commerce (FID-88 étape 2, ADR-020 §8) : seulement avec son
 * consentement WALLET à ce commerce. Ni l'année ni une lecture par le commerce.
 */
@Injectable()
export class BirthdayDependencies implements BirthdayOperations, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly repository: PostgresMembershipBirthdayRepository;

  constructor() {
    this.pool = apiPool(parseApiEnvironment(process.env));
    this.repository = new PostgresMembershipBirthdayRepository(this.pool);
  }

  set(customer: Customer, membershipId: string, birthday: Birthday): Promise<SetBirthdayResult> {
    return this.repository.set({
      customerId: customer.id,
      membershipId,
      birthday,
      now: new Date(),
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

@Controller('me/memberships/:membershipId/birthday')
@RequireSessionAudience('customer')
export class CustomerBirthdayController {
  constructor(
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
    @Inject(BirthdayDependencies) private readonly birthdays: BirthdayOperations,
  ) {}

  @Put()
  @HttpCode(200)
  async set(
    @Param('membershipId') membershipId: string,
    @Body() body: unknown,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<MembershipBirthdayResponse> {
    const currentRequestId = requestId(requestIdHeader);
    if (!isUuid(membershipId))
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The Membership identifier is invalid.',
        currentRequestId,
        [{ path: 'membershipId', code: 'INVALID_UUID' }],
      );
    let birthday: Birthday;
    try {
      birthday = normalizeBirthday(parseMembershipBirthdayRequest(body));
    } catch (error) {
      throw problem(
        422,
        'VALIDATION_FAILED',
        'Request validation failed',
        'The birthday is not a valid day.',
        currentRequestId,
        asValidationErrors(error),
      );
    }
    let outcome: SetBirthdayResult;
    try {
      const customer = await this.customers.current(identity);
      outcome = await this.birthdays.set(customer, membershipId, birthday);
    } catch (error) {
      return mapAccessError(error, currentRequestId);
    }
    if (outcome === 'MEMBERSHIP_NOT_FOUND')
      throw problem(
        404,
        'MEMBERSHIP_NOT_FOUND',
        'Membership not found',
        'This Membership does not exist for the current Customer.',
        currentRequestId,
      );
    if (outcome === 'CONSENT_REQUIRED')
      throw problem(
        409,
        'BIRTHDAY_CONSENT_REQUIRED',
        'Wallet consent required',
        'A granted WALLET consent to this business is required before saving a birthday.',
        currentRequestId,
      );
    return birthday;
  }
}
