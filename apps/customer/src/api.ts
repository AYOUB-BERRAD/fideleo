import {
  createFideleoApiClient,
  type components,
  type FideleoApiClient,
} from '@fideleo/api-client';

export type CustomerAuthentication = components['schemas']['CustomerAuthentication'];
export type CustomerSession = components['schemas']['CustomerSession'];
export type MembershipList = components['schemas']['MembershipList'];
export type CustomerRewardList = components['schemas']['CustomerRewardList'];
export type CustomerRewardGrantList = components['schemas']['CustomerRewardGrantList'];
export type CustomerRedemption = components['schemas']['CustomerRedemption'];
export type CustomerRedemptionList = components['schemas']['CustomerRedemptionList'];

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
  if (error !== undefined || data === undefined) throw new Error(`${operation} failed.`);
  return data;
}

export class GeneratedCustomerApi implements CustomerApi {
  private readonly client: FideleoApiClient;

  constructor(baseUrl: string) {
    this.client = createFideleoApiClient({ baseUrl });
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

  async memberships(accessToken: string): Promise<MembershipList> {
    const { data, error } = await this.client.GET('/me/memberships', {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer memberships');
  }

  async rewards(accessToken: string, membershipId: string): Promise<CustomerRewardList> {
    const { data, error } = await this.client.GET('/me/memberships/{membershipId}/rewards', {
      params: { path: { membershipId } },
      headers: { authorization: `Bearer ${accessToken}` },
    });
    return successful(data, error, 'Customer reward catalogue');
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
}
