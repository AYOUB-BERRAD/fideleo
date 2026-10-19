import { createHash } from 'node:crypto';
import type {
  EmailDeliveryCommand,
  EmailDeliveryLookupResult,
  EmailDeliveryObservedStatus,
  EmailDeliveryProvider,
  EmailDeliverySendResult,
} from '@fideleo/domain';

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const emailAddress = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface ResendProviderIdentity {
  idempotencyKey: string;
  providerReference: string | null;
}

export interface ResendProviderIdentityStore {
  prepare(command: EmailDeliveryCommand): Promise<ResendProviderIdentity>;
  find(command: EmailDeliveryCommand): Promise<ResendProviderIdentity | null>;
  bindPayload(command: EmailDeliveryCommand, fingerprint: string): Promise<boolean>;
  recordProviderReference(command: EmailDeliveryCommand, providerReference: string): Promise<void>;
}

export interface ResendEmailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  unsubscribeUrl: string;
}

export interface ResendMessageSource {
  resolve(command: EmailDeliveryCommand): Promise<ResendEmailMessage | null>;
}

export interface ResendSendRequest {
  idempotencyKey: string;
  payload: {
    from: string;
    to: [string];
    subject: string;
    text: string;
    html?: string;
    headers: {
      'List-Unsubscribe': string;
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click';
    };
  };
}

export interface ResendTransportResponse {
  status: number;
  body: unknown;
}

/**
 * Deliberately has no fetch implementation. B1 callers must inject a local fake transport.
 * Runtime composition continues to use DisabledEmailDeliveryProvider.
 */
export interface ResendTransport {
  send(request: ResendSendRequest): Promise<ResendTransportResponse>;
  lookup(providerReference: string): Promise<ResendTransportResponse>;
}

function boundedText(value: string, maximum: number): boolean {
  return value.length > 0 && value.length <= maximum && !value.includes('\0');
}

function validAddress(value: string): boolean {
  return value.length <= 320 && emailAddress.test(value) && !/[\r\n]/.test(value);
}

function validMessage(message: ResendEmailMessage): boolean {
  let unsubscribe: URL;
  try {
    unsubscribe = new URL(message.unsubscribeUrl);
  } catch {
    return false;
  }
  return (
    validAddress(message.from) &&
    validAddress(message.to) &&
    boundedText(message.subject, 998) &&
    !/[\r\n]/.test(message.subject) &&
    boundedText(message.text, 100_000) &&
    message.text.includes(message.unsubscribeUrl) &&
    (message.html === undefined ||
      (boundedText(message.html, 200_000) && message.html.includes(message.unsubscribeUrl))) &&
    message.unsubscribeUrl.length <= 2_048 &&
    unsubscribe.protocol === 'https:'
  );
}

function objectField(value: unknown, field: string): unknown {
  return typeof value === 'object' && value !== null && field in value
    ? (value as Record<string, unknown>)[field]
    : undefined;
}

function responseCode(body: unknown): string | null {
  for (const field of ['name', 'code']) {
    const value = objectField(body, field);
    if (typeof value === 'string') return value;
  }
  return null;
}

function providerReference(body: unknown): string | null {
  const value = objectField(body, 'id');
  return typeof value === 'string' && boundedText(value, 300) ? value : null;
}

function observedStatus(body: unknown): EmailDeliveryObservedStatus | null {
  const value = objectField(body, 'last_event');
  if (typeof value !== 'string') return null;
  switch (value.toLowerCase()) {
    case 'sent':
    case 'accepted':
      return 'ACCEPTED';
    case 'delivered':
      return 'DELIVERED';
    case 'bounced':
      return 'BOUNCED';
    case 'complained':
      return 'COMPLAINED';
    default:
      return null;
  }
}

export class ResendEmailDeliveryProvider implements EmailDeliveryProvider {
  constructor(
    private readonly identities: ResendProviderIdentityStore,
    private readonly messages: ResendMessageSource,
    private readonly transport: ResendTransport,
  ) {}

  async send(command: EmailDeliveryCommand): Promise<EmailDeliverySendResult> {
    let identity: ResendProviderIdentity;
    try {
      identity = await this.identities.prepare(command);
    } catch {
      return { outcome: 'REJECTED', retryable: true, code: 'RESEND_PREPARATION_FAILED' };
    }
    if (!uuidV4.test(identity.idempotencyKey))
      return { outcome: 'REJECTED', retryable: false, code: 'RESEND_IDEMPOTENCY_KEY_INVALID' };
    if (identity.providerReference)
      return {
        outcome: 'OBSERVED',
        status: 'ACCEPTED',
        providerReference: identity.providerReference,
      };

    let message: ResendEmailMessage | null;
    try {
      message = await this.messages.resolve(command);
    } catch {
      return { outcome: 'REJECTED', retryable: true, code: 'RESEND_MESSAGE_RESOLUTION_FAILED' };
    }
    if (!message || !validMessage(message))
      return { outcome: 'REJECTED', retryable: false, code: 'RESEND_MESSAGE_INVALID' };

    const payload: ResendSendRequest['payload'] = {
      from: message.from,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      ...(message.html === undefined ? {} : { html: message.html }),
      headers: {
        'List-Unsubscribe': `<${message.unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    };
    const fingerprint = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    try {
      if (!(await this.identities.bindPayload(command, fingerprint)))
        return { outcome: 'REJECTED', retryable: false, code: 'RESEND_PAYLOAD_CHANGED' };
    } catch {
      return { outcome: 'REJECTED', retryable: true, code: 'RESEND_PAYLOAD_BIND_FAILED' };
    }

    let response: ResendTransportResponse;
    try {
      response = await this.transport.send({
        idempotencyKey: identity.idempotencyKey,
        payload,
      });
    } catch {
      return { outcome: 'UNKNOWN', code: 'RESEND_TRANSPORT_AMBIGUOUS' };
    }

    if (response.status >= 200 && response.status < 300) {
      const reference = providerReference(response.body);
      if (!reference) return { outcome: 'UNKNOWN', code: 'RESEND_ACK_INVALID' };
      try {
        await this.identities.recordProviderReference(command, reference);
      } catch {
        return { outcome: 'UNKNOWN', code: 'RESEND_REFERENCE_PERSIST_FAILED' };
      }
      return { outcome: 'OBSERVED', status: 'ACCEPTED', providerReference: reference };
    }
    if (response.status === 409) {
      const code = responseCode(response.body);
      if (code === 'invalid_idempotent_request')
        return { outcome: 'REJECTED', retryable: false, code: 'RESEND_PAYLOAD_MISMATCH' };
      return { outcome: 'UNKNOWN', code: 'RESEND_CONCURRENT_IDEMPOTENCY' };
    }
    if (response.status === 429)
      return { outcome: 'REJECTED', retryable: true, code: 'RESEND_RATE_LIMITED' };
    if ([400, 401, 403].includes(response.status))
      return { outcome: 'REJECTED', retryable: false, code: 'RESEND_REQUEST_REJECTED' };
    return { outcome: 'UNKNOWN', code: 'RESEND_PROVIDER_AMBIGUOUS' };
  }

  async lookup(command: EmailDeliveryCommand): Promise<EmailDeliveryLookupResult> {
    let identity: ResendProviderIdentity | null;
    try {
      identity = await this.identities.find(command);
    } catch {
      return { outcome: 'UNKNOWN', code: 'RESEND_IDENTITY_LOOKUP_FAILED' };
    }
    if (!identity) return { outcome: 'NOT_FOUND' };
    if (!identity.providerReference)
      return { outcome: 'UNKNOWN', code: 'RESEND_REFERENCE_UNKNOWN' };

    let response: ResendTransportResponse;
    try {
      response = await this.transport.lookup(identity.providerReference);
    } catch {
      return { outcome: 'UNKNOWN', code: 'RESEND_LOOKUP_AMBIGUOUS' };
    }
    if (response.status === 404) return { outcome: 'UNKNOWN', code: 'RESEND_LOOKUP_NOT_FOUND' };
    if (response.status < 200 || response.status >= 300)
      return { outcome: 'UNKNOWN', code: 'RESEND_LOOKUP_FAILED' };
    const status = observedStatus(response.body);
    const reference = providerReference(response.body) ?? identity.providerReference;
    return status
      ? { outcome: 'OBSERVED', status, providerReference: reference }
      : { outcome: 'UNKNOWN', code: 'RESEND_STATUS_UNKNOWN' };
  }
}
