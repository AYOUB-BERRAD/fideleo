import { createHmac, timingSafeEqual } from 'node:crypto';
import type { EmailDeliveryObservedStatus } from '@fideleo/domain';

export class ResendWebhookVerificationError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ResendWebhookVerificationError';
  }
}

export interface VerifiedResendWebhook {
  providerEventId: string;
  providerReference: string;
  status: EmailDeliveryObservedStatus;
  observedAt: Date;
  suppression: 'BOUNCE' | 'COMPLAINT' | null;
}

interface ResendWebhookInput {
  rawBody: Uint8Array;
  svixId: string;
  svixTimestamp: string;
  svixSignature: string;
  secret: string;
  now?: Date;
  toleranceSeconds?: number;
}

function fail(code: string): never {
  throw new ResendWebhookVerificationError(code);
}

function statusForEvent(type: string): {
  status: EmailDeliveryObservedStatus;
  suppression: VerifiedResendWebhook['suppression'];
} | null {
  switch (type) {
    case 'email.sent':
      return { status: 'ACCEPTED', suppression: null };
    case 'email.delivered':
      return { status: 'DELIVERED', suppression: null };
    case 'email.bounced':
      return { status: 'BOUNCED', suppression: 'BOUNCE' };
    case 'email.complained':
      return { status: 'COMPLAINED', suppression: 'COMPLAINT' };
    default:
      return null;
  }
}

function signatureBytes(signature: string): Buffer[] {
  return signature
    .split(/\s+/)
    .map((item) => item.split(',', 2))
    .filter(([version, encoded]) => version === 'v1' && encoded !== undefined)
    .map(([, encoded]) => Buffer.from(encoded!, 'base64'));
}

export function verifyResendWebhook(input: ResendWebhookInput): VerifiedResendWebhook {
  if (!input.svixId || input.svixId.length > 300 || !/^[-_a-zA-Z0-9]+$/.test(input.svixId))
    fail('RESEND_WEBHOOK_ID_INVALID');
  const timestamp = Number(input.svixTimestamp);
  if (!Number.isSafeInteger(timestamp)) fail('RESEND_WEBHOOK_TIMESTAMP_INVALID');
  const now = input.now ?? new Date();
  const toleranceSeconds = input.toleranceSeconds ?? 300;
  if (
    !Number.isInteger(toleranceSeconds) ||
    toleranceSeconds < 30 ||
    toleranceSeconds > 900 ||
    Math.abs(Math.floor(now.getTime() / 1_000) - timestamp) > toleranceSeconds
  )
    fail('RESEND_WEBHOOK_TIMESTAMP_EXPIRED');
  if (!input.secret.startsWith('whsec_')) fail('RESEND_WEBHOOK_SECRET_INVALID');

  let key: Buffer;
  try {
    key = Buffer.from(input.secret.slice('whsec_'.length), 'base64');
  } catch {
    fail('RESEND_WEBHOOK_SECRET_INVALID');
  }
  if (key.length < 16) fail('RESEND_WEBHOOK_SECRET_INVALID');
  const signed = Buffer.concat([
    Buffer.from(`${input.svixId}.${input.svixTimestamp}.`, 'utf8'),
    Buffer.from(input.rawBody),
  ]);
  const expected = createHmac('sha256', key).update(signed).digest();
  const valid = signatureBytes(input.svixSignature).some(
    (candidate) => candidate.length === expected.length && timingSafeEqual(candidate, expected),
  );
  if (!valid) fail('RESEND_WEBHOOK_SIGNATURE_INVALID');

  let event: unknown;
  try {
    event = JSON.parse(Buffer.from(input.rawBody).toString('utf8'));
  } catch {
    fail('RESEND_WEBHOOK_BODY_INVALID');
  }
  if (typeof event !== 'object' || event === null) fail('RESEND_WEBHOOK_BODY_INVALID');
  const record = event as Record<string, unknown>;
  const mapping = typeof record.type === 'string' ? statusForEvent(record.type) : null;
  if (!mapping) fail('RESEND_WEBHOOK_EVENT_UNSUPPORTED');
  if (typeof record.data !== 'object' || record.data === null) fail('RESEND_WEBHOOK_BODY_INVALID');
  const reference = (record.data as Record<string, unknown>).email_id;
  if (typeof reference !== 'string' || reference.length < 1 || reference.length > 300)
    fail('RESEND_WEBHOOK_REFERENCE_INVALID');
  if (typeof record.created_at !== 'string') fail('RESEND_WEBHOOK_BODY_INVALID');
  const observedAt = new Date(record.created_at);
  if (!Number.isFinite(observedAt.getTime())) fail('RESEND_WEBHOOK_BODY_INVALID');

  return {
    providerEventId: input.svixId,
    providerReference: reference,
    status: mapping.status,
    observedAt,
    suppression: mapping.suppression,
  };
}
