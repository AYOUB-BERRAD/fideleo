import { describe, expect, it } from 'vitest';
import {
  customerContactAttestation,
  importCustomerContactsRequestSchema,
  normalizeContactName,
  normalizeContactPhone,
} from './customer-contacts';

describe('Imported customer contacts (FID-107)', () => {
  it.each([
    ['0612345678', '+212612345678'],
    ['06 12-34.56/78', '+212612345678'],
    ['612345678', '+212612345678'],
    ['+212 6 12 34 56 78', '+212612345678'],
    ['+212 (0)6 12 34 56 78', '+212612345678'],
    ['00212612345678', '+212612345678'],
    ['212612345678', '+212612345678'],
    ['2120612345678', '+212612345678'],
    ['٠٦١٢٣٤٥٦٧٨', '+212612345678'],
    ['\u202a+212\u00a0612345678\u202c', '+212612345678'],
    ['+33 6 12 34 56 78', '+33612345678'],
  ])('reads %s', (value, expected) => expect(normalizeContactPhone(value)).toBe(expected));

  it.each(['', 'Nadia', '061234567', '06123456789', '+212 412345678', '6,12E+08', '+0612345678'])(
    'refuses %s',
    (value) => expect(normalizeContactPhone(value)).toBeNull(),
  );

  it('cleans names', () => {
    expect(normalizeContactName('  Nadia\n El  Amrani ')).toBe('Nadia El Amrani');
    expect(normalizeContactName(' \t ')).toBeNull();
    expect([...normalizeContactName('é'.repeat(90))!]).toHaveLength(80);
  });

  it('requires the current attestation and refuses any other column', () => {
    const contacts = [{ name: ' Nadia ', phone: '0612345678' }];
    const attestationVersion = customerContactAttestation.version;
    expect(importCustomerContactsRequestSchema.parse({ attestationVersion, contacts })).toEqual({
      attestationVersion,
      contacts: [{ name: 'Nadia', phone: '+212612345678' }],
    });
    for (const bad of [
      { contacts },
      { attestationVersion: 'other', contacts },
      { attestationVersion, contacts: [] },
      { attestationVersion, contacts: [{ ...contacts[0], email: 'a@b.ma' }] },
      { attestationVersion, contacts: [{ name: null, phone: '12' }] },
    ])
      expect(importCustomerContactsRequestSchema.safeParse(bad).success).toBe(false);
  });
});
