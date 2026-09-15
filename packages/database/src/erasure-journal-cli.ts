import { parseMigrationEnvironment } from '@fideleo/config';
import { reconstituteCustomerErasureTombstone } from '@fideleo/domain';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PostgresCustomerErasureJournalRepository } from './customer-data-rights';

async function stdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function parseLine(line: string) {
  const parsed = JSON.parse(line) as unknown;
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    Object.keys(parsed).sort().join(',') !== 'customerId,erasedAt,schemaVersion' ||
    !('schemaVersion' in parsed) ||
    parsed.schemaVersion !== 1 ||
    !('customerId' in parsed) ||
    typeof parsed.customerId !== 'string' ||
    !('erasedAt' in parsed) ||
    typeof parsed.erasedAt !== 'string'
  ) {
    throw new Error('Invalid Customer erasure journal entry.');
  }
  return reconstituteCustomerErasureTombstone({
    schemaVersion: 1,
    customerId: parsed.customerId,
    erasedAt: new Date(parsed.erasedAt),
  });
}

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command !== 'export' && command !== 'replay') {
    throw new Error('Usage: erasure-journal-cli.js <export|replay>');
  }
  const environment = parseMigrationEnvironment(process.env);
  const pool = new Pool({ connectionString: environment.DATABASE_MIGRATION_URL });
  const repository = new PostgresCustomerErasureJournalRepository(pool);
  try {
    if (command === 'export') {
      const lines = (await repository.listAppliedErasures()).map((entry) =>
        JSON.stringify({
          schemaVersion: entry.schemaVersion,
          customerId: entry.customerId,
          erasedAt: entry.erasedAt.toISOString(),
        }),
      );
      if (lines.length > 0) process.stdout.write(`${lines.join('\n')}\n`);
      return;
    }

    const input = await stdin();
    const entries = input
      .split(/\r?\n/u)
      .filter((line) => line.trim().length > 0)
      .map(parseLine);
    let applied = 0;
    let missing = 0;
    for (const entry of entries) {
      const result = await repository.replayErasure(entry, {
        requested: randomUUID(),
        applied: randomUUID(),
      });
      if (result.kind === 'APPLIED') applied += 1;
      else missing += 1;
    }
    process.stdout.write(`${JSON.stringify({ applied, missing })}\n`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Customer erasure replay failed.');
  process.exitCode = 1;
});
