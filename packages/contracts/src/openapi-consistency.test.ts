import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  iso4217CurrencyCodes,
  posExternalReferencePattern,
  postgresPositiveBigintPattern,
} from './index';
import { apiErrorCodeValues, apiErrorStatuses } from './index';

type OpenApiNode = Record<string, unknown>;

async function openApiDocument(): Promise<OpenApiNode> {
  const path = new URL('../openapi/v1.json', import.meta.url);
  return JSON.parse(await readFile(path, 'utf8')) as OpenApiNode;
}

function object(value: unknown): OpenApiNode {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected object.');
  return value as OpenApiNode;
}

function resolveLocalRef(document: OpenApiNode, value: unknown): OpenApiNode {
  const node = object(value);
  if (typeof node.$ref !== 'string') return node;
  if (!node.$ref.startsWith('#/')) throw new Error('Only local OpenAPI references are supported.');
  return node.$ref
    .slice(2)
    .split('/')
    .reduce<OpenApiNode>((current, segment) => object(current[segment]), document);
}

describe('OpenAPI error contract', () => {
  it('publishes the current consent policy as machine-readable Customer data', async () => {
    const document = await openApiDocument();
    const operation = object(object(object(document.paths)['/me/consent-policies']).get);
    expect(operation.operationId).toBe('listMyConsentPolicies');
    expect(operation['x-fideleo-audience']).toBe('customer');
    expect(JSON.stringify(object(object(operation.responses)['200']))).toContain(
      'ConsentPolicyList',
    );
  });

  it('documents the Staff operation contexts as a Staff-only narrow projection', async () => {
    const document = await openApiDocument();
    const operation = object(object(object(document.paths)['/business/operation-contexts']).get);
    expect(operation.operationId).toBe('listBusinessOperationContexts');
    expect(operation['x-fideleo-audience']).toBe('staff');
    expect(JSON.stringify(object(object(operation.responses)['200']))).toContain(
      'BusinessOperationContextList',
    );
  });

  it('documents POS ingress as signature-authenticated machine transport with durable outcomes', async () => {
    const document = await openApiDocument();
    const operation = object(
      object(object(document.paths)['/integrations/pos/{connectionId}/events']).post,
    );
    expect(operation.operationId).toBe('receivePosEvent');
    expect(operation.security).toEqual([{ posWebhookTimestamp: [], posWebhookSignature: [] }]);
    expect(operation['x-fideleo-audience']).toBe('machine-pos');
    const securitySchemes = object(object(document.components).securitySchemes);
    expect(object(securitySchemes.posWebhookTimestamp)).toMatchObject({
      type: 'apiKey',
      in: 'header',
      name: 'X-Fideleo-POS-Timestamp',
    });
    expect(object(securitySchemes.posWebhookSignature)).toMatchObject({
      type: 'apiKey',
      in: 'header',
      name: 'X-Fideleo-POS-Signature',
    });
    expect(JSON.stringify(operation.parameters)).toContain('PosSignature');
    expect(JSON.stringify(operation.parameters)).toContain('PosTimestamp');
    const responses = object(operation.responses);
    expect(JSON.stringify(responses['202'])).toContain('PosWebhookAccepted');
    expect(resolveLocalRef(document, responses['401'])['x-fideleo-error-codes']).toEqual([
      'POS_WEBHOOK_UNAUTHORIZED',
    ]);
    expect(resolveLocalRef(document, responses['429'])['x-fideleo-error-codes']).toEqual([
      'POS_WEBHOOK_RATE_LIMITED',
    ]);
  });

  it('matches POS bigint, currency and opaque-reference input constraints at the OpenAPI boundary', async () => {
    const document = await openApiDocument();
    const schemas = object(object(document.components).schemas);
    const bigint = object(schemas.PosPositiveBigint);
    expect(bigint.pattern).toBe(postgresPositiveBigintPattern);
    const bigintPattern = new RegExp(String(bigint.pattern), 'u');
    expect(bigintPattern.test('9223372036854775807')).toBe(true);
    expect(bigintPattern.test('9223372036854775808')).toBe(false);
    expect(bigintPattern.test('9007199254740993')).toBe(true);
    for (const invalid of ['0', '-1', '1.5', '9999999999999999999']) {
      expect(bigintPattern.test(invalid)).toBe(false);
    }

    const currency = object(schemas.PosCurrency);
    expect(currency.enum).toEqual(iso4217CurrencyCodes);
    expect(currency.enum).toContain('MAD');
    expect(currency.enum).not.toContain('ZZZ');

    const reference = object(schemas.PosExternalReference);
    expect(reference.pattern).toBe(posExternalReferencePattern);
    const referencePattern = new RegExp(String(reference.pattern), 'u');
    expect(referencePattern.test('sale-1')).toBe(true);
    expect(referencePattern.test(' sale-1 ')).toBe(false);
    expect(referencePattern.test('line\nbreak')).toBe(false);

    const sale = object(schemas.PosSaleObservedPayloadV1);
    const saleProperties = object(sale.properties);
    expect(saleProperties.amountMinor).toEqual({
      $ref: '#/components/schemas/PosPositiveBigint',
    });
    expect(saleProperties.currency).toEqual({ $ref: '#/components/schemas/PosCurrency' });
    const reversal = object(schemas.PosSaleReversedPayloadV1);
    const reversalProperties = object(reversal.properties);
    expect(reversalProperties.reversedMinor).toEqual({
      $ref: '#/components/schemas/PosPositiveBigint',
    });
    expect(reversalProperties.currency).toEqual({ $ref: '#/components/schemas/PosCurrency' });
  });

  it('matches the shared machine-readable code and status registry', async () => {
    const document = await openApiDocument();
    const components = object(document.components);
    const schemas = object(components.schemas);
    const apiErrorCode = object(schemas.ApiErrorCode);

    expect(apiErrorCode.enum).toEqual(apiErrorCodeValues);
    expect(apiErrorCode['x-fideleo-statuses']).toEqual(apiErrorStatuses);
    expect(object(object(schemas.Problem).properties)).toMatchObject({
      code: { $ref: '#/components/schemas/ApiErrorCode' },
    });
  });

  it('declares valid codes for every documented problem response', async () => {
    const document = await openApiDocument();
    const methods = new Set(['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace']);

    for (const pathItem of Object.values(object(document.paths))) {
      for (const [method, operationValue] of Object.entries(object(pathItem))) {
        if (!methods.has(method)) continue;
        const responses = object(object(operationValue).responses);
        for (const [status, responseValue] of Object.entries(responses)) {
          const response = resolveLocalRef(document, responseValue);
          const content = response.content ? object(response.content) : {};
          if (!Object.hasOwn(content, 'application/problem+json')) continue;
          const codes = response['x-fideleo-error-codes'];

          expect(Array.isArray(codes) && codes.length > 0).toBe(true);
          for (const code of codes as string[]) {
            expect(apiErrorCodeValues).toContain(code);
            expect(apiErrorStatuses[code as keyof typeof apiErrorStatuses]).toContain(
              Number(status),
            );
          }
        }
      }
    }
  });

  it('declares every adjustment conflict code on the machine-readable 409 response', async () => {
    const document = await openApiDocument();
    const path = object(object(document.paths)['/business/loyalty-adjustments']);
    const responses = object(object(path.post).responses);
    const conflict = resolveLocalRef(document, responses['409']);

    expect(conflict['x-fideleo-error-codes']).toEqual([
      'ADJUSTMENT_SOURCE_CONFLICT',
      'IDEMPOTENCY_KEY_REUSED',
      'IDEMPOTENCY_NOT_REPLAYABLE',
      'LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT',
      'RETURN_QUANTITY_EXCEEDS_SOURCE',
    ]);
  });

  it('declares the complete additive reward surface and stable stock conflict codes', async () => {
    const document = await openApiDocument();
    const paths = object(document.paths);
    expect(Object.keys(paths).filter((path) => path.includes('/rewards'))).toEqual([
      '/business/rewards',
      '/business/rewards/options',
      '/business/rewards/{rewardId}',
      '/business/rewards/{rewardId}/versions',
      '/business/rewards/{rewardId}/versions/{versionId}',
      '/business/rewards/{rewardId}/versions/{versionId}/publication',
      '/business/rewards/{rewardId}/stores/{storeId}/stock',
      '/business/rewards/{rewardId}/archive',
      '/me/memberships/{membershipId}/rewards',
    ]);
    const stockPath = object(paths['/business/rewards/{rewardId}/stores/{storeId}/stock']);
    const conflict = resolveLocalRef(document, object(object(stockPath.put).responses)['409']);
    expect(conflict['x-fideleo-error-codes']).toContain('REWARD_STOCK_BELOW_RESERVED');
  });

  it('documents the C10 historical grant projection and its machine-readable errors', async () => {
    const document = await openApiDocument();
    const path = object(object(document.paths)['/me/memberships/{membershipId}/reward-grants']);
    const responses = object(object(path.get).responses);
    const success = resolveLocalRef(
      document,
      object(object(object(responses['200']).content)['application/json']).schema,
    );
    expect(success).toMatchObject({ required: ['items', 'nextCursor'] });
    expect(resolveLocalRef(document, responses['404'])['x-fideleo-error-codes']).toEqual([
      'REWARD_GRANT_NOT_FOUND',
    ]);
    expect(resolveLocalRef(document, responses['422'])['x-fideleo-error-codes']).toContain(
      'REWARD_GRANT_INVALID',
    );
  });

  it('documents Customer loyalty position and structured history errors', async () => {
    const document = await openApiDocument();
    const path = object(object(document.paths)['/me/memberships/{membershipId}/loyalty']);
    const responses = object(object(path.get).responses);
    const success = resolveLocalRef(
      document,
      object(object(object(responses['200']).content)['application/json']).schema,
    );
    expect(success).toMatchObject({
      required: expect.arrayContaining(['balance', 'available', 'debt', 'activeHolds', 'history']),
    });
    expect(resolveLocalRef(document, responses['404'])['x-fideleo-error-codes']).toEqual([
      'CUSTOMER_LOYALTY_NOT_FOUND',
    ]);
    expect(resolveLocalRef(document, responses['422'])['x-fideleo-error-codes']).toContain(
      'CUSTOMER_LOYALTY_INVALID',
    );
  });

  it('documents Staff fulfillment as a nonce-only store-scoped operation', async () => {
    const document = await openApiDocument();
    const path = object(
      object(document.paths)['/tenants/{tenantId}/stores/{storeId}/redemptions/fulfillment'],
    );
    const operation = object(path.post);
    expect(operation['x-fideleo-permission']).toBe('rewards.fulfill');
    const responses = object(operation.responses);
    expect(resolveLocalRef(document, responses['404'])['x-fideleo-error-codes']).toEqual([
      'REDEMPTION_FULFILLMENT_NOT_FOUND',
    ]);
    expect(resolveLocalRef(document, responses['409'])['x-fideleo-error-codes']).toContain(
      'REDEMPTION_FULFILLMENT_NOT_RESERVED',
    );
  });
});
