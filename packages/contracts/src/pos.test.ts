import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { domainEventRegistry } from './index';
import {
  parsePosEventV1,
  posEventTypesV1,
  posWebhookAcceptedResponseSchema,
  type PosEventV1,
  saleObservedV1Schema,
} from './pos';

async function fixture(name: string): Promise<unknown> {
  return JSON.parse(
    await readFile(new URL(`../fixtures/pos/v1/${name}.json`, import.meta.url), 'utf8'),
  ) as unknown;
}

function collectKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(collectKeys);
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => [key, ...collectKeys(child)]);
}

describe('POS inbound contract V1', () => {
  it('accepts only the three durable ingress outcomes', () => {
    for (const status of ['RECEIVED', 'DUPLICATE', 'QUARANTINED']) {
      expect(
        posWebhookAcceptedResponseSchema.parse({
          inboxId: '00000000-0000-4000-8000-000000000056',
          status,
        }),
      ).toMatchObject({ status });
    }
    expect(() =>
      posWebhookAcceptedResponseSchema.parse({
        inboxId: '00000000-0000-4000-8000-000000000056',
        status: 'PROCESSED',
      }),
    ).toThrow();
  });

  it('parses the three exact observation types and rejects unknown operations', async () => {
    const events = await Promise.all(
      ['sale', 'visit', 'sale-reversed'].map(async (name) => parsePosEventV1(await fixture(name))),
    );
    expect(events.map(({ type }) => type)).toEqual(posEventTypesV1);
    expect(() => parsePosEventV1({ ...events[0], type: 'PaymentCaptured' })).toThrow();
  });

  it('requires schemaVersion 1 without fallback', async () => {
    const sale = (await fixture('sale')) as Record<string, unknown>;
    expect(() => parsePosEventV1({ ...sale, schemaVersion: 2 })).toThrow();
    const unversioned = { ...sale };
    delete unversioned.schemaVersion;
    expect(() => parsePosEventV1(unversioned)).toThrow();
  });

  it('rejects unknown fields at envelope and payload level, including payment data', async () => {
    const sale = (await fixture('sale')) as Record<string, unknown>;
    expect(() => parsePosEventV1({ ...sale, unexpected: true })).toThrow();
    expect(() =>
      parsePosEventV1({
        ...sale,
        payload: { ...(sale.payload as object), cardNumber: '4111111111111111' },
      }),
    ).toThrow();
  });

  it.each(['1', '9007199254740993', '9223372036854775807'])(
    'preserves valid lossless amount %s',
    async (amountMinor) => {
      const sale = (await fixture('sale')) as Record<string, unknown>;
      expect(
        saleObservedV1Schema.parse({
          ...sale,
          payload: { ...(sale.payload as object), amountMinor },
        }).payload.amountMinor,
      ).toBe(amountMinor);
    },
  );

  it.each(['0', '-1', '1.5', 1, '9223372036854775808'])(
    'rejects invalid or out-of-range amount %s',
    async (amountMinor) => {
      const sale = (await fixture('sale')) as Record<string, unknown>;
      expect(() =>
        saleObservedV1Schema.parse({
          ...sale,
          payload: { ...(sale.payload as object), amountMinor },
        }),
      ).toThrow();
    },
  );

  it('normalizes recognized currencies and rejects malformed or unknown values', async () => {
    const sale = (await fixture('sale')) as Record<string, unknown>;
    expect(
      saleObservedV1Schema.parse({
        ...sale,
        payload: { ...(sale.payload as object), currency: 'eur' },
      }).payload.currency,
    ).toBe('EUR');
    for (const currency of ['', 'EU', 'ZZZ']) {
      expect(() =>
        saleObservedV1Schema.parse({
          ...sale,
          payload: { ...(sale.payload as object), currency },
        }),
      ).toThrow();
    }
  });

  it('accepts UTC and explicit offsets, and rejects invalid timestamps', async () => {
    const visit = (await fixture('visit')) as Record<string, unknown>;
    expect(parsePosEventV1(visit).occurredAt).toBe('2026-09-24T10:05:00+00:00');
    expect(() => parsePosEventV1({ ...visit, occurredAt: '2026-09-24 10:05:00' })).toThrow();
  });

  it('enforces bounded opaque references without interpreting member identity', async () => {
    const sale = (await fixture('sale')) as Record<string, unknown>;
    for (const eventId of ['', ' outer-space ', 'line\nbreak', 'x'.repeat(201)]) {
      expect(() => parsePosEventV1({ ...sale, eventId })).toThrow();
    }
    const payload = { ...(sale.payload as Record<string, unknown>) };
    delete payload.externalMemberRef;
    expect(parsePosEventV1({ ...sale, payload }).payload).not.toHaveProperty('externalMemberRef');
  });

  it('keeps bigint JSON round trips lossless and permits orphan reversals', async () => {
    const bigintSale = parsePosEventV1(await fixture('bigint-sale'));
    expect(parsePosEventV1(JSON.parse(JSON.stringify(bigintSale))).payload).toMatchObject({
      amountMinor: '9007199254740993',
    });
    const orphan = parsePosEventV1({
      ...((await fixture('sale-reversed')) as object),
      payload: {
        ...((await fixture('sale-reversed')) as { payload: object }).payload,
        originalSaleRef: 'sim-sale-unknown',
      },
    });
    expect(orphan.type).toBe('SaleReversed');
  });

  it('keeps fixtures free of payment operations, sensitive payment fields and real providers', async () => {
    const values = await Promise.all(
      [
        'sale',
        'visit',
        'sale-reversed',
        'bigint-sale',
        'duplicate-sale',
        'out-of-order',
        'partial-reversal',
      ].map(fixture),
    );
    const forbiddenFields = new Set([
      'authorizationCode',
      'bankAccount',
      'cardNumber',
      'cashAmount',
      'cvv',
      'pan',
      'paymentMethod',
      'paymentToken',
      'settlementId',
    ]);
    expect(collectKeys(values).filter((key) => forbiddenFields.has(key))).toEqual([]);
    expect(JSON.stringify(values)).not.toMatch(
      /PaymentAuthorized|PaymentCaptured|PaymentSettled|RefundExecuted|WalletDebited/iu,
    );
    expect(JSON.stringify(values)).not.toMatch(
      /Square|Lightspeed|MICROS|Toast|Shopify|SumUp|Clover/iu,
    );
  });

  it('parses every event in duplicate, out-of-order and partial-reversal fixture sets', async () => {
    for (const name of ['duplicate-sale', 'out-of-order', 'partial-reversal']) {
      const events = (await fixture(name)) as unknown[];
      expect(events.map(parsePosEventV1)).toHaveLength(2);
    }
  });

  it('keeps inbound POS observations outside the internal domain event registry', () => {
    expect(Object.keys(domainEventRegistry)).not.toEqual(
      expect.arrayContaining([...posEventTypesV1]),
    );
  });
});

const _contractTypeProof: PosEventV1['type'][] = [...posEventTypesV1];
void _contractTypeProof;
