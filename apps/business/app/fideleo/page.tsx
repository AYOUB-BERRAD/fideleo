import { readPublicOffers } from './offers';
import { PublicHome } from './public-home';
import { publicSiteMetadata, publicSiteOrigin, whatsappContactUrl } from './public-site';

// Les offres publiées et le contact viennent du serveur, pas de la compilation.
export const dynamic = 'force-dynamic';

export function generateMetadata() {
  return publicSiteMetadata(publicSiteOrigin(process.env.FIDELEO_PUBLIC_ORIGIN));
}

export default async function PublicPage() {
  return (
    <PublicHome
      offers={await readPublicOffers()}
      whatsappUrl={whatsappContactUrl(process.env.FIDELEO_CONTACT_WHATSAPP)}
    />
  );
}
