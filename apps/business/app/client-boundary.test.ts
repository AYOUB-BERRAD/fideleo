import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const isClient = (source: string) => /^\s*(?:\/\*[\s\S]*?\*\/\s*)?['"]use client/u.test(source);

describe('Frontière serveur et navigateur (FID-113)', () => {
  // Next ne le refuse pas à la compilation : la page échoue seulement quand elle s'affiche.
  it('aucun fichier serveur n’appelle une fonction d’un fichier « use client »', () => {
    const found = globSync('**/*.{ts,tsx}', { cwd: import.meta.dirname })
      .filter((file) => !file.includes('.test.'))
      .flatMap((file) => {
        const source = readFileSync(path.join(import.meta.dirname, file), 'utf8');
        if (isClient(source)) return [];
        return [...source.matchAll(/import\s+(?!type\b)([^;]*?)\s+from\s+'(\.[^']+)'/gu)].flatMap(
          ([, names = '', from = '']) => {
            const target = ['.ts', '.tsx']
              .map((end) => path.resolve(import.meta.dirname, path.dirname(file), from + end))
              .find(existsSync);
            if (!target || !isClient(readFileSync(target, 'utf8'))) return [];
            return [...names.matchAll(/\b(?!type\b)[a-z]\w*/gu)].map(
              ([name]) => `${file} : ${name}`,
            );
          },
        );
      });
    expect(found).toEqual([]);
  });
});
