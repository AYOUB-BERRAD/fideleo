import { describe, expect, it } from 'vitest';
import { readLegalOperator } from './legal';

describe('legal operator (FID-99)', () => {
  it('never invents a missing value', () => {
    expect(
      readLegalOperator({ LEGAL_COMPANY_NAME: ' Exemple SARL ', LEGAL_CNDP_NUMBER: ' ' }),
    ).toEqual({
      name: 'Exemple SARL',
      address: null,
      registration: null,
      email: null,
      cndp: null,
      host: null,
    });
  });
});
