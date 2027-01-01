import type { Metadata } from 'next';

export const publicSitePath = '/fideleoo';
export const publicSiteTitle = 'Fideleoo — La fidélité des commerces au Maroc';
export const publicSiteDescription =
  'La carte de fidélité dans le téléphone de tes clients, sans appli. Tampons ou points, scan en caisse, récompenses et relances pour les commerces au Maroc.';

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

/** Numéro WhatsApp de Fideleoo (chiffres, indicatif compris). Absent ou invalide : aucun lien. */
export function whatsappContactUrl(value?: string): string | null {
  // Un numéro marocain écrit « 06… » ou « 07… » devient international.
  const digits = (value ?? '').replace(/[\s+.\-()]/gu, '').replace(/^0(?=[67]\d{8}$)/u, '212');
  return /^[1-9]\d{7,14}$/u.test(digits) ? `https://wa.me/${digits}` : null;
}

export function publicSiteMetadata(
  origin: URL | null,
  page: { path: string; title: string; description: string } = {
    path: publicSitePath,
    title: publicSiteTitle,
    description: publicSiteDescription,
  },
): Metadata {
  const { path, title, description } = page;
  return {
    title,
    description,
    icons: { icon: { url: '/favicon.svg', type: 'image/svg+xml' } },
    robots: { index: Boolean(origin), follow: Boolean(origin) },
    ...(origin ? { metadataBase: origin, alternates: { canonical: path } } : {}),
    openGraph: {
      title,
      description,
      locale: 'fr_MA',
      type: 'website',
      siteName: 'Fideleoo',
      ...(origin ? { url: new URL(path, origin) } : {}),
    },
    twitter: { card: 'summary', title, description },
  };
}
