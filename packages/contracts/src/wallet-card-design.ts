import { z } from 'zod';
import { isoDateTime } from './scalars';

/**
 * Apparence de la carte Wallet choisie par le commerçant (FID-114, ADR-026).
 *
 * Le dessin (SVG) est écrit ici, une seule fois : l'écran « Ma carte » l'affiche en direct et l'API
 * le transforme en PNG pour Apple et Google. Fonctions pures, sans réseau ni dépendance.
 */
export const walletCardFonts = [
  'AFFICHE',
  'ELEGANT',
  'MANUSCRIT',
  'MODERNE',
  'ROND',
  'ARABE',
] as const;
export const walletCardPatterns = ['UNI', 'VAGUES', 'ZELLIGE', 'POIS'] as const;
export const walletCardStampIcons = [
  'ETOILE',
  'COEUR',
  'TASSE',
  'PAIN',
  'CISEAUX',
  'VOITURE',
  'HALTERE',
  'PATTE',
] as const;
export type WalletCardFont = (typeof walletCardFonts)[number];
export type WalletCardPattern = (typeof walletCardPatterns)[number];
export type WalletCardStampIcon = (typeof walletCardStampIcons)[number];

const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/u)
  .transform((value) => value.toUpperCase());

/** Logo envoyé par l'écran : PNG déjà réduit par le navigateur, 300 Ko au plus. */
export const walletCardLogoMaximumBytes = 300 * 1024;
export const walletCardLogoMaximumSide = 1024;

const designShape = {
  cardColor: hexColor,
  stampColor: hexColor,
  font: z.enum(walletCardFonts),
  pattern: z.enum(walletCardPatterns),
  stampIcon: z.enum(walletCardStampIcons),
};
export const walletCardDesignSchema = z.object(designShape).strict();
export type WalletCardDesign = z.infer<typeof walletCardDesignSchema>;

export const walletCardDesignRequestSchema = z
  .object({
    ...designShape,
    /** Absent : logo inchangé. null : logo retiré. Sinon PNG en base64. */
    logoPngBase64: z
      .string()
      .min(1)
      .max(Math.ceil(walletCardLogoMaximumBytes / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/u)
      .nullable()
      .optional(),
  })
  .strict();
export type WalletCardDesignRequest = z.infer<typeof walletCardDesignRequestSchema>;

export function parseWalletCardDesignRequest(value: unknown): WalletCardDesignRequest {
  return walletCardDesignRequestSchema.parse(value);
}

export const walletCardDesignResponseSchema = z
  .object({
    tenantId: z.guid(),
    merchantName: z.string(),
    /** 0 tant que le commerçant n'a rien enregistré. */
    version: z.number().int().nonnegative(),
    design: walletCardDesignSchema,
    logoPngBase64: z.string().nullable(),
    updatedAt: isoDateTime().nullable(),
  })
  .strict();
export type WalletCardDesignResponse = z.infer<typeof walletCardDesignResponseSchema>;

/** Police de chaque style : même nom dans Google Fonts et dans apps/api/assets/fonts. */
export const walletCardFontFaces: Record<
  WalletCardFont,
  { family: string; weight: number; size: number; width: number }
> = {
  AFFICHE: { family: 'Anton', weight: 400, size: 29, width: 0.47 },
  ELEGANT: { family: 'Playfair Display', weight: 700, size: 27, width: 0.57 },
  MANUSCRIT: { family: 'Caveat', weight: 700, size: 34, width: 0.46 },
  MODERNE: { family: 'Poppins', weight: 700, size: 25, width: 0.66 },
  ROND: { family: 'Fredoka', weight: 600, size: 27, width: 0.57 },
  ARABE: { family: 'Cairo', weight: 700, size: 27, width: 0.57 },
};

const arabicPattern = /[\u0600-\u06FF]/u;

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => `&#${character.charCodeAt(0)};`);
}

function luminance(color: string): number {
  const channels = [1, 3, 5].map((start) => {
    const value = parseInt(color.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

export function colorContrast(first: string, second: string): number {
  const [a, b] = [luminance(first), luminance(second)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Noir ou blanc, selon ce qui se lit le mieux sur la couleur choisie. */
export function readableTextColor(background: string): '#FFFFFF' | '#111111' {
  return colorContrast(background, '#FFFFFF') >= colorContrast(background, '#111111')
    ? '#FFFFFF'
    : '#111111';
}

/** Un tampon de la même teinte que la carte serait invisible : il prend la couleur du texte. */
export function visibleStampColor(design: Pick<WalletCardDesign, 'cardColor' | 'stampColor'>) {
  return colorContrast(design.cardColor, design.stampColor) >= 1.6
    ? design.stampColor
    : readableTextColor(design.cardColor);
}

const stroke =
  'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
const icons: Record<WalletCardStampIcon, string> = {
  TASSE: `<path ${stroke} d="M5 9h11v6a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM16 10h1.500a2.500 2.500 0 0 1 0 5H16M8.500 3v2.500M12.500 3v2.500"/>`,
  CISEAUX: `<g ${stroke}><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.500 15.800M14.500 14.500 20 20M8.500 8.200 12 12"/></g>`,
  PAIN: `<path ${stroke} d="M4 11a4 4 0 0 1 4-5h8a4 4 0 0 1 4 5c0 1-1 1.500-1 1.500V19H5v-6.500S4 12 4 11zM9.500 10v3M14.500 10v3"/>`,
  VOITURE: `<g ${stroke}><path d="M3 16v-4l2.500-5h13L21 12v4zM3.500 12h17"/><circle cx="7.500" cy="17" r="1.800"/><circle cx="16.500" cy="17" r="1.800"/></g>`,
  HALTERE: `<path ${stroke} d="M8 12h8M6 7v10M18 7v10M3 9.500v5M21 9.500v5"/>`,
  PATTE:
    '<g fill="currentColor"><circle cx="5.500" cy="11" r="2"/><circle cx="9.500" cy="6.500" r="2.200"/><circle cx="14.500" cy="6.500" r="2.200"/><circle cx="18.500" cy="11" r="2"/><path d="M12 11c-3 0-5.500 3.500-5.500 6 0 3 3.500 2 5.500 2s5.500 1 5.500-2c0-2.500-2.500-6-5.500-6z"/></g>',
  COEUR:
    '<path fill="currentColor" d="M12 20S4 15 4 9a4 4 0 0 1 8-1.500A4 4 0 0 1 20 9c0 6-8 11-8 11z"/>',
  ETOILE:
    '<path fill="currentColor" d="m12 3 2.700 5.700 6.300.800-4.600 4.300 1.200 6.200L12 17l-5.600 3 1.200-6.200L3 9.500l6.300-.800z"/>',
};
const gift = `<path ${stroke} d="M4 9h16v4H4zM5.500 13v7h13v-7M12 9v11M12 9S8 9 8 6.500 11 4 12 9c1-5 4-5 4-2.500S12 9 12 9z"/>`;

/** Icône seule, pour les boutons de l'écran « Ma carte ». */
export function walletCardIconSvg(icon: WalletCardStampIcon): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true">${icons[icon]}</svg>`;
}

function patternMarkup(
  pattern: WalletCardPattern,
  color: string,
  width: number,
  height: number,
): string {
  let shapes = '';
  if (pattern === 'VAGUES') {
    const step = width / 4;
    for (let index = 0; index < 7; index++)
      shapes += `<path d="M0 ${(index * height) / 6}q${step / 2} -22 ${step} 0t${step} 0t${step} 0t${step} 0" fill="none" stroke="${color}" stroke-width="2"/>`;
  }
  if (pattern === 'POIS')
    for (let row = 0; row * 18 + 9 < height; row++)
      for (let x = row % 2 ? 18 : 9; x < width; x += 18)
        shapes += `<circle cx="${x}" cy="${row * 18 + 9}" r="2.5" fill="${color}"/>`;
  if (pattern === 'ZELLIGE')
    for (let y = 18; y < height + 18; y += 36)
      for (let x = 18; x < width + 18; x += 36) {
        const square = `x="${x - 11}" y="${y - 11}" width="22" height="22"`;
        shapes += `<g fill="none" stroke="${color}" stroke-width="1.5"><rect ${square}/><rect ${square} transform="rotate(45 ${x} ${y})"/></g>`;
      }
  return `<g opacity="0.2">${shapes}</g>`;
}

export interface WalletCardProgress {
  filled: number;
  total: number;
}

/** Tampons dessinés : de 2 à 20 cases. Au-delà, la carte montre le solde en chiffres. */
export const walletCardStampLimits = { minimum: 1, maximum: 20 } as const;

function stampsMarkup(
  design: WalletCardDesign,
  progress: WalletCardProgress,
  width: number,
  height: number,
): string {
  const { total } = progress;
  const rows = total <= 5 ? 1 : total <= 12 ? 2 : 3;
  const columns = Math.ceil(total / rows);
  const cellWidth = (width - 24) / columns;
  const cellHeight = (height - 14) / rows;
  const radius = Math.min(cellWidth, cellHeight, 76) / 2 - 4;
  const text = readableTextColor(design.cardColor);
  const fill = visibleStampColor(design);
  const onFill =
    colorContrast(fill, design.cardColor) >= 3 ? design.cardColor : readableTextColor(fill);
  const scale = (radius * 1.25) / 24;
  let markup = '';
  for (let index = 0; index < total; index++) {
    const row = Math.floor(index / columns);
    const inRow = Math.min(columns, total - row * columns);
    const x = width / 2 + ((index % columns) - (inRow - 1) / 2) * cellWidth;
    const y = 7 + cellHeight * (row + 0.5);
    const filled = index < progress.filled;
    const last = index === total - 1;
    markup += filled
      ? `<circle cx="${x}" cy="${y}" r="${radius}" fill="${fill}"/>`
      : `<circle cx="${x}" cy="${y}" r="${radius}" fill="${design.cardColor}" stroke="${text}" stroke-opacity="0.5" stroke-width="1.5" stroke-dasharray="4 3"/>`;
    markup +=
      filled || last
        ? `<g transform="translate(${x - 12 * scale} ${y - 12 * scale}) scale(${scale})" color="${filled ? onFill : text}">${last ? gift : icons[design.stampIcon]}</g>`
        : `<text x="${x}" y="${y + radius * 0.22}" text-anchor="middle" font-family="Inter" font-weight="700" font-size="${radius * 0.62}" fill="${text}" opacity="0.75">${index + 1}</text>`;
  }
  return markup;
}

/** Bandeau de la carte : motif, et tampons en mode tampons. */
export function walletCardStripSvg(input: {
  design: WalletCardDesign;
  progress: WalletCardProgress | null;
  width: number;
  height: number;
}): string {
  const { design, progress, width, height } = input;
  const text = readableTextColor(design.cardColor);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${design.cardColor}"/><rect width="${width}" height="${height}" fill="${text}" opacity="0.07"/>${patternMarkup(design.pattern, visibleStampColor(design), width, height)}${progress ? stampsMarkup(design, progress, width, height) : ''}</svg>`;
}

/** Nom du commerce sur une ou deux lignes, dans le style choisi. */
function nameLines(name: string): string[] {
  const clean = name.trim().replace(/\s+/gu, ' ');
  const words = clean.split(' ');
  if (clean.length <= 16 || words.length === 1)
    return [clean.length > 26 ? `${clean.slice(0, 25)}…` : clean];
  let best = 1;
  for (let index = 1; index < words.length; index++) {
    const cost = (cut: number) =>
      Math.max(words.slice(0, cut).join(' ').length, words.slice(cut).join(' ').length);
    if (cost(index) < cost(best)) best = index;
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')].map((line) =>
    line.length > 26 ? `${line.slice(0, 25)}…` : line,
  );
}

/** Logo du haut de la carte Apple (160 × 50) : le logo du commerce, sinon son nom dessiné. */
export function walletCardBrandSvg(input: {
  name: string;
  design: WalletCardDesign;
  logoDataUri: string | null;
}): string {
  const open = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 50">';
  if (input.logoDataUri)
    return `${open}<image href="${escapeXml(input.logoDataUri)}" x="0" y="0" width="160" height="50" preserveAspectRatio="xMinYMid meet"/></svg>`;
  const lines = nameLines(input.name);
  const arabic = arabicPattern.test(input.name);
  // Seule Cairo contient les lettres arabes. Sans attribut de direction : navigateur et API placent
  // alors le nom au même endroit, l'ordre des lettres arabes reste juste.
  const face = walletCardFontFaces[arabic ? 'ARABE' : input.design.font];
  const longest = Math.max(...lines.map((line) => line.length), 1);
  const size = Math.min(lines.length === 2 ? 20 : face.size, 158 / (longest * face.width));
  const color = readableTextColor(input.design.cardColor);
  const markup = lines
    .map((line, index) => {
      const y =
        25 + size * 0.35 + (lines.length === 2 ? (index === 0 ? -0.56 : 0.56) * size * 1.1 : 0);
      return `<text x="1" y="${y}" font-family="${face.family}" font-weight="${face.weight}" font-size="${size}" fill="${color}">${escapeXml(line)}</text>`;
    })
    .join('');
  return `${open}${markup}</svg>`;
}

/** Pastille carrée : logo rond de Google Wallet et icône des notifications Apple. */
export function walletCardBadgeSvg(input: {
  name: string;
  design: WalletCardDesign;
  logoDataUri: string | null;
}): string {
  const open = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">';
  if (input.logoDataUri)
    return `${open}<rect width="100" height="100" fill="#FFFFFF"/><image href="${escapeXml(input.logoDataUri)}" x="16" y="16" width="68" height="68" preserveAspectRatio="xMidYMid meet"/></svg>`;
  const initial = (Array.from(input.name.trim())[0] ?? 'F').toUpperCase();
  const face = walletCardFontFaces[arabicPattern.test(initial) ? 'ARABE' : input.design.font];
  const fill = visibleStampColor(input.design);
  return `${open}<rect width="100" height="100" fill="${fill}"/><text x="50" y="69" text-anchor="middle" font-family="${face.family}" font-weight="${face.weight}" font-size="54" fill="${readableTextColor(fill)}">${escapeXml(initial)}</text></svg>`;
}

/** Apparence de départ, à partir de la couleur de l'enseigne. */
export function defaultWalletCardDesign(brandColor: string): WalletCardDesign {
  return {
    cardColor: /^#[0-9A-F]{6}$/u.test(brandColor.toUpperCase())
      ? brandColor.toUpperCase()
      : '#00838F',
    stampColor: '#FFD84D',
    font: 'MODERNE',
    pattern: 'VAGUES',
    stampIcon: 'ETOILE',
  };
}

/** Images publiques de la carte, servies par l'API et lues par Apple, Google et Passinstance. */
export const walletCardImageNames = ['nom', 'pastille', 'motif', 'motif-large'] as const;
export const walletCardImagePath = '/images-carte';

export function walletCardImageUrl(
  origin: string,
  tenantId: string,
  version: number,
  name: string,
): string {
  return `${origin}${walletCardImagePath}/${tenantId.toLowerCase()}/${version}/${name}.png`;
}
