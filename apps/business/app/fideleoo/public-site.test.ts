import { afterEach, describe, expect, it, vi } from 'vitest';
import { extraRevenueMad, extraVisits } from './calculator';
import { periodTotalMad, readPublicOffers } from './offers';
import { publicSiteMetadata, publicSiteOrigin, whatsappContactUrl } from './public-site';
import { readableScene, scenePosition } from './story-progress';
import { findTrade, tradePath, trades } from './trades';
import robots from '../robots';
import sitemap from '../sitemap';
import { metadata as rootMetadata } from '../layout';

afterEach(() => vi.unstubAllEnvs());
describe('Public site indexing and canonical origin', () => {
  it('keeps Business and directory pages out of the landing-page indexing opt-in', () => {
    expect(rootMetadata.robots).toEqual({ index: false, follow: false });
    vi.stubEnv('FIDELEO_PUBLIC_ORIGIN', 'https://fideleo.example.test');
    expect(sitemap().map((entry) => entry.url)).toEqual([
      'https://fideleo.example.test/fideleoo',
      ...trades.map(({ slug }) => `https://fideleo.example.test/fideleoo/${slug}`),
    ]);
  });
  it('keeps an unconfigured preview out of indexing without inventing a domain', () => {
    vi.stubEnv('FIDELEO_PUBLIC_ORIGIN', '');
    const metadata = publicSiteMetadata(publicSiteOrigin());
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.metadataBase).toBeUndefined();
    expect(metadata.alternates).toBeUndefined();
    expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } });
    expect(sitemap()).toEqual([]);
  });

  it('indexes only the public page from an explicitly configured origin', () => {
    vi.stubEnv('FIDELEO_PUBLIC_ORIGIN', 'https://fideleo.example.test');
    const metadata = publicSiteMetadata(publicSiteOrigin(process.env.FIDELEO_PUBLIC_ORIGIN));
    expect(metadata.metadataBase?.toString()).toBe('https://fideleo.example.test/');
    expect(metadata.alternates).toEqual({ canonical: '/fideleoo' });
    expect(metadata.robots).toEqual({ index: true, follow: true });
    expect(robots()).toEqual({
      rules: { userAgent: '*', disallow: '/', allow: '/fideleoo' },
      sitemap: 'https://fideleo.example.test/sitemap.xml',
    });
  });

  it.each([
    'http://example.test',
    'https://user:password@example.test',
    'https://example.test/contact',
    'https://example.test/?tracking=1',
    'https://example.test/#anchor',
    'javascript:alert(1)',
    'invalid',
  ])('rejects an unsafe or ambiguous public origin: %s', (input) => {
    expect(() => publicSiteOrigin(input)).toThrow();
  });

  it('permits an explicit loopback origin for production-build browser verification', () => {
    expect(publicSiteOrigin('http://127.0.0.1:3152')?.origin).toBe('http://127.0.0.1:3152');
  });
});

describe('Trade pages (FID-108)', () => {
  it('gives every trade one clean address, its own canonical and a coherent sample card', () => {
    expect(new Set(trades.map(({ slug }) => slug)).size).toBe(trades.length);
    for (const trade of trades) {
      expect(trade.slug).toMatch(/^[a-z]+(-[a-z]+)*$/u);
      expect(findTrade(trade.slug)).toBe(trade);
      expect(trade.card.filled).toBeLessThan(trade.card.stamps);
      expect(trade.advice).toContain(String(trade.card.stamps));
      const metadata = publicSiteMetadata(new URL('https://fideleo.example.test'), {
        path: tradePath(trade),
        title: trade.name,
        description: trade.intro,
      });
      expect(metadata.alternates).toEqual({ canonical: `/fideleoo/${trade.slug}` });
    }
    expect(findTrade('inconnu')).toBeUndefined();
  });
});

describe('Public offers and calculator (FID-108)', () => {
  const body = {
    offers: [
      {
        code: 'decouverte',
        name: 'Découverte',
        monthlyPriceMad: 0,
        maxCustomers: null,
        maxStores: 1,
        features: [],
      },
    ],
    trialDays: null,
    semiannualDiscountPercent: null,
    annualDiscountPercent: null,
  };
  it('reads published offers and never breaks the page on an outage or an unknown answer', async () => {
    expect(await readPublicOffers(async () => Response.json(body))).toEqual(body);
    expect(await readPublicOffers(async () => Response.json({}, { status: 503 }))).toBeNull();
    expect(await readPublicOffers(async () => Response.json({ offers: 'x' }))).toBeNull();
    expect(await readPublicOffers(() => Promise.reject(new Error('down')))).toBeNull();
  });
  it('totals a period like the console does', () => {
    expect(periodTotalMad(299, 12, 15)).toBe(3050);
  });
  it('multiplies only the visitor figures', () => {
    const input = { customersPerDay: 50, basketMad: 40, openDays: 26, extraPercent: 5 };
    expect(extraVisits(input)).toBe(65);
    expect(extraRevenueMad(input)).toBe(2600);
  });
  it('links WhatsApp only for a complete international number', () => {
    expect(whatsappContactUrl('+212 6 00-00-00-00')).toBe('https://wa.me/212600000000');
    expect(whatsappContactUrl('06 00 00 00 00')).toBe('https://wa.me/212600000000');
    for (const value of [undefined, '', '0512', 'https://evil.test'])
      expect(whatsappContactUrl(value)).toBeNull();
  });
});

describe('Scroll story of the home page (FID-111)', () => {
  it('rests on each of the five scenes and never shows two texts at once', () => {
    expect([0, 0.25, 0.5, 0.75, 1].map((p) => readableScene(scenePosition(p)))).toEqual([
      0, 1, 2, 3, 4,
    ]);
    expect(readableScene(scenePosition(0.36))).toBeNull();
    const positions = Array.from({ length: 101 }, (_, index) => scenePosition(index / 100));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });
});
