import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const temporaryDirectories = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe('CI quality-gate contract', () => {
  it('runs one stable gate for pull requests and main pushes', async () => {
    const workflow = await readFile('.github/workflows/ci.yml', 'utf8');

    expect(workflow).toContain('name: Fideleo CI');
    expect(workflow).toContain('pull_request:\n    branches: [main]');
    expect(workflow).toContain('push:\n    branches: [main]');
    expect(workflow).not.toMatch(/on:\s*\[push, pull_request\]/u);
    expect(workflow).toContain('name: Fideleo quality gate');
    expect(workflow.match(/^ {2}quality-gate:$/gmu)).toHaveLength(1);
  });

  it('preserves the existing services and validation stages with least privilege', async () => {
    const workflow = await readFile('.github/workflows/ci.yml', 'utf8');
    const packageJson = JSON.parse(await readFile('package.json', 'utf8'));

    expect(workflow).toContain('permissions:\n  contents: read');
    expect(workflow).not.toMatch(/^\s+\w[\w-]*:\s*write\s*$/gmu);
    expect(workflow).toContain('image: postgres:18');
    expect(workflow).toContain('image: redis:7-alpine');
    expect(workflow).toContain('pnpm install --frozen-lockfile');
    expect(workflow).toContain('pnpm --filter @fideleo/database migrate');
    expect(workflow).toContain('pnpm check');
    expect(workflow).toContain('pnpm build');
    expect(workflow).toContain('Probe compiled API');
    expect(workflow).toContain('node scripts/check-pr-metadata.mjs "$GITHUB_EVENT_PATH"');
    expect(workflow).toContain('node scripts/check-secrets.mjs');
    expect(workflow).toContain('fetch-depth: 0');
    expect(workflow).toContain('node scripts/check-openapi.mjs --baseline "$OPENAPI_BASELINE_REF"');
    expect(workflow).not.toMatch(/upload-artifact|printenv|set\s+-x/iu);
    expect(packageJson.scripts.check).toContain('pnpm check:secrets');
    expect(packageJson.scripts.check).toContain('pnpm typecheck');
  });

  it('makes the TypeScript compiler fail on a type error', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'fideleo-typecheck-'));
    temporaryDirectories.push(directory);
    const fixture = path.join(directory, 'type-error.ts');
    await writeFile(fixture, 'const expectedString: string = 42;\nvoid expectedString;\n');

    const result = spawnSync(
      process.execPath,
      [require.resolve('typescript/bin/tsc'), '--noEmit', fixture],
      {
        encoding: 'utf8',
      },
    );

    expect(result.status).not.toBe(0);
  }, 15_000);
});
