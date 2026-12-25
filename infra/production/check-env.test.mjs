import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { checkProductionEnvironment } from './check-env.mjs';

const example = parseEnv(readFileSync(path.join(import.meta.dirname, 'env.example'), 'utf8'));
const generated = (letter) => letter.repeat(64);
const complete = {
  ...example,
  FIDELEO_DOMAIN: 'app.fideleo.test',
  FIDELEO_OWNER_DB_PASSWORD: generated('a'),
  FIDELEO_APP_DB_PASSWORD: generated('b'),
  FIDELEO_WORKER_DB_PASSWORD: generated('c'),
  WORKOS_COOKIE_PASSWORD: generated('d'),
  JOIN_COOKIE_SECRET: generated('e'),
  CRM_CURSOR_SECRET: generated('f'),
  WALLET_CARD_CODE_SECRET: generated('1'),
  WORKOS_API_KEY: 'staff',
  WORKOS_CLIENT_ID: 'client_staff',
  WORKOS_CUSTOMER_API_KEY: 'customer',
  WORKOS_CUSTOMER_CLIENT_ID: 'client_customer',
};

describe('production environment check (FID-99)', () => {
  it('accepts a complete file and says what stays switched off', () => {
    const { errors, warnings } = checkProductionEnvironment(complete);
    expect(errors).toEqual([]);
    expect(warnings).toContain('Google Wallet désactivé.');
  });

  it('refuses the untouched example', () => {
    expect(checkProductionEnvironment(example).errors.length).toBeGreaterThan(8);
  });

  it.each([
    [{ FIDELEO_DOMAIN: 'https://app.fideleo.test' }, 'FIDELEO_DOMAIN'],
    [{ JOIN_COOKIE_SECRET: generated('d') }, 'identiques'],
    [{ FIDELEO_APP_DB_PASSWORD: 'p@ss:word/with?symbols#and%length-ok' }, 'FIDELEO_APP_DB'],
    [{ WORKOS_CUSTOMER_CLIENT_ID: 'client_staff' }, 'deux applications'],
    [{ WORKOS_API_KEY: ['sk', 'test', 'x'].join('_') }, 'clé de test'],
  ])('names the problem without showing the value: %j', (change, expected) => {
    const { errors } = checkProductionEnvironment({ ...complete, ...change });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(expected);
    expect(errors[0]).not.toContain(Object.values(change)[0]);
  });
});
