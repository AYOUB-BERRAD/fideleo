import { describe, expect, it } from 'vitest';
import {
  encodeStoreTerminalActivationCode,
  formatStoreTerminalActivationCode,
  isStoreTerminalActivationToken,
  isStoreTerminalCredential,
  normalizeStoreTerminalActivationCode,
  normalizeStoreTerminalLabel,
  storeTerminalCredential,
  storeTerminalDisplayStatus,
  StoreTerminalError,
} from './store-terminal';

describe('FID-80 store terminal rules', () => {
  it('encodes 40 random bits as an unambiguous 8-character code', () => {
    expect(encodeStoreTerminalActivationCode(new Uint8Array([0, 0, 0, 0, 0]))).toBe('00000000');
    expect(encodeStoreTerminalActivationCode(new Uint8Array([255, 255, 255, 255, 255]))).toBe(
      'ZZZZZZZZ',
    );
    const code = encodeStoreTerminalActivationCode(new Uint8Array([1, 2, 3, 4, 5]));
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/u);
    expect(formatStoreTerminalActivationCode(code)).toBe(`${code.slice(0, 4)}-${code.slice(4)}`);
    expect(() => encodeStoreTerminalActivationCode(new Uint8Array(4))).toThrow(StoreTerminalError);
  });

  it('reads typed codes tolerantly and rejects malformed ones', () => {
    expect(normalizeStoreTerminalActivationCode('ab7k-2qx9')).toBe('AB7K2QX9');
    expect(normalizeStoreTerminalActivationCode(' AB7K 2QX9 ')).toBe('AB7K2QX9');
    expect(normalizeStoreTerminalActivationCode('oilx-2qx9')).toBe('011X2QX9');
    expect(normalizeStoreTerminalActivationCode('AB7K-2QXU')).toBeNull();
    expect(normalizeStoreTerminalActivationCode('AB7K2QX')).toBeNull();
    expect(normalizeStoreTerminalActivationCode('x'.repeat(40))).toBeNull();
  });

  it('normalizes labels and refuses empty, long or control characters', () => {
    expect(normalizeStoreTerminalLabel('  Caisse   comptoir ')).toBe('Caisse comptoir');
    expect(() => normalizeStoreTerminalLabel('   ')).toThrow(StoreTerminalError);
    expect(() => normalizeStoreTerminalLabel('a'.repeat(61))).toThrow(StoreTerminalError);
    expect(() => normalizeStoreTerminalLabel('Caisse\u0007')).toThrow(StoreTerminalError);
  });

  it('recognizes activation tokens and terminal credentials', () => {
    const token = 'A'.repeat(43);
    expect(isStoreTerminalActivationToken(token)).toBe(true);
    expect(isStoreTerminalActivationToken(`${token}=`)).toBe(false);
    expect(storeTerminalCredential(token)).toBe(`fdt_${token}`);
    expect(isStoreTerminalCredential(`fdt_${token}`)).toBe(true);
    expect(isStoreTerminalCredential(token)).toBe(false);
    expect(isStoreTerminalCredential('fdt_short')).toBe(false);
    expect(() => storeTerminalCredential('short')).toThrow(StoreTerminalError);
  });

  it('shows a pending terminal past its deadline as expired', () => {
    const now = new Date('2026-12-15T12:00:00.000Z');
    expect(
      storeTerminalDisplayStatus(
        { status: 'PENDING', activationExpiresAt: new Date('2026-12-15T11:59:59.000Z') },
        now,
      ),
    ).toBe('EXPIRED');
    expect(
      storeTerminalDisplayStatus(
        { status: 'PENDING', activationExpiresAt: new Date('2026-12-16T11:00:00.000Z') },
        now,
      ),
    ).toBe('PENDING');
    expect(storeTerminalDisplayStatus({ status: 'ACTIVE', activationExpiresAt: null }, now)).toBe(
      'ACTIVE',
    );
  });
});
