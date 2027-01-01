import type { MetadataRoute } from 'next';
import { publicSiteOrigin, publicSitePath } from './fideleo/public-site';
import { tradePath, trades } from './fideleo/trades';

export default function sitemap(): MetadataRoute.Sitemap {
  const origin = publicSiteOrigin(process.env.FIDELEO_PUBLIC_ORIGIN);
  if (!origin) return [];
  return [publicSitePath, ...trades.map(tradePath)].map((path) => ({
    url: new URL(path, origin).toString(),
  }));
}
