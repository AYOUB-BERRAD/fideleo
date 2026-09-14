import { ResolveCustomerIdentity } from '@fideleo/application';
import { parseApiEnvironment, parseWorkOsEnvironment } from '@fideleo/config';
import { PostgresCustomerRepository } from '@fideleo/database';
import type { Customer, CustomerRepository, VerifiedCustomerIdentity } from '@fideleo/domain';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { createWorkOS } from '@workos-inc/node';
import { decodeJwt } from 'jose';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import {
  AuthenticationError,
  SESSION_AUTHENTICATOR,
  type AuthenticatedIdentity,
  type SessionAuthenticator,
} from './authentication';

interface WorkOsUser {
  id: string;
  email: string;
  emailVerified: boolean;
}

interface WorkOsAuthenticationResponse {
  user: WorkOsUser;
  accessToken: string;
  refreshToken: string;
  impersonator?: unknown;
}

interface WorkOsCustomerAuthenticationClient {
  authenticateWithCode(options: {
    clientId: string;
    code: string;
    codeVerifier: string;
  }): Promise<WorkOsAuthenticationResponse>;
  authenticateWithRefreshToken(options: {
    clientId: string;
    refreshToken: string;
  }): Promise<WorkOsAuthenticationResponse>;
}

interface WorkOsCustomerManagementClient {
  getUser(userId: string): Promise<WorkOsUser>;
  createPasswordReset(options: { email: string }): Promise<unknown>;
}

type WorkOsCustomerClient = WorkOsCustomerAuthenticationClient & WorkOsCustomerManagementClient;

interface WorkOsCustomerCredentials {
  clientId: string;
  apiKey: string;
}

type WorkOsCustomerClientFactory = (credentials: WorkOsCustomerCredentials) => WorkOsCustomerClient;

function createWorkOsCustomerClient({
  clientId,
  apiKey,
}: WorkOsCustomerCredentials): WorkOsCustomerClient {
  return createWorkOS({ apiKey, clientId }).userManagement as unknown as WorkOsCustomerClient;
}

export type CustomerProviderProfile = VerifiedCustomerIdentity;

export interface CustomerProviderAuthentication {
  profile: CustomerProviderProfile;
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

export interface CustomerIdentityProvider {
  exchangeCode(code: string, codeVerifier: string): Promise<CustomerProviderAuthentication>;
  refresh(refreshToken: string): Promise<CustomerProviderAuthentication>;
  getVerifiedProfile(subject: string): Promise<CustomerProviderProfile>;
  requestPasswordReset(email: string): Promise<void>;
}

function isProviderNotFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (
    ('status' in error && error.status === 404) ||
    ('statusCode' in error && error.statusCode === 404)
  );
}

export class WorkOsCustomerIdentityProvider implements CustomerIdentityProvider {
  private readonly authenticationClient: WorkOsCustomerAuthenticationClient;
  private readonly managementClient: WorkOsCustomerManagementClient;

  constructor(
    private readonly clientId: string,
    apiKey: string,
    options: { createClient?: WorkOsCustomerClientFactory; now?: () => Date } = {},
  ) {
    const client = (options.createClient ?? createWorkOsCustomerClient)({ clientId, apiKey });
    this.authenticationClient = client;
    this.managementClient = client;
    this.now = options.now ?? (() => new Date());
  }

  private readonly now: () => Date;

  private profile(user: WorkOsUser): CustomerProviderProfile {
    if (!user.emailVerified) {
      throw new AuthenticationError(
        'SESSION_INVALID',
        'WorkOS did not return a verified customer identity.',
      );
    }
    return {
      provider: 'workos',
      subject: user.id,
      email: user.email,
      emailVerified: true,
      verifiedAt: this.now(),
    };
  }

  private authentication(response: WorkOsAuthenticationResponse): CustomerProviderAuthentication {
    if (response.impersonator !== undefined) {
      throw new AuthenticationError('SESSION_INVALID', 'Impersonation cannot create a Customer.');
    }
    let expiresAt: Date;
    try {
      const expiry = decodeJwt(response.accessToken).exp;
      if (typeof expiry !== 'number' || expiry * 1_000 <= this.now().getTime()) throw new Error();
      expiresAt = new Date(expiry * 1_000);
    } catch {
      throw new AuthenticationError('SESSION_INVALID', 'WorkOS returned an invalid session.');
    }
    return {
      profile: this.profile(response.user),
      accessToken: response.accessToken,
      refreshToken: response.refreshToken,
      expiresAt,
    };
  }

  async exchangeCode(code: string, codeVerifier: string): Promise<CustomerProviderAuthentication> {
    try {
      return this.authentication(
        await this.authenticationClient.authenticateWithCode({
          clientId: this.clientId,
          code,
          codeVerifier,
        }),
      );
    } catch (error) {
      if (error instanceof AuthenticationError) throw error;
      throw new AuthenticationError(
        'SESSION_INVALID',
        'The authorization code or PKCE verifier is invalid or expired.',
      );
    }
  }

  async refresh(refreshToken: string): Promise<CustomerProviderAuthentication> {
    try {
      return this.authentication(
        await this.authenticationClient.authenticateWithRefreshToken({
          clientId: this.clientId,
          refreshToken,
        }),
      );
    } catch (error) {
      if (error instanceof AuthenticationError) throw error;
      throw new AuthenticationError(
        'SESSION_INVALID',
        'The refresh session is invalid or expired.',
      );
    }
  }

  async getVerifiedProfile(subject: string): Promise<CustomerProviderProfile> {
    try {
      return this.profile(await this.managementClient.getUser(subject));
    } catch (error) {
      if (error instanceof AuthenticationError) throw error;
      throw new AuthenticationError(
        'IDENTITY_PROVIDER_UNAVAILABLE',
        'WorkOS customer identity state is unavailable.',
      );
    }
  }

  async requestPasswordReset(email: string): Promise<void> {
    try {
      await this.managementClient.createPasswordReset({ email });
    } catch (error) {
      if (isProviderNotFound(error)) return;
      throw new AuthenticationError(
        'IDENTITY_PROVIDER_UNAVAILABLE',
        'WorkOS account recovery is temporarily unavailable.',
      );
    }
  }
}

export interface CustomerAuthenticationResult {
  customer: Customer;
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

export interface CustomerSessions {
  exchangeCode(code: string, codeVerifier: string): Promise<CustomerAuthenticationResult>;
  refresh(refreshToken: string): Promise<CustomerAuthenticationResult>;
  current(identity: AuthenticatedIdentity): Promise<Customer>;
  recover(email: string): Promise<void>;
}

export class CustomerSessionService implements CustomerSessions {
  private readonly resolver: ResolveCustomerIdentity;

  constructor(
    private readonly sessions: SessionAuthenticator,
    private readonly provider: CustomerIdentityProvider,
    repository: CustomerRepository,
    options: { newId?: () => string; now?: () => Date } = {},
  ) {
    this.resolver = new ResolveCustomerIdentity({
      repository,
      newId: options.newId ?? randomUUID,
      now: options.now ?? (() => new Date()),
    });
  }

  private async complete(
    authentication: CustomerProviderAuthentication,
  ): Promise<CustomerAuthenticationResult> {
    const customer = await this.resolver.execute(authentication.profile);
    return {
      customer,
      accessToken: authentication.accessToken,
      refreshToken: authentication.refreshToken,
      expiresAt: authentication.expiresAt,
    };
  }

  async exchangeCode(code: string, codeVerifier: string): Promise<CustomerAuthenticationResult> {
    return this.complete(await this.provider.exchangeCode(code, codeVerifier));
  }

  async refresh(refreshToken: string): Promise<CustomerAuthenticationResult> {
    return this.complete(await this.provider.refresh(refreshToken));
  }

  async current(identity: AuthenticatedIdentity): Promise<Customer> {
    await this.sessions.assertActive(identity);
    const profile = await this.provider.getVerifiedProfile(identity.subject);
    if (profile.provider !== identity.provider || profile.subject !== identity.subject) {
      throw new AuthenticationError(
        'SESSION_INVALID',
        'Customer session identity is inconsistent.',
      );
    }
    return this.resolver.execute(profile);
  }

  recover(email: string): Promise<void> {
    return this.provider.requestPasswordReset(email);
  }
}

@Injectable()
export class CustomerSessionDependencies implements CustomerSessions, OnModuleDestroy {
  private readonly pool: Pool;
  private readonly service: CustomerSessionService;

  constructor(@Inject(SESSION_AUTHENTICATOR) sessions: SessionAuthenticator) {
    const apiEnvironment = parseApiEnvironment(process.env);
    const workOsEnvironment = parseWorkOsEnvironment(process.env);
    this.pool = new Pool({ connectionString: apiEnvironment.DATABASE_URL });
    this.service = new CustomerSessionService(
      sessions,
      new WorkOsCustomerIdentityProvider(
        workOsEnvironment.WORKOS_CUSTOMER_CLIENT_ID,
        workOsEnvironment.WORKOS_CUSTOMER_API_KEY,
      ),
      new PostgresCustomerRepository(this.pool),
    );
  }

  exchangeCode(code: string, codeVerifier: string): Promise<CustomerAuthenticationResult> {
    return this.service.exchangeCode(code, codeVerifier);
  }

  refresh(refreshToken: string): Promise<CustomerAuthenticationResult> {
    return this.service.refresh(refreshToken);
  }

  current(identity: AuthenticatedIdentity): Promise<Customer> {
    return this.service.current(identity);
  }

  recover(email: string): Promise<void> {
    return this.service.recover(email);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
