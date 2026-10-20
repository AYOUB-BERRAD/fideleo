import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ResendWebhookVerificationError, verifyResendWebhook } from './resend-webhook-verifier';

const key = Buffer.from('synthetic-resend-webhook-secret');
const secret = `whsec_${key.toString('base64')}`;
const now = new Date('2026-10-19T12:00:00.000Z');
const timestamp = String(Math.floor(now.getTime() / 1_000));
const svixId = 'msg_synthetic_1';

function signedInput(
  body: object | string,
  overrides: Partial<{
    rawBody: Uint8Array;
    svixId: string;
    svixTimestamp: string;
    svixSignature: string;
    now: Date;
  }> = {},
) {
  const rawBody =
    overrides.rawBody ??
    Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  const id = overrides.svixId ?? svixId;
  const stamp = overrides.svixTimestamp ?? timestamp;
  const signature =
    overrides.svixSignature ??
    `v1,${createHmac('sha256', key)
      .update(Buffer.concat([Buffer.from(`${id}.${stamp}.`), Buffer.from(rawBody)]))
      .digest('base64')}`;
  return {
    rawBody,
    svixId: id,
    svixTimestamp: stamp,
    svixSignature: signature,
    secret,
    now: overrides.now ?? now,
  };
}

function event(type: string) {
  return {
    type,
    created_at: '2026-10-19T11:59:58.000Z',
    data: { email_id: 'resend-email-id', to: ['not-persisted@example.test'] },
  };
}

describe('offline Resend Svix webhook verifier', () => {
  it.each([
    ['email.sent', 'ACCEPTED', null],
    ['email.delivered', 'DELIVERED', null],
    ['email.bounced', 'BOUNCED', 'BOUNCE'],
    ['email.complained', 'COMPLAINED', 'COMPLAINT'],
  ] as const)('verifies raw bytes and maps %s monotonically', (type, status, suppression) => {
    expect(verifyResendWebhook(signedInput(event(type)))).toEqual({
      providerEventId: svixId,
      providerReference: 'resend-email-id',
      status,
      observedAt: new Date('2026-10-19T11:59:58.000Z'),
      suppression,
    });
  });

  it('rejects raw-body tampering before parsing', () => {
    const original = signedInput(event('email.delivered'));
    const tampered = Buffer.from(
      JSON.stringify({ ...event('email.delivered'), data: { email_id: 'other' } }),
    );
    expect(() => verifyResendWebhook({ ...original, rawBody: tampered })).toThrowError(
      expect.objectContaining({ code: 'RESEND_WEBHOOK_SIGNATURE_INVALID' }),
    );
  });

  it('rejects replayed timestamps and unsupported contact events', () => {
    expect(() =>
      verifyResendWebhook(
        signedInput(event('email.delivered'), {
          now: new Date(now.getTime() + 301_000),
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: 'RESEND_WEBHOOK_TIMESTAMP_EXPIRED' }));
    expect(() => verifyResendWebhook(signedInput(event('contact.updated')))).toThrowError(
      expect.objectContaining({ code: 'RESEND_WEBHOOK_EVENT_UNSUPPORTED' }),
    );
  });

  it('never includes the raw payload in a verification error', () => {
    const input = signedInput('not-json');
    expect(() => verifyResendWebhook(input)).toThrowError(ResendWebhookVerificationError);
    try {
      verifyResendWebhook(input);
    } catch (error) {
      expect(String(error)).toBe('ResendWebhookVerificationError: RESEND_WEBHOOK_BODY_INVALID');
      expect(String(error)).not.toContain('not-json');
    }
  });
});
