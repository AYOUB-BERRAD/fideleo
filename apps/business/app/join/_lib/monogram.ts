/** Deux initiales du commerce, pour la vignette en attendant son logo. */
export function monogram(name: string): string {
  const words = name
    .normalize('NFKC')
    .split(/\s+/u)
    .filter((word) => /\p{L}|\p{N}/u.test(word));
  const letters = (words.length > 1 ? [words[0], words[1]] : [words[0] ?? '']).map(
    (word) => Array.from(word ?? '').find((char) => /\p{L}|\p{N}/u.test(char)) ?? '',
  );
  return letters.join('').toLocaleUpperCase('fr-FR') || 'F';
}
