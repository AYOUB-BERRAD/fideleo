import { afterEach, describe, expect, it, vi } from 'vitest';
import { publicSiteMetadata, publicSiteOrigin } from './public-site';
import robots from '../robots';
import sitemap from '../sitemap';
import { metadata as rootMetadata } from '../layout';

afterEach(() => vi.unstubAllEnvs());
describe('Public site indexing and canonical origin', () => {
  it('keeps Business and directory pages out of the landing-page indexing opt-in', () => {
    expect(rootMetadata.robots).toEqual({ index: false, follow: false });
    vi.stubEnv('FIDELEO_PUBLIC_ORIGIN', 'https://fideleo.example.test');
    expect(sitemap().map((entry) => entry.url)).toEqual(['https://fideleo.example.test/fideleo']);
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
    expect(metadata.alternates).toEqual({ canonical: '/fideleo' });
    expect(metadata.robots).toEqual({ index: true, follow: true });
    expect(robots()).toEqual({
      rules: { userAgent: '*', disallow: '/', allow: '/fideleo' },
      sitemap: 'https://fideleo.example.test/sitemap.xml',
    });
    expect(sitemap()).toEqual([{ url: 'https://fideleo.example.test/fideleo' }]);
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
