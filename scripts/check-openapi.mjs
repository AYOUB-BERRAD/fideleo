import { readFile } from 'node:fs/promises';

const path = new URL('../packages/contracts/openapi/v1.json', import.meta.url);
const document = JSON.parse(await readFile(path, 'utf8'));

if (document.openapi !== '3.1.0' || document.servers?.[0]?.url !== '/v1') {
  throw new Error('OpenAPI must use version 3.1.0 and the /v1 server prefix.');
}

const paths = Object.keys(document.paths ?? {});
const expectedPaths = ['/health/live', '/health/ready'];
if (paths.length !== expectedPaths.length || expectedPaths.some((item) => !paths.includes(item))) {
  throw new Error('The L0 OpenAPI contract may expose only liveness and readiness.');
}

console.log('OpenAPI L0 contract checked.');
