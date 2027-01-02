import {
  walletCardBadgeSvg,
  walletCardBrandSvg,
  walletCardStampLimits,
  walletCardStripSvg,
  type WalletCardProgress,
} from '@fideleo/contracts';
import type { StoredWalletCardDesign } from '@fideleo/database';
import { Resvg } from '@resvg/resvg-js';
import { readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Images PNG de la carte Wallet (FID-114, ADR-026), dessinées à partir de l'apparence enregistrée.
 * Seules des images recalculées par Fideleoo sont servies, jamais le fichier envoyé.
 */
const fontDirectory = path.join(__dirname, '..', 'assets', 'fonts');
const fontFiles = readdirSync(fontDirectory)
  .filter((file) => file.endsWith('.ttf'))
  .map((file) => path.join(fontDirectory, file));

export type WalletCardImage =
  | { kind: 'nom' | 'pastille' }
  | { kind: 'bandeau'; wide: boolean; progress: WalletCardProgress | null };

/** Noms acceptés : nom, pastille, motif(-large), tampons(-large)-<remplis>-<total>. */
export function parseWalletCardImageName(name: string): WalletCardImage | null {
  if (name === 'nom' || name === 'pastille') return { kind: name };
  if (name === 'motif' || name === 'motif-large')
    return { kind: 'bandeau', wide: name === 'motif-large', progress: null };
  const match = /^tampons(-large)?-(\d{1,2})-(\d{1,2})$/u.exec(name);
  if (!match) return null;
  const [filled, total] = [Number(match[2]), Number(match[3])];
  if (
    filled > total ||
    total < walletCardStampLimits.minimum ||
    total > walletCardStampLimits.maximum
  )
    return null;
  return { kind: 'bandeau', wide: match[1] !== undefined, progress: { filled, total } };
}

export function renderWalletCardImage(
  stored: Pick<StoredWalletCardDesign, 'merchantName' | 'design' | 'logoPng'>,
  image: WalletCardImage,
): Buffer {
  const identity = {
    name: stored.merchantName,
    design: stored.design,
    logoDataUri: stored.logoPng
      ? `data:image/png;base64,${stored.logoPng.toString('base64')}`
      : null,
  };
  if (image.kind !== 'bandeau')
    return image.kind === 'nom'
      ? png(walletCardBrandSvg(identity), 480)
      : png(walletCardBadgeSvg(identity), 660);
  // Apple : 375 × 144 points à la densité 3. Google : 1032 × 336.
  const size = image.wide ? { width: 384, height: 125 } : { width: 375, height: 144 };
  return png(
    walletCardStripSvg({ design: stored.design, progress: image.progress, ...size }),
    image.wide ? 1032 : 1125,
  );
}

function png(svg: string, width: number): Buffer {
  return new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { fontFiles, loadSystemFonts: false, defaultFontFamily: 'Inter' },
  })
    .render()
    .asPng();
}

/** PNG de taille raisonnable et réellement lisible ; les octets viennent du navigateur. */
export function isUsableLogo(bytes: Buffer, maximumSide: number): boolean {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(signature)) return false;
  if (bytes.toString('latin1', 12, 16) !== 'IHDR') return false;
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  if (width < 1 || height < 1 || width > maximumSide || height > maximumSide) return false;
  return bytes.subarray(-8, -4).toString('latin1') === 'IEND';
}
