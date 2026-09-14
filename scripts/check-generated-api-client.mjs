import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const contractPath = 'packages/contracts/openapi/v1.json';
const generatedPath = 'packages/api-client/src/generated/v1.ts';
const temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'fideleo-api-client-'));
const temporaryOutput = path.join(temporaryDirectory, 'v1.ts');

try {
  await execFileAsync(
    'pnpm',
    ['exec', 'openapi-typescript', contractPath, '-o', temporaryOutput, '--alphabetize'],
    { maxBuffer: 10 * 1024 * 1024 },
  );
  await execFileAsync(
    'pnpm',
    ['exec', 'prettier', '--config', '.prettierrc.json', '--write', temporaryOutput],
    { maxBuffer: 10 * 1024 * 1024 },
  );

  const [expected, generated] = await Promise.all([
    readFile(temporaryOutput, 'utf8'),
    readFile(generatedPath, 'utf8'),
  ]);
  if (generated !== expected) {
    throw new Error('Generated API client is stale. Run pnpm generate:api-client and commit it.');
  }
  console.log('Generated API client is reproducible and current.');
} finally {
  await rm(temporaryDirectory, { recursive: true });
}
