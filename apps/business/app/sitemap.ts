import type { MetadataRoute } from 'next';
import { publicSiteOrigin, publicSitePath } from './fideleo/public-site';

export default function sitemap(): MetadataRoute.Sitemap {
  const origin = publicSiteOrigin(process.env.FIDELEO_PUBLIC_ORIGIN);
  return origin ? [{ url: new URL(publicSitePath, origin).toString() }] : [];
}
