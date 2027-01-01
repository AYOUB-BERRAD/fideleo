import type { MetadataRoute } from 'next';
import { publicSiteOrigin, publicSitePath } from './fideleoo/public-site';

export default function robots(): MetadataRoute.Robots {
  const origin = publicSiteOrigin(process.env.FIDELEO_PUBLIC_ORIGIN);
  return {
    rules: { userAgent: '*', disallow: '/', ...(origin ? { allow: publicSitePath } : {}) },
    ...(origin ? { sitemap: new URL('/sitemap.xml', origin).toString() } : {}),
  };
}
