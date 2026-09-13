import { describe, expect, it } from 'vitest';
import {
  parseCreateStoreRequest,
  parseCreateTenantRequest,
  parseDomainEvent,
  parseUpdateStoreRequest,
} from './index';

const envelope = {
  eventId: '318d3f88-9349-4d8e-aee4-d1514c1431e8',
  type: 'TechnicalProbeCompleted',
  schemaVersion: 1,
  tenantId: null,
  aggregateType: 'technical-probe',
  aggregateId: '5f6a3fc7-1ac3-4b2b-a8ca-3114378f48c8',
  aggregateVersion: '1',
  occurredAt: '2026-09-13T12:00:00Z',
  recordedAt: '2026-09-13T12:00:01Z',
  correlationId: '16abaf83-7a7f-4f1e-a0c4-a09647360eca',
  causationId: null,
  actorRef: 'system:l0-test',
  payload: {},
};

describe('parseDomainEvent', () => {
  it('accepts a versioned envelope', () => {
    expect(parseDomainEvent(envelope)).toEqual(envelope);
  });

  it('rejects an unversioned event', () => {
    expect(() => parseDomainEvent({ ...envelope, schemaVersion: 0 })).toThrow();
  });

  it('rejects an unsafe bigint representation', () => {
    expect(() => parseDomainEvent({ ...envelope, aggregateVersion: 1 })).toThrow();
  });
});

describe('parseCreateTenantRequest', () => {
  const request = {
    name: 'Maison Délice',
    slug: 'maison-delice',
    locale: 'fr-FR',
    brandConfiguration: { primaryColor: '#1a2b3c', logoUrl: 'https://cdn.example/logo.png' },
  };

  it('validates and normalizes the strictly typed brand payload', () => {
    expect(parseCreateTenantRequest(request).brandConfiguration.primaryColor).toBe('#1A2B3C');
  });

  it('rejects unknown fields and unsafe logo URLs', () => {
    expect(() => parseCreateTenantRequest({ ...request, unexpected: true })).toThrow();
    expect(() =>
      parseCreateTenantRequest({
        ...request,
        brandConfiguration: { primaryColor: '#1A2B3C', logoUrl: 'http://example.com/logo.png' },
      }),
    ).toThrow();
  });
});

const hours = {
  monday: [{ opensAt: '09:00', closesAt: '18:00' }],
  tuesday: [{ opensAt: '09:00', closesAt: '18:00' }],
  wednesday: [{ opensAt: '09:00', closesAt: '18:00' }],
  thursday: [{ opensAt: '09:00', closesAt: '18:00' }],
  friday: [{ opensAt: '09:00', closesAt: '18:00' }],
  saturday: [],
  sunday: [],
};

describe('store request contracts', () => {
  const request = {
    name: 'Boutique Centre',
    code: 'centre',
    timezone: 'Africa/Nouakchott',
    hours,
  };

  it('accepts structured hours and defaults to tenant brand inheritance', () => {
    expect(parseCreateStoreRequest(request)).toMatchObject({
      timezone: 'Africa/Nouakchott',
      brandConfiguration: null,
    });
    expect(
      parseCreateStoreRequest({
        ...request,
        brandConfiguration: { primaryColor: '#abcdef' },
      }).brandConfiguration,
    ).toEqual({ primaryColor: '#ABCDEF' });
  });

  it('rejects invalid timezones, overlapping hours, and unknown fields', () => {
    expect(() => parseCreateStoreRequest({ ...request, timezone: 'Mars/Olympus' })).toThrow();
    expect(() =>
      parseCreateStoreRequest({
        ...request,
        hours: {
          ...hours,
          monday: [
            { opensAt: '09:00', closesAt: '12:00' },
            { opensAt: '11:00', closesAt: '14:00' },
          ],
        },
      }),
    ).toThrow();
    expect(() => parseCreateStoreRequest({ ...request, secret: true })).toThrow();
  });

  it('accepts explicit override removal and rejects empty or unknown updates', () => {
    expect(parseUpdateStoreRequest({ brandConfiguration: null })).toEqual({
      brandConfiguration: null,
    });
    expect(() => parseUpdateStoreRequest({})).toThrow();
    expect(() => parseUpdateStoreRequest({ managerRole: 'CASHIER' })).toThrow();
  });
});
