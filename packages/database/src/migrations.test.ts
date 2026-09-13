import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { discoverMigrations } from './migrations';

describe('discoverMigrations', () => {
  it('orders versioned SQL files and computes stable checksums', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'fideleo-migrations-'));
    await writeFile(path.join(directory, '0002_second.sql'), 'SELECT 2;\n');
    await writeFile(path.join(directory, '0001_first.sql'), 'SELECT 1;\n');

    const migrations = await discoverMigrations(directory);
    expect(migrations.map(({ filename }) => filename)).toEqual([
      '0001_first.sql',
      '0002_second.sql',
    ]);
    expect(migrations[0]?.checksum).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('rejects unversioned SQL files', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'fideleo-migrations-'));
    await writeFile(path.join(directory, 'initial.sql'), 'SELECT 1;\n');

    await expect(discoverMigrations(directory)).rejects.toThrow('Invalid migration filename');
  });
});
