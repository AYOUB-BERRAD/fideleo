import { describe, expect, it } from 'vitest';
import { EnvironmentPosWebhookSecretResolver } from './pos-webhook-secret-resolver';

describe('EnvironmentPosWebhookSecretResolver', () => {
  it('decodes only canonical bounded base64 from a strict server reference', async () => {
    const material = Buffer.alloc(32, 0x42);
    const resolver = new EnvironmentPosWebhookSecretResolver({
      POS_WEBHOOK_SECRET_CONTRACT_PRIMARY: material.toString('base64'),
    });
    await expect(resolver.resolve('POS_WEBHOOK_SECRET_CONTRACT_PRIMARY')).resolves.toEqual(
      material,
    );
  });

  it.each([
    ['untrusted reference', 'OTHER_SECRET', Buffer.alloc(32).toString('base64')],
    ['missing material', 'POS_WEBHOOK_SECRET_MISSING', undefined],
    ['non canonical base64', 'POS_WEBHOOK_SECRET_INVALID', 'not base64'],
    ['short material', 'POS_WEBHOOK_SECRET_SHORT', Buffer.alloc(31).toString('base64')],
  ])('fails closed for %s', async (_name, reference, value) => {
    const resolver = new EnvironmentPosWebhookSecretResolver(
      value === undefined ? {} : { [reference]: value },
    );
    await expect(resolver.resolve(reference)).rejects.toThrow();
  });
});
