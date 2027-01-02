import { describe, expect, it } from 'vitest';
import {
  colorContrast,
  defaultWalletCardDesign,
  parseWalletCardDesignRequest,
  readableTextColor,
  visibleStampColor,
  walletCardBadgeSvg,
  walletCardBrandSvg,
  walletCardImageUrl,
  walletCardStripSvg,
} from './wallet-card-design';

const design = {
  cardColor: '#3B2116',
  stampColor: '#F4C98B',
  font: 'ELEGANT',
  pattern: 'ZELLIGE',
  stampIcon: 'TASSE',
} as const;

describe('Wallet card design (FID-114)', () => {
  it('keeps every text and stamp readable whatever the chosen colours', () => {
    for (const color of ['#FFFFFF', '#000000', '#777777', '#FFD84D', '#00838F', '#FF0000']) {
      expect(colorContrast(color, readableTextColor(color))).toBeGreaterThanOrEqual(3.9);
      expect(
        colorContrast(color, visibleStampColor({ cardColor: color, stampColor: color })),
      ).toBeGreaterThan(1.5);
    }
  });

  it('escapes the business name in the drawings', () => {
    const identity = { name: '<script>"&', design, logoDataUri: null };
    for (const svg of [walletCardBrandSvg(identity), walletCardBadgeSvg(identity)]) {
      expect(svg).not.toContain('<script');
    }
    expect(walletCardBrandSvg(identity)).toContain('&#60;script&#62;');
    // Nom arabe : toujours la police qui contient ces lettres.
    expect(walletCardBrandSvg({ ...identity, name: 'مخبزة الورد' })).toContain('Cairo');
  });

  it('draws one circle per stamp, and only the pattern for points', () => {
    const size = { width: 375, height: 144 };
    const stamps = walletCardStripSvg({ design, progress: { filled: 4, total: 10 }, ...size });
    const points = walletCardStripSvg({ design, progress: null, ...size });
    expect(stamps.length).toBeGreaterThan(points.length);
    expect(stamps.match(/stroke-dasharray/gu)).toHaveLength(6);
    expect(points).not.toContain('stroke-dasharray');
  });

  it('accepts only the listed choices', () => {
    expect(parseWalletCardDesignRequest({ ...design, logoPngBase64: null })).toEqual({
      ...design,
      logoPngBase64: null,
    });
    for (const change of [{ font: 'COMIC' }, { cardColor: '#123' }, { extra: 1 }])
      expect(() => parseWalletCardDesignRequest({ ...design, ...change })).toThrow();
    expect(defaultWalletCardDesign('bad').cardColor).toBe('#00838F');
    expect(walletCardImageUrl('https://x.test', 'ABC', 2, 'nom')).toBe(
      'https://x.test/images-carte/abc/2/nom.png',
    );
  });
});
