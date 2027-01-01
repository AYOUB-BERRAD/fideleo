import { randomBytes } from 'node:crypto';

/** Code interne du magasin, jamais montré : lisible si possible, toujours unique dans l'enseigne. */
export function storeCode(name: string): string {
  const readable = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .slice(0, 20)
    .replace(/^-+|-+$/gu, '');
  return `${readable || 'magasin'}-${randomBytes(4).toString('hex')}`;
}
