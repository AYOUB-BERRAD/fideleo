import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

const secretPatterns = [
  ['private-key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/gu],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/gu],
  ['github-fine-grained-token', /\bgithub_pat_[A-Za-z0-9_]{20,255}\b/gu],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/gu],
  ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{20,255}\b/gu],
  ['provider-secret-key', /\bsk_(?:live|test)_[A-Za-z0-9_-]{20,255}\b/gu],
  ['openai-project-key', /\bsk-proj-[A-Za-z0-9_-]{20,255}\b/gu],
];

const credentialAssignmentPattern =
  /\b(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret)\b\s*[:=]\s*["']?([A-Za-z0-9+/_=.-]{16,})["']?/giu;

const documentedPlaceholders = new Set([
  'client_example_local_only',
  'local_dev_only',
  'local_owner_only',
  'replace-with-at-least-32-characters',
  'sk_example_local_only',
]);

function lineNumberAt(text, index) {
  let line = 1;
  for (let cursor = 0; cursor < index; cursor += 1) if (text.charCodeAt(cursor) === 10) line += 1;
  return line;
}

export function findPotentialSecrets(text) {
  const findings = [];

  for (const [detector, pattern] of secretPatterns) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      findings.push({ detector, line: lineNumberAt(text, match.index) });
    }
  }

  credentialAssignmentPattern.lastIndex = 0;
  for (const match of text.matchAll(credentialAssignmentPattern)) {
    if (!documentedPlaceholders.has(match[1].toLowerCase())) {
      findings.push({ detector: 'credential-assignment', line: lineNumberAt(text, match.index) });
    }
  }

  return findings;
}

async function repositoryFiles() {
  const { stdout } = await execFileAsync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    {
      encoding: 'buffer',
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  return stdout.toString('utf8').split('\0').filter(Boolean);
}

export async function scanTrackedFiles() {
  const findings = [];
  for (const file of await repositoryFiles()) {
    const contents = await readFile(file);
    if (contents.includes(0)) continue;
    for (const finding of findPotentialSecrets(contents.toString('utf8'))) {
      findings.push({ ...finding, file });
    }
  }
  return findings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const findings = await scanTrackedFiles();
    if (findings.length > 0) {
      for (const finding of findings) {
        console.error(
          `Potential secret detected by ${finding.detector} at ${finding.file}:${finding.line}.`,
        );
      }
      process.exitCode = 1;
    } else {
      console.log('Tracked files checked for potential secrets.');
    }
  } catch {
    console.error('Secret check could not scan tracked files.');
    process.exitCode = 1;
  }
}
