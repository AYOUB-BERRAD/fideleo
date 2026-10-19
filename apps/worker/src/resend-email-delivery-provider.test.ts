import { describe, expect, it } from 'vitest';
import type { EmailDeliveryCommand } from '@fideleo/domain';
import {
  ResendEmailDeliveryProvider,
  type ResendEmailMessage,
  type ResendProviderIdentity,
  type ResendProviderIdentityStore,
  type ResendSendRequest,
  type ResendTransport,
  type ResendTransportResponse,
} from './resend-email-delivery-provider';

const command: EmailDeliveryCommand = {
  attemptId: 'attempt-internal',
  providerKey: 'email:tenant:campaign:1:membership',
  tenantId: 'tenant-internal',
  campaignId: 'campaign-internal',
  campaignVersion: 1,
  membershipId: 'membership-internal',
};
const externalKey = '11111111-1111-4111-8111-111111111111';
const message: ResendEmailMessage = {
  from: 'sender@example.test',
  to: 'recipient@example.test',
  subject: 'Synthetic campaign',
  text: 'Synthetic body. Unsubscribe: https://unsubscribe.example.test/u/opaque',
  html: '<p>Synthetic body.</p><a href="https://unsubscribe.example.test/u/opaque">Unsubscribe</a>',
  unsubscribeUrl: 'https://unsubscribe.example.test/u/opaque',
};

class MemoryIdentityStore implements ResendProviderIdentityStore {
  identity: ResendProviderIdentity | null = {
    idempotencyKey: externalKey,
    providerReference: null,
  };
  failReference = false;
  findError: Error | null = null;
  prepareCount = 0;
  fingerprint: string | null = null;

  async prepare() {
    this.prepareCount++;
    if (!this.identity) throw new Error('synthetic missing identity');
    return this.identity;
  }
  async find() {
    if (this.findError) throw this.findError;
    return this.identity;
  }
  async bindPayload(_command: EmailDeliveryCommand, fingerprint: string) {
    if (this.fingerprint && this.fingerprint !== fingerprint) return false;
    this.fingerprint = fingerprint;
    return true;
  }
  async recordProviderReference(_command: EmailDeliveryCommand, reference: string) {
    if (this.failReference) throw new Error('synthetic persistence failure');
    if (!this.identity) throw new Error('synthetic missing identity');
    this.identity = { ...this.identity, providerReference: reference };
  }
}

class FakeResendTransport implements ResendTransport {
  requests: ResendSendRequest[] = [];
  lookupReferences: string[] = [];
  sendResponse: ResendTransportResponse = { status: 200, body: { id: 'resend-email-id' } };
  lookupResponse: ResendTransportResponse = {
    status: 200,
    body: { id: 'resend-email-id', last_event: 'delivered' },
  };
  sendError: Error | null = null;
  lookupError: Error | null = null;

  async send(request: ResendSendRequest) {
    this.requests.push(request);
    if (this.sendError) throw this.sendError;
    return this.sendResponse;
  }
  async lookup(providerReference: string) {
    this.lookupReferences.push(providerReference);
    if (this.lookupError) throw this.lookupError;
    return this.lookupResponse;
  }
}

const source = { resolve: async () => message };

describe('offline Resend email delivery provider', () => {
  it('sends one deterministic payload with an opaque UUID and required unsubscribe headers', async () => {
    const identities = new MemoryIdentityStore();
    const transport = new FakeResendTransport();
    const provider = new ResendEmailDeliveryProvider(identities, source, transport);

    await expect(provider.send(command)).resolves.toEqual({
      outcome: 'OBSERVED',
      status: 'ACCEPTED',
      providerReference: 'resend-email-id',
    });
    expect(transport.requests).toEqual([
      {
        idempotencyKey: externalKey,
        payload: {
          from: message.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
          headers: {
            'List-Unsubscribe': `<${message.unsubscribeUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        },
      },
    ]);
    const serialized = JSON.stringify(transport.requests);
    expect(serialized).not.toContain(command.providerKey);
    expect(serialized).not.toContain(command.tenantId);
    expect(serialized).not.toContain(command.membershipId);

    await expect(provider.send(command)).resolves.toMatchObject({
      outcome: 'OBSERVED',
      providerReference: 'resend-email-id',
    });
    expect(transport.requests).toHaveLength(1);
  });

  it.each([
    [409, { name: 'invalid_idempotent_request' }, 'REJECTED', 'RESEND_PAYLOAD_MISMATCH', false],
    [
      409,
      { name: 'concurrent_idempotent_requests' },
      'UNKNOWN',
      'RESEND_CONCURRENT_IDEMPOTENCY',
      undefined,
    ],
    [429, {}, 'REJECTED', 'RESEND_RATE_LIMITED', true],
    [400, {}, 'REJECTED', 'RESEND_REQUEST_REJECTED', false],
    [401, {}, 'REJECTED', 'RESEND_REQUEST_REJECTED', false],
    [403, {}, 'REJECTED', 'RESEND_REQUEST_REJECTED', false],
    [500, {}, 'UNKNOWN', 'RESEND_PROVIDER_AMBIGUOUS', undefined],
  ] as const)(
    'maps HTTP %s without a blind resend',
    async (status, body, outcome, code, retryable) => {
      const identities = new MemoryIdentityStore();
      const transport = new FakeResendTransport();
      transport.sendResponse = { status, body };
      const provider = new ResendEmailDeliveryProvider(identities, source, transport);
      await expect(provider.send(command)).resolves.toEqual({
        outcome,
        code,
        ...(retryable === undefined ? {} : { retryable }),
      });
      expect(transport.requests).toHaveLength(1);
    },
  );

  it('keeps network loss and lost reference persistence UNKNOWN without another send', async () => {
    const networkTransport = new FakeResendTransport();
    networkTransport.sendError = new Error('synthetic timeout after possible acceptance');
    const networkProvider = new ResendEmailDeliveryProvider(
      new MemoryIdentityStore(),
      source,
      networkTransport,
    );
    await expect(networkProvider.send(command)).resolves.toEqual({
      outcome: 'UNKNOWN',
      code: 'RESEND_TRANSPORT_AMBIGUOUS',
    });

    const identities = new MemoryIdentityStore();
    identities.failReference = true;
    const acceptedTransport = new FakeResendTransport();
    const acceptedProvider = new ResendEmailDeliveryProvider(identities, source, acceptedTransport);
    await expect(acceptedProvider.send(command)).resolves.toEqual({
      outcome: 'UNKNOWN',
      code: 'RESEND_REFERENCE_PERSIST_FAILED',
    });
    await expect(acceptedProvider.lookup(command)).resolves.toEqual({
      outcome: 'UNKNOWN',
      code: 'RESEND_REFERENCE_UNKNOWN',
    });
    expect(acceptedTransport.requests).toHaveLength(1);
  });

  it('fails closed before transport for invalid identity or message fields', async () => {
    const invalidIdentity = new MemoryIdentityStore();
    invalidIdentity.identity!.idempotencyKey = command.providerKey;
    const transport = new FakeResendTransport();
    await expect(
      new ResendEmailDeliveryProvider(invalidIdentity, source, transport).send(command),
    ).resolves.toEqual({
      outcome: 'REJECTED',
      retryable: false,
      code: 'RESEND_IDEMPOTENCY_KEY_INVALID',
    });

    const invalidSource = {
      resolve: async () => ({ ...message, subject: 'bad\r\nBcc: leak@example.test' }),
    };
    await expect(
      new ResendEmailDeliveryProvider(new MemoryIdentityStore(), invalidSource, transport).send(
        command,
      ),
    ).resolves.toEqual({
      outcome: 'REJECTED',
      retryable: false,
      code: 'RESEND_MESSAGE_INVALID',
    });
    expect(transport.requests).toHaveLength(0);
  });

  it('refuses to reuse the stable idempotency key with a changed payload', async () => {
    const identities = new MemoryIdentityStore();
    const firstTransport = new FakeResendTransport();
    firstTransport.sendResponse = { status: 429, body: {} };
    await new ResendEmailDeliveryProvider(identities, source, firstTransport).send(command);

    const changedSource = {
      resolve: async () => ({ ...message, subject: 'Changed synthetic campaign' }),
    };
    const secondTransport = new FakeResendTransport();
    await expect(
      new ResendEmailDeliveryProvider(identities, changedSource, secondTransport).send(command),
    ).resolves.toEqual({
      outcome: 'REJECTED',
      retryable: false,
      code: 'RESEND_PAYLOAD_CHANGED',
    });
    expect(secondTransport.requests).toHaveLength(0);
  });

  it.each([
    ['sent', 'ACCEPTED'],
    ['delivered', 'DELIVERED'],
    ['bounced', 'BOUNCED'],
    ['complained', 'COMPLAINED'],
  ] as const)('maps a known Resend reference status %s', async (lastEvent, status) => {
    const identities = new MemoryIdentityStore();
    identities.identity!.providerReference = 'resend-email-id';
    const transport = new FakeResendTransport();
    transport.lookupResponse = {
      status: 200,
      body: { id: 'resend-email-id', last_event: lastEvent },
    };
    await expect(
      new ResendEmailDeliveryProvider(identities, source, transport).lookup(command),
    ).resolves.toEqual({
      outcome: 'OBSERVED',
      status,
      providerReference: 'resend-email-id',
    });
  });

  it('keeps a 404 for an already known provider reference UNKNOWN', async () => {
    const identities = new MemoryIdentityStore();
    identities.identity!.providerReference = 'resend-email-id';
    const transport = new FakeResendTransport();
    transport.lookupResponse = { status: 404, body: {} };
    await expect(
      new ResendEmailDeliveryProvider(identities, source, transport).lookup(command),
    ).resolves.toEqual({ outcome: 'UNKNOWN', code: 'RESEND_LOOKUP_NOT_FOUND' });
    expect(transport.lookupReferences).toEqual(['resend-email-id']);
  });

  it('returns NOT_FOUND only when no provider identity exists before any transport', async () => {
    const identities = new MemoryIdentityStore();
    identities.identity = null;
    const transport = new FakeResendTransport();

    await expect(
      new ResendEmailDeliveryProvider(identities, source, transport).lookup(command),
    ).resolves.toEqual({ outcome: 'NOT_FOUND' });
    expect(transport.lookupReferences).toEqual([]);
    expect(transport.requests).toEqual([]);
  });

  it('keeps an identity without a provider reference UNKNOWN after an ambiguous crash', async () => {
    const identities = new MemoryIdentityStore();
    const transport = new FakeResendTransport();

    await expect(
      new ResendEmailDeliveryProvider(identities, source, transport).lookup(command),
    ).resolves.toEqual({ outcome: 'UNKNOWN', code: 'RESEND_REFERENCE_UNKNOWN' });
    expect(transport.lookupReferences).toEqual([]);
    expect(transport.requests).toEqual([]);
  });

  it('keeps an identity read failure UNKNOWN without consulting the provider', async () => {
    const identities = new MemoryIdentityStore();
    identities.findError = new Error('synthetic database read failure');
    const transport = new FakeResendTransport();

    await expect(
      new ResendEmailDeliveryProvider(identities, source, transport).lookup(command),
    ).resolves.toEqual({ outcome: 'UNKNOWN', code: 'RESEND_IDENTITY_LOOKUP_FAILED' });
    expect(transport.lookupReferences).toEqual([]);
    expect(transport.requests).toEqual([]);
  });
});
