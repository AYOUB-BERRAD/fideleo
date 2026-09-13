import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const allowedPackageImports = {
  'api-client': new Set(['contracts']),
  application: new Set(['contracts', 'domain']),
  config: new Set(),
  contracts: new Set(),
  database: new Set(['config', 'contracts', 'domain']),
  'design-tokens': new Set(),
  domain: new Set(),
  'ui-native': new Set(['api-client', 'contracts', 'design-tokens']),
  'ui-web': new Set(['api-client', 'contracts', 'design-tokens']),
};

const allowedAppImports = {
  api: new Set(['application', 'config', 'contracts', 'database', 'domain']),
  business: new Set(['api-client', 'contracts', 'design-tokens', 'ui-web']),
  customer: new Set(['api-client', 'contracts', 'design-tokens', 'ui-native']),
  worker: new Set(['application', 'config', 'contracts', 'database', 'domain']),
};

const ignoredDirectories = new Set(['.expo', '.next', '.turbo', 'dist', 'node_modules']);
const importPatterns = [
  /\bfrom\s+['"]([^'"]+)['"]/gu,
  /\bimport\s*['"]([^'"]+)['"]/gu,
  /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/gu,
];

async function sourceFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory() && !ignoredDirectories.has(entry.name)) {
      files.push(...(await sourceFiles(entryPath)));
    } else if (/\.[cm]?[jt]sx?$/u.test(entry.name)) files.push(entryPath);
  }
  return files;
}

export function validateImport(ownerType, ownerName, ownerRoot, file, specifier) {
  if (specifier.startsWith('.')) {
    const resolved = path.resolve(path.dirname(file), specifier);
    if (!resolved.startsWith(`${path.resolve(ownerRoot)}${path.sep}`)) {
      throw new Error(`Cross-boundary relative import in ${file}: ${specifier}`);
    }
    return;
  }

  if (specifier.startsWith('@fideleo/')) {
    const [target, deepImport] = specifier.slice('@fideleo/'.length).split('/', 2);
    if (!target || deepImport) {
      throw new Error(`Package internals import in ${file}: ${specifier}`);
    }
    const allowed =
      ownerType === 'apps' ? allowedAppImports[ownerName] : allowedPackageImports[ownerName];
    if (!allowed?.has(target)) {
      throw new Error(`Forbidden ${ownerName} -> ${target} import in ${file}`);
    }
  }

  if (
    ownerType === 'packages' &&
    ownerName === 'domain' &&
    /^(?:@nestjs|bullmq|ioredis|pg|next|react(?:-native)?)(?:\/|$)/u.test(specifier)
  ) {
    throw new Error(`Infrastructure dependency inside pure domain in ${file}: ${specifier}`);
  }
}

for (const ownerType of ['apps', 'packages']) {
  const roots = await readdir(ownerType, { withFileTypes: true });
  for (const root of roots.filter((entry) => entry.isDirectory())) {
    const ownerRoot = path.join(ownerType, root.name);
    for (const file of await sourceFiles(ownerRoot)) {
      const code = await readFile(file, 'utf8');
      for (const pattern of importPatterns) {
        for (const match of code.matchAll(pattern)) {
          if (match[1]) validateImport(ownerType, root.name, ownerRoot, file, match[1]);
        }
      }
    }
  }
}

console.log('Workspace import boundaries checked.');
