import {
  createFideleoApiClient,
  type components,
  type FideleoApiClient,
} from '@fideleo/api-client';
import { customerFetch } from './customer-fetch';

export type CustomerAuthentication = components['schemas']['CustomerAuthentication'];
export type CustomerSession = components['schemas']['CustomerSession'];
export type MembershipList = components['schemas']['MembershipList'];
export type CustomerMerchantList = components['schemas']['CustomerMerchantList'];
export type CustomerQrToken = components['schemas']['CustomerQrToken'];
export type CustomerRewardList = components['schemas']['CustomerRewardList'];
export type CustomerRewardGrantList = components['schemas']['CustomerRewardGrantList'];
export type CustomerRedemption = components['schemas']['CustomerRedemption'];
export type CustomerRedemptionList = components['schemas']['CustomerRedemptionList'];
export type CustomerLoyalty = components['schemas']['CustomerLoyalty'];
export type CustomerChallenges = components['schemas']['MembershipChallengeList'];
export type CustomerStreaks = components['schemas']['MembershipStreakList'];
export type ConsentPolicyList = components['schemas']['ConsentPolicyList'];
export type CurrentConsentList = components['schemas']['CurrentConsentList'];
export type CurrentConsent = components['schemas']['CurrentConsent'];
export type CustomerExportGrant = components['schemas']['CustomerExportGrant'];
export type CustomerDataExport = components['schemas']['CustomerDataExport'];

export class CustomerApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CustomerApiError';
  }
}

export interface CustomerApi {
  exchange(
    request: components['schemas']['CustomerCodeExchangeRequest'],
  ): Promise<CustomerAuthentication>;
  refresh(
    request: components['schemas']['CustomerRefreshRequest'],
  ): Promise<CustomerAuthentication>;
  current(accessToken: string): Promise<CustomerSession>;
  revoke(accessToken: string): Promise<void>;
  recover(request: components['schemas']['CustomerRecoveryRequest']): Promise<void>;
}

function successful<T>(data: T | undefined, error: unknown, operation: string): T {
  if (error !== undefined || data === undefined) {
    const problem = error as { code?: unknown; detail?: unknown } | undefined;
    throw new CustomerApiError(
      typeof problem?.code === 'string' ? problem.code : 'NETWORK_ERROR',
      typeof problem?.detail === 'string' ? problem.detail : `${operation} failed.`,
    );
  }
  return data;
}

export class GeneratedCustomerApi implements CustomerApi {
  private readonly client: FideleoApiClient;

  constructor(baseUrl: string) {
    this.client = createFideleoApiClient({ baseUrl, fetch: customerFetch });
  }

  async exchange(
    request: components['schemas']['CustomerCodeExchangeRequest'],
  ): Promise<CustomerAuthentication> {
    const { data, error } = await this.client.POST('/auth/customer/exchange', { body: request });
    return successful(data, error, 'Customer authorization exchange');
  }

  async refresh(
    request: components['schemas']['CustomerRefreshRequest'],
  ): Promise<CustomerAuthentication> {
    const { data, error } = await this.client.POST('/auth/customer/refresh', { body: request });
    return successful(data, error, 'Customer session refresh');
  }

  async current(accessToken: string): Promise<CustomerSession> {
    const { data, error } = await this.client.GET('/customer/session', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer session verification');
  }

  async revoke(accessToken: string): Promise<void> {
    const { error } = await this.client.POST('/auth/session/revocation', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (error !== undefined) throw new Error('Customer session revocation failed.');
  }

  async recover(request: components['schemas']['CustomerRecoveryRequest']): Promise<void> {
    const { data, error } = await this.client.POST('/auth/customer/recovery', { body: request });
    successful(data, error, 'Customer recovery request');
  }

  async memberships(accessToken: string, cursor?: string): Promise<MembershipList> {
    const { data, error } = await this.client.GET('/me/memberships', {
      params: { query: cursor ? { cursor } : {} },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer memberships');
  }

  async merchants(
    accessToken: string,
    query: string,
    cursor?: string,
  ): Promise<CustomerMerchantList> {
    const { data, error } = await this.client.GET('/me/merchants', {
      params: { query: { query, limit: 50, ...(cursor ? { cursor } : {}) } },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer merchant discovery');
  }

  async publicDirectory(tenantId: string) {
    const { data, error } = await this.client.POST('/public/directory/search', {
      body: { tenantId, limit: 50, query: '', city: '' },
    });
    return successful(data, error, 'Public merchant discovery');
  }

  async join(accessToken: string, tenantId: string) {
    const { data, error } = await this.client.POST('/tenants/{tenantId}/memberships', {
      params: { path: { tenantId } },
      body: {},
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer membership join');
  }

  async issueQrToken(accessToken: string): Promise<CustomerQrToken> {
    const { data, error } = await this.client.POST('/me/qr-tokens', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer QR token');
  }

  async rewards(accessToken: string, membershipId: string): Promise<CustomerRewardList> {
    const { data, error } = await this.client.GET('/me/memberships/{membershipId}/rewards', {
      params: { path: { membershipId } },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer reward catalogue');
  }

  async loyalty(
    accessToken: string,
    membershipId: string,
    cursor?: string,
  ): Promise<CustomerLoyalty> {
    const { data, error } = await this.client.GET('/me/memberships/{membershipId}/loyalty', {
      params: { path: { membershipId }, query: cursor ? { cursor } : {} },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer loyalty');
  }

  async challenges(accessToken: string, membershipId: string): Promise<CustomerChallenges> {
    const { data, error } = await this.client.GET('/me/memberships/{membershipId}/challenges', {
      params: { path: { membershipId } },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer challenges');
  }

  async streaks(accessToken: string, membershipId: string): Promise<CustomerStreaks> {
    const { data, error } = await this.client.GET('/me/memberships/{membershipId}/streaks', {
      params: { path: { membershipId } },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer streaks');
  }

  async rewardGrants(
    accessToken: string,
    membershipId: string,
    cursor?: string,
  ): Promise<CustomerRewardGrantList> {
    const { data, error } = await this.client.GET('/me/memberships/{membershipId}/reward-grants', {
      params: { path: { membershipId }, query: cursor ? { cursor } : {} },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer reward grants');
  }

  async reserve(
    accessToken: string,
    membershipId: string,
    request: components['schemas']['CreateRedemptionRequest'],
    idempotencyKey: string,
  ): Promise<CustomerRedemption> {
    const { data, error } = await this.client.POST('/me/memberships/{membershipId}/redemptions', {
      params: { path: { membershipId }, header: { 'Idempotency-Key': idempotencyKey } },
      body: request,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Reward reservation');
  }

  async redemptions(
    accessToken: string,
    membershipId: string,
    cursor?: string,
  ): Promise<CustomerRedemptionList> {
    const { data, error } = await this.client.GET('/me/memberships/{membershipId}/redemptions', {
      params: { path: { membershipId }, query: cursor ? { cursor } : {} },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer redemptions');
  }

  async cancelRedemption(
    accessToken: string,
    membershipId: string,
    redemptionId: string,
    idempotencyKey: string,
  ): Promise<CustomerRedemption> {
    const { data, error } = await this.client.POST(
      '/me/memberships/{membershipId}/redemptions/{redemptionId}/cancellation',
      {
        params: {
          path: { membershipId, redemptionId },
          header: { 'Idempotency-Key': idempotencyKey },
        },
        headers: { authorization: `Bearer ${accessToken}` },
      },
    );
    return successful(data, error, 'Redemption cancellation');
  }

  async consentPolicies(accessToken: string): Promise<ConsentPolicyList> {
    const { data, error } = await this.client.GET('/me/consent-policies', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer consent policies');
  }

  async consents(accessToken: string, membershipId: string): Promise<CurrentConsentList> {
    const { data, error } = await this.client.GET('/me/memberships/{membershipId}/consents', {
      params: { path: { membershipId } },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer consents');
  }

  async recordConsent(
    accessToken: string,
    membershipId: string,
    decision: 'GRANTED' | 'DENIED',
    policyVersion: string,
  ): Promise<CurrentConsent> {
    const { data, error } = await this.client.PUT(
      '/me/memberships/{membershipId}/consents/{channel}',
      {
        params: { path: { membershipId, channel: 'EMAIL' } },
        body: { decision, policyVersion },
        headers: { authorization: `Bearer ${accessToken}` },
      },
    );
    return successful(data, error, 'Customer consent decision');
  }

  async requestExport(accessToken: string): Promise<CustomerExportGrant> {
    const { data, error } = await this.client.POST('/me/exports', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer export request');
  }

  async downloadExport(accessToken: string, exportId: string): Promise<CustomerDataExport> {
    const { data, error } = await this.client.GET('/me/exports/{exportId}', {
      params: { path: { exportId } },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer export download');
  }

  async closeAccount(accessToken: string): Promise<void> {
    const { data, error } = await this.client.POST('/me/closure', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    successful(data, error, 'Customer closure');
  }

  async eraseAccount(accessToken: string): Promise<void> {
    const { data, error } = await this.client.POST('/me/erasure', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    successful(data, error, 'Customer erasure');
  }
}
