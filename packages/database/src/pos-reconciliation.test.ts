import { describe, expect, it } from 'vitest';
import { posBusinessSource } from './pos-reconciliation';

describe('POS durable business sources', () => {
  it('frames connection and reference unambiguously and separates business kinds', () => {
    expect(posBusinessSource('sale', 'ab', 'c')).not.toBe(posBusinessSource('sale', 'a', 'bc'));
    expect(posBusinessSource('sale', 'connection', 'same')).not.toBe(
      posBusinessSource('visit', 'connection', 'same'),
    );
    expect(posBusinessSource('return', 'connection', 'same')).toMatch(
      /^pos-return:v1:[0-9a-f]{64}$/u,
    );
  });
});
