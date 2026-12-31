import {
  normalizeContactName,
  normalizeContactPhone,
  type CustomerContact,
} from '@fideleo/contracts';

/**
 * Lecture d'une liste de clients (FID-107, ADR-025), entièrement dans le navigateur : seuls le nom
 * et le téléphone choisis partent ensuite au serveur, jamais le fichier ni ses autres colonnes.
 */
export const contactFileLimit = 2 * 1024 * 1024;

export class ContactFileError extends Error {}

/** Texte d'un CSV : UTF-8, « Texte Unicode » d'Excel (UTF-16), sinon l'ancien codage Windows. */
export function decodeContactFile(bytes: Uint8Array): string {
  if (bytes.length > contactFileLimit)
    throw new ContactFileError('Ce fichier est trop lourd : 2 Mo au plus.');
  // Classeurs Excel et Numbers : .xlsx (zip) ou ancien .xls.
  const signature = [...bytes.slice(0, 4)].map((byte) => byte.toString(16).padStart(2, '0'));
  if (['504b0304', 'd0cf11e0'].includes(signature.join('')))
    throw new ContactFileError(
      'Un classeur Excel ne peut pas être lu directement. Copiez les cellules et collez-les ci-dessous, ou enregistrez le fichier au format CSV.',
    );
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function split(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
    row = [];
    cell = '';
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else quoted = false;
    } else if (char === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (char === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (char === '\n') endRow();
    else if (char !== '\r') cell += char;
  }
  endRow();
  return rows;
}

/** Lignes et colonnes : le séparateur retenu est celui qui donne le plus de téléphones lisibles. */
export function readContactTable(text: string): string[][] {
  const clean = text.replace(/^\ufeff/u, '').replace(/^sep=.\r?\n/iu, '');
  let best: string[][] = [];
  let bestScore = -1;
  for (const delimiter of ['\t', ';', ',']) {
    const rows = split(clean, delimiter);
    const sample = rows.slice(0, 200);
    const phones = sample.filter((row) => row.some((cell) => normalizeContactPhone(cell))).length;
    const score = phones * 100 + Math.min(99, Math.max(0, ...sample.map((row) => row.length)));
    if (score > bestScore) [best, bestScore] = [rows, score];
  }
  return best;
}

export interface ContactColumns {
  phone: number;
  /** null : la liste n'a pas de nom. */
  name: number | null;
}

const nameHeader = /^(nom|pr[ée]nom|name|full ?name|client|contact)|اسم/iu;
const hasLetters = /\p{L}{2,}/u;

/** Colonnes proposées ; le commerçant peut les changer avant l'import. */
export function guessContactColumns(rows: string[][]): ContactColumns | null {
  const width = Math.max(0, ...rows.map((row) => row.length));
  const sample = rows.slice(0, 200);
  const score = (test: (cell: string) => boolean) =>
    Array.from({ length: width }, (_, column) =>
      sample.reduce((total, row) => total + (test(row[column] ?? '') ? 1 : 0), 0),
    );
  const phones = score((cell) => normalizeContactPhone(cell) !== null);
  const phone = phones.indexOf(Math.max(0, ...phones));
  if (phone < 0 || phones[phone] === 0) return null;
  const header = rows[0] ?? [];
  const named = normalizeContactPhone(header[phone] ?? '')
    ? -1
    : header.findIndex((cell, column) => column !== phone && nameHeader.test(cell));
  if (named >= 0) return { phone, name: named };
  const texts = score((cell) => hasLetters.test(cell) && !cell.includes('@'));
  texts[phone] = 0;
  const most = Math.max(...texts);
  return { phone, name: most > 0 ? texts.indexOf(most) : null };
}

export interface ReadContacts {
  contacts: Pick<CustomerContact, 'name' | 'phone'>[];
  /** Lignes sans téléphone lisible, avec leur numéro dans la liste. */
  rejected: { line: number; value: string }[];
  duplicates: number;
}

export function readContacts(rows: string[][], columns: ContactColumns): ReadContacts {
  const contacts = new Map<string, string | null>();
  const rejected: ReadContacts['rejected'] = [];
  let duplicates = 0;
  rows.forEach((row, index) => {
    const cell = row[columns.phone] ?? '';
    const phone = normalizeContactPhone(cell);
    if (!phone) {
      // La première ligne sans aucun chiffre est un titre de colonne, pas une erreur.
      if (index === 0 && cell && !/\p{Nd}/u.test(cell)) return;
      rejected.push({ line: index + 1, value: cell || 'téléphone vide' });
      return;
    }
    const name = columns.name === null ? null : normalizeContactName(row[columns.name]);
    if (contacts.has(phone)) duplicates += 1;
    if (!contacts.get(phone)) contacts.set(phone, name);
  });
  return {
    contacts: [...contacts].map(([phone, name]) => ({ phone, name })),
    rejected,
    duplicates,
  };
}

/** Invitation prête dans WhatsApp ; le commerçant la relit et l'envoie lui-même. */
export function invitationMessage(
  contact: Pick<CustomerContact, 'name'>,
  merchantName: string,
  joinUrl: string,
): string {
  return `Bonjour${contact.name ? ` ${contact.name}` : ''}, ici ${merchantName}. Nous avons maintenant une carte de fidélité sur téléphone, gratuite et sans appli. Pour la recevoir : ${joinUrl}

Si vous ne voulez plus recevoir de message de notre part, répondez STOP.`;
}

export function invitationUrl(
  contact: Pick<CustomerContact, 'name' | 'phone'>,
  merchantName: string,
  joinUrl: string,
): string {
  const text = encodeURIComponent(invitationMessage(contact, merchantName, joinUrl));
  return `https://wa.me/${contact.phone.replace(/\D/gu, '')}?text=${text}`;
}
