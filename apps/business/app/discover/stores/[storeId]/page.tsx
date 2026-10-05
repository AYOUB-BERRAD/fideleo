import { PublicDirectory } from '../../public-directory';
export const dynamic = 'force-dynamic';
export default async function StorePage({ params }: { params: Promise<{ storeId: string }> }) {
  return <PublicDirectory storeId={(await params).storeId} />;
}
