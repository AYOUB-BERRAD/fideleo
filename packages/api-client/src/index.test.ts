import { describe, expect, it } from 'vitest';
import { createFideleoApiClient, type components } from './index';

describe('generated Fideleo API client', () => {
  it('retains the engagement simulation request shape instead of collapsing to unknown', () => {
    const request: components['schemas']['EngagementSimulationRequest'] = {
      tier: { qualifyingUnits: '42' },
    };
    const shapeIsKnown: unknown extends components['schemas']['EngagementSimulationRequest']
      ? false
      : true = true;

    expect(request.tier?.qualifyingUnits).toBe('42');
    expect(shapeIsKnown).toBe(true);
  });

  it('executes a typed operation from the canonical OpenAPI paths', async () => {
    const liveness: components['schemas']['Liveness'] = {
      service: 'fideleo-api',
      stage: 'scaffold',
      status: 'ok',
    };
    const requests: string[] = [];
    const client = createFideleoApiClient({
      baseUrl: 'https://api.example.test/v1',
      fetch: async (request) => {
        requests.push(request.url);
        return new Response(JSON.stringify(liveness), {
          headers: { 'content-type': 'application/json' },
          status: 200,
        });
      },
    });

    const { data, error, response } = await client.GET('/health/live');

    expect(error).toBeUndefined();
    expect(response.status).toBe(200);
    expect(data).toEqual(liveness);
    expect(requests).toEqual(['https://api.example.test/v1/health/live']);
  });

  it('exposes typed Customer Membership join and /me list operations', async () => {
    const membership: components['schemas']['Membership'] = {
      membershipId: '6f80b492-298b-4b27-9179-47ed41389b30',
      tenantId: '3623af8c-703c-4ab7-a769-81e7e4d92140',
      status: 'ACTIVE',
      createdAt: '2026-09-15T10:00:00.000Z',
      updatedAt: '2026-09-15T10:00:00.000Z',
      suspendedAt: null,
      closedAt: null,
      reactivatedAt: null,
    };
    const client = createFideleoApiClient({
      baseUrl: 'https://api.example.test/v1',
      fetch: async (request) =>
        new Response(
          JSON.stringify(
            request.url.includes('/me/memberships')
              ? { items: [membership], nextCursor: null }
              : membership,
          ),
          { headers: { 'content-type': 'application/json' }, status: 200 },
        ),
    });

    const joined = await client.POST('/tenants/{tenantId}/memberships', {
      params: { path: { tenantId: membership.tenantId } },
      body: {},
    });
    const listed = await client.GET('/me/memberships', { params: { query: { limit: 25 } } });

    expect(joined.data).toEqual(membership);
    expect(listed.data?.items).toEqual([membership]);
  });

  it('exposes typed Customer policy, consent read and append-only decision operations', async () => {
    const membershipId = '6f80b492-298b-4b27-9179-47ed41389b30';
    const current: components['schemas']['CurrentConsent'] = {
      channel: 'EMAIL',
      decision: 'DENIED',
      policyVersion: 'email-marketing-v1',
      recordedAt: '2026-09-15T10:00:00.000Z',
    };
    const methods: string[] = [];
    const client = createFideleoApiClient({
      baseUrl: 'https://api.example.test/v1',
      fetch: async (request) => {
        methods.push(request.method);
        return new Response(
          JSON.stringify(
            request.url.endsWith('/me/consent-policies')
              ? {
                  items: [
                    {
                      channel: 'EMAIL',
                      version: 'email-marketing-v1',
                      text: 'Texte serveur',
                    },
                  ],
                }
              : request.method === 'GET'
                ? { items: [current] }
                : current,
          ),
          { headers: { 'content-type': 'application/json' }, status: 200 },
        );
      },
    });

    const recorded = await client.PUT('/me/memberships/{membershipId}/consents/{channel}', {
      params: { path: { membershipId, channel: 'EMAIL' } },
      body: { decision: 'DENIED', policyVersion: 'email-marketing-v1' },
    });
    const listed = await client.GET('/me/memberships/{membershipId}/consents', {
      params: { path: { membershipId } },
    });
    const policies = await client.GET('/me/consent-policies');

    expect(recorded.data).toEqual(current);
    expect(listed.data?.items).toEqual([current]);
    expect(policies.data?.items[0]?.version).toBe('email-marketing-v1');
    expect(methods).toEqual(['PUT', 'GET', 'GET']);
  });

  it('exposes typed Customer QR issuance and Staff resolution operations', async () => {
    const tenantId = '3623af8c-703c-4ab7-a769-81e7e4d92140';
    const storeId = '18a57075-5e7a-4d50-8f68-233f840fd608';
    const qrValue = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012345';
    const resolution: components['schemas']['BusinessQrResolution'] = {
      resolutionId: '6f80b492-298b-4b27-9179-47ed41389b30',
      status: 'MEMBERSHIP_REQUIRED',
      expiresAt: '2026-09-15T10:03:00.000Z',
    };
    const client = createFideleoApiClient({
      baseUrl: 'https://api.example.test/v1',
      fetch: async (request) =>
        new Response(
          JSON.stringify(
            request.url.endsWith('/me/qr-tokens')
              ? { token: qrValue, expiresAt: '2026-09-15T10:01:00.000Z' }
              : resolution,
          ),
          { headers: { 'content-type': 'application/json' }, status: 200 },
        ),
    });

    const issued = await client.POST('/me/qr-tokens');
    const resolved = await client.POST('/business/qr-resolutions', {
      body: { token: qrValue, tenantId, storeId },
    });

    expect(issued.data?.token).toBe(qrValue);
    expect(resolved.data).toEqual(resolution);
  });
});
