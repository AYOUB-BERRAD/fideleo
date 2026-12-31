import { describe, expect, it } from 'vitest';
import {
  ContactFileError,
  contactFileLimit,
  decodeContactFile,
  guessContactColumns,
  invitationUrl,
  readContacts,
  readContactTable,
} from './contact-file';

const read = (text: string) => {
  const rows = readContactTable(text);
  return readContacts(rows, guessContactColumns(rows)!);
};

describe('Customer list reading (FID-107)', () => {
  it('reads an Excel CSV with a header, quotes and extra columns', () => {
    const result = read(
      'sep=;\r\nE-mail;Nom;Téléphone;Notes\r\nn@x.ma;"El Amrani; Nadia";0612345678;"dit ""Nana""\r\nVIP"\r\n;Omar;612345679;\r\n;Sans numéro;;\r\n;Doublon;+212 612 345 678;\r\n',
    );
    expect(result).toEqual({
      contacts: [
        { name: 'El Amrani; Nadia', phone: '+212612345678' },
        { name: 'Omar', phone: '+212612345679' },
      ],
      rejected: [{ line: 4, value: 'téléphone vide' }],
      duplicates: 1,
    });
  });

  it('reads pasted cells, commas, phones alone and Arabic lists', () => {
    expect(read('Nadia\t0612345678\nOmar\t0612345679').contacts).toHaveLength(2);
    expect(read('name,phone\n"Salma, B.",0712345678').contacts).toEqual([
      { name: 'Salma, B.', phone: '+212712345678' },
    ]);
    expect(read('0612345678\n0612345679').contacts).toEqual([
      { name: null, phone: '+212612345678' },
      { name: null, phone: '+212612345679' },
    ]);
    expect(read('الهاتف;الاسم\n٠٦١٢٣٤٥٦٧٨;نادية').contacts).toEqual([
      { name: 'نادية', phone: '+212612345678' },
    ]);
  });

  it('reports unreadable phones instead of dropping them silently', () => {
    expect(read('Nadia;0612345678\nOmar;6,12E+08').rejected).toEqual([
      { line: 2, value: '6,12E+08' },
    ]);
    expect(guessContactColumns(readContactTable('bonjour;tout le monde'))).toBeNull();
    expect(guessContactColumns(readContactTable(''))).toBeNull();
  });

  it('decodes the encodings Excel writes and refuses workbooks and large files', () => {
    expect(decodeContactFile(new TextEncoder().encode('Zoé'))).toBe('Zoé');
    expect(decodeContactFile(new Uint8Array([0x5a, 0x6f, 0xe9]))).toBe('Zoé');
    expect(decodeContactFile(new Uint8Array([0xff, 0xfe, 0x5a, 0, 0x6f, 0, 0xe9, 0]))).toBe('Zoé');
    expect(() => decodeContactFile(new Uint8Array([0x50, 0x4b, 3, 4]))).toThrow(/collez-les/u);
    expect(() => decodeContactFile(new Uint8Array(contactFileLimit + 1))).toThrow(ContactFileError);
  });

  it('prepares a WhatsApp invitation that names the shop and offers a way out', () => {
    const url = new URL(
      invitationUrl(
        { name: 'Nadia', phone: '+212612345678' },
        'Café & Co',
        'https://app.test/join/1',
      ),
    );
    expect(url.origin + url.pathname).toBe('https://wa.me/212612345678');
    const text = url.searchParams.get('text')!;
    expect(text).toContain('Bonjour Nadia, ici Café & Co.');
    expect(text).toContain('https://app.test/join/1');
    expect(text).toContain('répondez STOP');
  });
});
