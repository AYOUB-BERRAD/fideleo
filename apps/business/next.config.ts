import path from 'node:path';
import type { NextConfig } from 'next';

/**
 * En-têtes de sécurité de toutes les pages (FID-99). `same-origin` ici ferait échouer le retour de
 * certains liens ; `/join` garde sa propre règle dans sa page. La caméra sert au scan en caisse.
 */
const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  {
    key: 'Content-Security-Policy',
    value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(self), geolocation=(self), microphone=(), payment=(), usb=()',
  },
];

const nextConfig: NextConfig = {
  // Serveur autonome, demandé seulement par l'image de production ; `next start` ne le sert pas.
  ...(process.env.FIDELEO_STANDALONE === '1' ? { output: 'standalone' as const } : {}),
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  poweredByHeader: false,
  headers: async () => [{ source: '/:path*', headers: securityHeaders }],
  // L'ancienne adresse du site public, avant le passage au nom Fideleoo (FID-113).
  redirects: async () => [
    { source: '/fideleo', destination: '/fideleoo', permanent: true },
    { source: '/fideleo/:metier', destination: '/fideleoo/:metier', permanent: true },
  ],
  // Next's CLI capture loses tsc stdout under Node 24.19.0 in this environment.
  experimental: { useTypeScriptCli: false },
};

export default nextConfig;
