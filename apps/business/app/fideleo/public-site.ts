import type { Metadata } from 'next';

export const publicSitePath = '/fideleo';
export const publicSiteTitle = 'Fideleo — La fidélité des commerces au Maroc';
export const publicSiteDescription =
  'Un QR personnel pour vos fidélités. Des points, des visites et des récompenses propres à chaque enseigne. Découvrez les expériences Client et Business de Fideleo.';

/** No guessed production domain, credentials, query parameters or untrusted request Host. */
export function publicSiteOrigin(value?: string): URL | null {
  if (!value) return null;
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new Error('FIDELEO_PUBLIC_ORIGIN must be an HTTPS origin (HTTP is local-only).');
  }
  return url;
}

export function publicSiteMetadata(origin: URL | null): Metadata {
  return {
    title: publicSiteTitle,
    description: publicSiteDescription,
    icons: { icon: { url: '/favicon.svg', type: 'image/svg+xml' } },
    robots: { index: Boolean(origin), follow: Boolean(origin) },
    ...(origin ? { metadataBase: origin, alternates: { canonical: publicSitePath } } : {}),
    openGraph: {
      title: publicSiteTitle,
      description: publicSiteDescription,
      locale: 'fr_MA',
      type: 'website',
      siteName: 'Fideleo',
      ...(origin ? { url: new URL(publicSitePath, origin) } : {}),
    },
    twitter: { card: 'summary', title: publicSiteTitle, description: publicSiteDescription },
  };
}
