import { walletCardLogoMaximumBytes } from '@fideleo/contracts';

const acceptedTypes = ['image/png', 'image/jpeg', 'image/webp'];
const maximumFileBytes = 10 * 1024 * 1024;

/** Réduit l'image choisie en PNG (600 pixels au plus) dans le navigateur, avant l'envoi. */
export async function readLogo(file: File): Promise<string> {
  if (!acceptedTypes.includes(file.type))
    throw new Error('Choisis une image PNG, JPEG ou WebP pour ton logo.');
  if (file.size > maximumFileBytes) throw new Error('Cette image dépasse 10 Mo.');
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('Cette image est illisible. Essaie un autre fichier.');
  try {
    for (const side of [600, 400, 260]) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const base64 = canvas.toDataURL('image/png').split(',')[1] ?? '';
      if (base64.length > 0 && (base64.length / 4) * 3 <= walletCardLogoMaximumBytes) return base64;
    }
  } finally {
    bitmap.close();
  }
  throw new Error('Ce logo reste trop lourd. Essaie une image plus simple.');
}
