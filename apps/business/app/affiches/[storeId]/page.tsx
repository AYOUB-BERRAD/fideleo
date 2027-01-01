import { withAuth } from '@workos-inc/authkit-nextjs';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { joinUrl } from '../../inscription/_lib/signup';
import { PosterSheet } from '../_lib/poster-sheet';
import { loadPosterStores, posterOrigin } from '../_lib/posters';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Affiche QR · Fideleoo' };

const apiUrl = process.env.FIDELEO_API_URL ?? 'http://127.0.0.1:3001/v1';

interface Props {
  params: Promise<{ storeId: string }>;
}

/** Affiche A4 d'un magasin (FID-92), seulement pour un magasin visible par ce membre du personnel. */
export default async function StorePosterPage({ params }: Props) {
  const { storeId } = await params;
  const { accessToken } = await withAuth({ ensureSignedIn: true });
  const stores = await loadPosterStores(apiUrl, accessToken);
  const store = stores.find((candidate) => candidate.storeId === storeId);
  if (!store) notFound();
  const url = joinUrl(posterOrigin(process.env.JOIN_PUBLIC_ORIGIN, await headers()), storeId);
  return <PosterSheet store={store} url={url} />;
}
