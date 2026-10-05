import { PublicDirectory } from '../../public-directory';
export const dynamic = 'force-dynamic';
export default async function MerchantPage({ params }: { params: Promise<{ tenantId: string }> }) {
  return <PublicDirectory tenantId={(await params).tenantId} />;
}
