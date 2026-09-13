import { readFile } from 'node:fs/promises';

const path = new URL('../packages/contracts/openapi/v1.json', import.meta.url);
const document = JSON.parse(await readFile(path, 'utf8'));

if (document.openapi !== '3.1.0' || document.servers?.[0]?.url !== '/v1') {
  throw new Error('OpenAPI must use version 3.1.0 and the /v1 server prefix.');
}

const paths = Object.keys(document.paths ?? {});
const expectedPaths = [
  '/health/live',
  '/health/ready',
  '/tenants',
  '/tenants/{tenantId}/suspension',
  '/tenants/{tenantId}/stores',
  '/tenants/{tenantId}/stores/{storeId}',
];
if (paths.length !== expectedPaths.length || expectedPaths.some((item) => !paths.includes(item))) {
  throw new Error('OpenAPI paths must match the implemented FID-19/FID-20 surface.');
}

console.log('OpenAPI contract checked.');
