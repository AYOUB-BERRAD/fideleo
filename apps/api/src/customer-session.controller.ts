import {
  parseCustomerCodeExchangeRequest,
  parseCustomerRecoveryRequest,
  parseCustomerRefreshRequest,
  type CustomerAuthenticationResponse,
  type CustomerResponse,
  type CustomerSessionResponse,
} from '@fideleo/contracts';
import type { Customer } from '@fideleo/domain';
import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Post } from '@nestjs/common';
import {
  CurrentIdentity,
  PublicRoute,
  RequireSessionAudience,
  type AuthenticatedIdentity,
} from './authentication';
import { CustomerSessionDependencies } from './customer-sessions';
import { asValidationErrors, problem, requestId } from './problem';
import { mapAccessError } from './staff-authorization';

function response(customer: Customer): CustomerResponse {
  return {
    id: customer.id,
    verifiedEmail: customer.verifiedEmail,
    emailVerifiedAt: customer.emailVerifiedAt.toISOString(),
    status: customer.status,
    createdAt: customer.createdAt.toISOString(),
    updatedAt: customer.updatedAt.toISOString(),
  };
}

function validationError(error: unknown, requestIdHeader?: string): never {
  throw problem(
    422,
    'VALIDATION_FAILED',
    'Validation failed',
    'The customer authentication request is invalid.',
    requestId(requestIdHeader),
    asValidationErrors(error),
  );
}

@Controller('auth/customer')
export class CustomerAuthenticationController {
  constructor(
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
  ) {}

  @Post('exchange')
  @PublicRoute()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  async exchange(
    @Body() body: unknown,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerAuthenticationResponse> {
    let command;
    try {
      command = parseCustomerCodeExchangeRequest(body);
    } catch (error) {
      return validationError(error, requestIdHeader);
    }
    try {
      const result = await this.customers.exchangeCode(command.code, command.codeVerifier);
      return {
        customer: response(result.customer),
        session: {
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
          expiresAt: result.expiresAt.toISOString(),
        },
      };
    } catch (error) {
      return mapAccessError(error, requestId(requestIdHeader));
    }
  }

  @Post('refresh')
  @PublicRoute()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  async refresh(
    @Body() body: unknown,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerAuthenticationResponse> {
    let command;
    try {
      command = parseCustomerRefreshRequest(body);
    } catch (error) {
      return validationError(error, requestIdHeader);
    }
    try {
      const result = await this.customers.refresh(command.refreshToken);
      return {
        customer: response(result.customer),
        session: {
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
          expiresAt: result.expiresAt.toISOString(),
        },
      };
    } catch (error) {
      return mapAccessError(error, requestId(requestIdHeader));
    }
  }

  @Post('recovery')
  @PublicRoute()
  @HttpCode(202)
  async recover(
    @Body() body: unknown,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<{ status: 'accepted' }> {
    let command;
    try {
      command = parseCustomerRecoveryRequest(body);
    } catch (error) {
      return validationError(error, requestIdHeader);
    }
    try {
      await this.customers.recover(command.email);
      return { status: 'accepted' };
    } catch (error) {
      return mapAccessError(error, requestId(requestIdHeader));
    }
  }
}

@Controller('customer/session')
@RequireSessionAudience('customer')
export class CustomerSessionController {
  constructor(
    @Inject(CustomerSessionDependencies) private readonly customers: CustomerSessionDependencies,
  ) {}

  @Get()
  async current(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<CustomerSessionResponse> {
    try {
      const customer = await this.customers.current(identity);
      return {
        customer: response(customer),
        authenticatedAt: identity.authenticatedAt?.toISOString() ?? null,
      };
    } catch (error) {
      return mapAccessError(error, requestId(requestIdHeader));
    }
  }
}
