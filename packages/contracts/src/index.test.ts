import { describe, expect, it } from 'vitest';
import { parseDomainEvent } from './index';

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
