import type { PosWebhookSecretResolver } from '@fideleo/application';

const secretReferencePattern = /^POS_WEBHOOK_SECRET_[A-Z0-9_]{1,160}$/u;
const canonicalBase64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

export class EnvironmentPosWebhookSecretResolver implements PosWebhookSecretResolver {
  constructor(private readonly environment: Record<string, string | undefined>) {}

  async resolve(reference: string): Promise<Uint8Array> {
    if (!secretReferencePattern.test(reference)) {
      throw new Error('POS webhook secret reference is invalid.');
    }
    const encoded = this.environment[reference];
    if (!encoded || !canonicalBase64Pattern.test(encoded)) {
      throw new Error('POS webhook secret material is unavailable.');
    }
    const decoded = Buffer.from(encoded, 'base64');
    if (
      decoded.toString('base64') !== encoded ||
      decoded.byteLength < 32 ||
      decoded.byteLength > 128
    ) {
      throw new Error('POS webhook secret material is invalid.');
    }
    return decoded;
  }
}
