import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PosEventV1 } from '@fideleo/domain';
import {
  createPosWebhookSignature,
  ReceivePosWebhook,
  type ActivePosConnection,
  type PosInboxReceiver,
  type PosIngressQuota,
  type PosWebhookError,
  type PosWebhookSecretResolver,
} from './pos-webhook';

const now = new Date('2026-09-24T12:00:00.000Z');
const timestamp = String(Math.floor(now.getTime() / 1_000));
const primary = Buffer.alloc(32, 0x11);
const secondary = Buffer.alloc(32, 0x22);
const connection: ActivePosConnection = {
  connectionId: '00000000-0000-4000-8000-000000000056',
  tenantId: '00000000-0000-4000-8000-000000000001',
  primarySecretRef: 'POS_WEBHOOK_SECRET_TEST_PRIMARY',
  secondarySecretRef: 'POS_WEBHOOK_SECRET_TEST_SECONDARY',
  secondarySecretValidUntil: new Date('2026-09-24T12:05:00.000Z'),
};
const event: PosEventV1 = {
  schemaVersion: 1,
  eventId: 'test-event-001',
  type: 'SaleObserved',
  externalStoreRef: 'test-store-001',
  occurredAt: '2026-09-24T11:59:00Z',
  payload: {
    saleRef: 'test-sale-001',
    amountMinor: '9007199254740993',
    currency: 'MAD',
  },
};
const compactBody = Buffer.from(JSON.stringify(event));

function dependencies(
  overrides: {
    activeConnection?: ActivePosConnection | null;
    secretResolver?: PosWebhookSecretResolver;
    quota?: PosIngressQuota;
    inbox?: PosInboxReceiver;
    bodyLimitBytes?: number;
    toleranceSeconds?: number;
  } = {},
) {
  const received: Parameters<PosInboxReceiver['receive']>[0][] = [];
  const inbox: PosInboxReceiver = overrides.inbox ?? {
    receive: async (input) => {
      received.push(input);
      return { inboxId: input.inboxId, outcome: 'RECEIVED' };
    },
  };
  const receiver = new ReceivePosWebhook(
    {
      resolveActive: async () =>
        overrides.activeConnection === undefined ? connection : overrides.activeConnection,
    },
    overrides.secretResolver ?? {
      resolve: async (reference) => (reference.endsWith('SECONDARY') ? secondary : primary),
    },
    overrides.quota ?? { consume: async () => ({ outcome: 'ALLOWED' }) },
    inbox,
    {
      bodyLimitBytes: overrides.bodyLimitBytes ?? 65_536,
      timestampToleranceSeconds: overrides.toleranceSeconds ?? 300,
      rateLimitPerMinute: 120,
      now: () => now,
      createId: (() => {
        let counter = 0;
        return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
      })(),
      parseEvent: (value) => value as PosEventV1,
    },
  );
  return { receiver, received };
}

function command(body = compactBody, secret = primary, timestampValue = timestamp) {
  return {
    connectionId: connection.connectionId,
    timestampHeader: timestampValue,
    signatureHeader: createPosWebhookSignature(secret, timestampValue, body),
    rawBody: body,
  };
}

async function expectCode(promise: Promise<unknown>, code: PosWebhookError['code']) {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('ReceivePosWebhook', () => {
  it('authenticates exact raw bytes and persists their SHA-256 only after validation', async () => {
    const { receiver, received } = dependencies();
    await expect(receiver.execute(command())).resolves.toMatchObject({ status: 'RECEIVED' });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      tenantId: connection.tenantId,
      connectionId: connection.connectionId,
      event,
      payloadHash: createHash('sha256').update(compactBody).digest('hex'),
    });
  });

  it('rejects semantically equal JSON when the signature belongs to different bytes', async () => {
    const formattedBody = Buffer.from(JSON.stringify(event, null, 2));
    const { receiver, received } = dependencies();
    await expectCode(
      receiver.execute({ ...command(compactBody), rawBody: formattedBody }),
      'POS_WEBHOOK_UNAUTHORIZED',
    );
    expect(received).toHaveLength(0);
  });

  it('binds the timestamp into the HMAC and enforces the inclusive 300 second window', async () => {
    const { receiver } = dependencies();
    await expectCode(
      receiver.execute({ ...command(), timestampHeader: String(Number(timestamp) + 1) }),
      'POS_WEBHOOK_UNAUTHORIZED',
    );
    await expect(
      receiver.execute(command(compactBody, primary, String(Number(timestamp) - 300))),
    ).resolves.toMatchObject({ status: 'RECEIVED' });
    await expectCode(
      receiver.execute(command(compactBody, primary, String(Number(timestamp) - 301))),
      'POS_WEBHOOK_UNAUTHORIZED',
    );
    await expectCode(
      receiver.execute(command(compactBody, primary, String(Number(timestamp) + 301))),
      'POS_WEBHOOK_UNAUTHORIZED',
    );
  });

  it('accepts primary and unexpired secondary secrets and rejects an expired secondary', async () => {
    await expect(
      dependencies().receiver.execute(command(compactBody, primary)),
    ).resolves.toBeTruthy();
    await expect(
      dependencies().receiver.execute(command(compactBody, secondary)),
    ).resolves.toBeTruthy();
    const expired = { ...connection, secondarySecretValidUntil: now };
    await expectCode(
      dependencies({ activeConnection: expired }).receiver.execute(command(compactBody, secondary)),
      'POS_WEBHOOK_UNAUTHORIZED',
    );
  });

  it('fails closed when secret material is absent, malformed or too short', async () => {
    await expectCode(
      dependencies({
        secretResolver: { resolve: async () => Promise.reject(new Error('absent')) },
      }).receiver.execute(command()),
      'POS_WEBHOOK_CONFIGURATION_UNAVAILABLE',
    );
    await expectCode(
      dependencies({ secretResolver: { resolve: async () => Buffer.alloc(16) } }).receiver.execute(
        command(),
      ),
      'POS_WEBHOOK_CONFIGURATION_UNAVAILABLE',
    );
  });

  it('rejects oversized bodies before connection lookup or persistence', async () => {
    let lookedUp = false;
    const receiver = new ReceivePosWebhook(
      { resolveActive: async () => ((lookedUp = true), connection) },
      { resolve: async () => primary },
      { consume: async () => ({ outcome: 'ALLOWED' }) },
      { receive: async () => ({ inboxId: 'never', outcome: 'RECEIVED' }) },
      {
        bodyLimitBytes: 10,
        timestampToleranceSeconds: 300,
        rateLimitPerMinute: 120,
        parseEvent: (value) => value as PosEventV1,
      },
    );
    await expectCode(receiver.execute(command()), 'POS_WEBHOOK_PAYLOAD_TOO_LARGE');
    expect(lookedUp).toBe(false);
  });

  it('applies quota only after authentication and returns its retry boundary', async () => {
    const { receiver, received } = dependencies({
      quota: { consume: async () => ({ outcome: 'RATE_LIMITED', retryAfterSeconds: 17 }) },
    });
    await expect(receiver.execute(command())).rejects.toMatchObject({
      code: 'POS_WEBHOOK_RATE_LIMITED',
      retryAfterSeconds: 17,
    });
    expect(received).toHaveLength(0);
  });

  it('rejects malformed JSON and invalid contracts after authentication without inbox writes', async () => {
    const malformed = Buffer.from('{');
    const parsed = dependencies();
    await expectCode(parsed.receiver.execute(command(malformed, primary)), 'POS_EVENT_INVALID');
    expect(parsed.received).toHaveLength(0);

    const rejecting = new ReceivePosWebhook(
      { resolveActive: async () => connection },
      { resolve: async () => primary },
      { consume: async () => ({ outcome: 'ALLOWED' }) },
      { receive: async () => ({ inboxId: 'never', outcome: 'RECEIVED' }) },
      {
        bodyLimitBytes: 65_536,
        timestampToleranceSeconds: 300,
        rateLimitPerMinute: 120,
        now: () => now,
        parseEvent: () => {
          throw new Error('invalid contract');
        },
      },
    );
    await expectCode(rejecting.execute(command()), 'POS_EVENT_INVALID');
  });

  it('maps a connection suspended during quota or commit back to generic unauthorized', async () => {
    await expectCode(
      dependencies({
        quota: { consume: async () => ({ outcome: 'UNAUTHORIZED' }) },
      }).receiver.execute(command()),
      'POS_WEBHOOK_UNAUTHORIZED',
    );
    await expectCode(
      dependencies({
        inbox: {
          receive: async (input) => ({ inboxId: input.inboxId, outcome: 'UNAUTHORIZED' }),
        },
      }).receiver.execute(command()),
      'POS_WEBHOOK_UNAUTHORIZED',
    );
  });
});
