import { notFound } from 'next/navigation';
import { publicSiteMetadata, publicSiteOrigin, whatsappContactUrl } from '../public-site';
import { TradePage } from '../trade-page';
import { findTrade, tradePath } from '../trades';

export const dynamic = 'force-dynamic';

interface Context {
  params: Promise<{ metier: string }>;
}

export async function generateMetadata({ params }: Context) {
  const trade = findTrade((await params).metier);
  if (!trade) return {};
  return publicSiteMetadata(publicSiteOrigin(process.env.FIDELEO_PUBLIC_ORIGIN), {
    path: tradePath(trade),
    title: `Carte de fidélité pour ${trade.plural} au Maroc · Fideleoo`,
    description: trade.intro,
  });
}

export default async function TradeRoute({ params }: Context) {
  const trade = findTrade((await params).metier);
  if (!trade) notFound();
  return (
    <TradePage
      trade={trade}
      whatsappUrl={whatsappContactUrl(process.env.FIDELEO_CONTACT_WHATSAPP)}
    />
  );
}
