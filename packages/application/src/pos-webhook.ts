import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PosEventV1 } from '@fideleo/domain';

export interface ActivePosConnection {
  readonly connectionId: string;
  readonly tenantId: string;
  readonly primarySecretRef: string;
  readonly secondarySecretRef: string | null;
  readonly secondarySecretValidUntil: Date | null;
}

export interface PosConnectionLookup {
  resolveActive(connectionId: string): Promise<ActivePosConnection | null>;
}

export interface PosWebhookSecretResolver {
  resolve(reference: string): Promise<Uint8Array>;
}

export interface PosIngressQuota {
  consume(input: {
    tenantId: string;
    connectionId: string;
    receivedAt: Date;
    windowSeconds: number;
    requestLimit: number;
  }): Promise<
    | { outcome: 'ALLOWED' }
    | { outcome: 'RATE_LIMITED'; retryAfterSeconds: number }
    | { outcome: 'UNAUTHORIZED' }
  >;
}

export type PosInboxOutcome = 'RECEIVED' | 'DUPLICATE' | 'QUARANTINED';

export interface PosInboxReceiver {
  receive(input: {
    tenantId: string;
    connectionId: string;
    inboxId: string;
    conflictId: string;
    event: PosEventV1;
    payloadHash: string;
    receivedAt: Date;
  }): Promise<{ inboxId: string; outcome: PosInboxOutcome | 'UNAUTHORIZED' }>;
}

export type PosWebhookErrorCode =
  | 'POS_WEBHOOK_UNAUTHORIZED'
  | 'POS_WEBHOOK_CONFIGURATION_UNAVAILABLE'
  | 'POS_WEBHOOK_PAYLOAD_TOO_LARGE'
  | 'POS_WEBHOOK_RATE_LIMITED'
  | 'POS_EVENT_INVALID';

export class PosWebhookError extends Error {
  constructor(
    readonly code: PosWebhookErrorCode,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'PosWebhookError';
  }
}

export interface ReceivePosWebhookOptions {
  readonly bodyLimitBytes: number;
  readonly timestampToleranceSeconds: number;
  readonly rateLimitPerMinute: number;
  readonly now?: () => Date;
  readonly createId?: () => string;
  readonly parseEvent: (value: unknown) => PosEventV1;
}

export interface ReceivePosWebhookCommand {
  readonly connectionId: string;
  readonly timestampHeader: string | undefined;
  readonly signatureHeader: string | undefined;
  readonly rawBody: Uint8Array;
}

function parseTimestamp(value: string | undefined): number | null {
  if (!value || !/^(?:0|[1-9]\d{0,15})$/u.test(value)) return null;
  const timestamp = Number(value);
  return Number.isSafeInteger(timestamp) ? timestamp : null;
}

function signatureDigest(value: string | undefined): Buffer | null {
  const match = /^v1=([0-9a-f]{64})$/u.exec(value ?? '');
  return match?.[1] ? Buffer.from(match[1], 'hex') : null;
}

function validSecret(secret: Uint8Array): boolean {
  return secret.byteLength >= 32 && secret.byteLength <= 128;
}

export function createPosWebhookSignature(
  secret: Uint8Array,
  timestamp: string,
  rawBody: Uint8Array,
): string {
  const signedPayload = Buffer.concat([
    Buffer.from(timestamp, 'ascii'),
    Buffer.from('.', 'ascii'),
    Buffer.from(rawBody),
  ]);
  return `v1=${createHmac('sha256', secret).update(signedPayload).digest('hex')}`;
}

function signatureMatches(
  secret: Uint8Array,
  timestamp: string,
  rawBody: Uint8Array,
  suppliedDigest: Buffer,
): boolean {
  const expected = Buffer.from(
    createPosWebhookSignature(secret, timestamp, rawBody).slice('v1='.length),
    'hex',
  );
  return (
    expected.byteLength === suppliedDigest.byteLength && timingSafeEqual(expected, suppliedDigest)
  );
}

export class ReceivePosWebhook {
  private readonly now: () => Date;
  private readonly createId: () => string;

  constructor(
    private readonly connections: PosConnectionLookup,
    private readonly secrets: PosWebhookSecretResolver,
    private readonly quota: PosIngressQuota,
    private readonly inbox: PosInboxReceiver,
    private readonly options: ReceivePosWebhookOptions,
  ) {
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? randomUUID;
  }

  async execute(command: ReceivePosWebhookCommand): Promise<{
    inboxId: string;
    status: PosInboxOutcome;
  }> {
    if (command.rawBody.byteLength > this.options.bodyLimitBytes) {
      throw new PosWebhookError(
        'POS_WEBHOOK_PAYLOAD_TOO_LARGE',
        'The POS webhook payload exceeds the configured limit.',
      );
    }

    const connection = await this.connections.resolveActive(command.connectionId);
    if (!connection) {
      throw new PosWebhookError(
        'POS_WEBHOOK_UNAUTHORIZED',
        'The POS webhook could not be authenticated.',
      );
    }

    const timestamp = parseTimestamp(command.timestampHeader);
    const suppliedDigest = signatureDigest(command.signatureHeader);
    const decisionAt = this.now();
    const decisionSeconds = Math.floor(decisionAt.getTime() / 1_000);
    if (
      timestamp === null ||
      suppliedDigest === null ||
      Math.abs(decisionSeconds - timestamp) > this.options.timestampToleranceSeconds
    ) {
      throw new PosWebhookError(
        'POS_WEBHOOK_UNAUTHORIZED',
        'The POS webhook could not be authenticated.',
      );
    }

    let secrets: Uint8Array[];
    try {
      secrets = [await this.secrets.resolve(connection.primarySecretRef)];
      if (
        connection.secondarySecretRef &&
        connection.secondarySecretValidUntil &&
        decisionAt < connection.secondarySecretValidUntil
      ) {
        secrets.push(await this.secrets.resolve(connection.secondarySecretRef));
      }
    } catch {
      throw new PosWebhookError(
        'POS_WEBHOOK_CONFIGURATION_UNAVAILABLE',
        'The POS webhook authentication configuration is unavailable.',
      );
    }
    if (secrets.some((secret) => !validSecret(secret))) {
      throw new PosWebhookError(
        'POS_WEBHOOK_CONFIGURATION_UNAVAILABLE',
        'The POS webhook authentication configuration is unavailable.',
      );
    }
    const authenticated = secrets.some((secret) =>
      signatureMatches(secret, command.timestampHeader!, command.rawBody, suppliedDigest),
    );
    if (!authenticated) {
      throw new PosWebhookError(
        'POS_WEBHOOK_UNAUTHORIZED',
        'The POS webhook could not be authenticated.',
      );
    }

    const quota = await this.quota.consume({
      tenantId: connection.tenantId,
      connectionId: connection.connectionId,
      receivedAt: decisionAt,
      windowSeconds: 60,
      requestLimit: this.options.rateLimitPerMinute,
    });
    if (quota.outcome === 'UNAUTHORIZED') {
      throw new PosWebhookError(
        'POS_WEBHOOK_UNAUTHORIZED',
        'The POS webhook could not be authenticated.',
      );
    }
    if (quota.outcome === 'RATE_LIMITED') {
      throw new PosWebhookError(
        'POS_WEBHOOK_RATE_LIMITED',
        'The POS webhook rate limit has been reached.',
        quota.retryAfterSeconds,
      );
    }

    let event: PosEventV1;
    try {
      const parsed = JSON.parse(Buffer.from(command.rawBody).toString('utf8')) as unknown;
      event = this.options.parseEvent(parsed);
    } catch {
      throw new PosWebhookError('POS_EVENT_INVALID', 'The POS event payload is invalid.');
    }

    const payloadHash = createHash('sha256').update(command.rawBody).digest('hex');
    const persisted = await this.inbox.receive({
      tenantId: connection.tenantId,
      connectionId: connection.connectionId,
      inboxId: this.createId(),
      conflictId: this.createId(),
      event,
      payloadHash,
      receivedAt: decisionAt,
    });
    if (persisted.outcome === 'UNAUTHORIZED') {
      throw new PosWebhookError(
        'POS_WEBHOOK_UNAUTHORIZED',
        'The POS webhook could not be authenticated.',
      );
    }
    return { inboxId: persisted.inboxId, status: persisted.outcome };
  }
}
