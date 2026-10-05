import { PublicHome } from './public-home';
import { publicSiteMetadata, publicSiteOrigin } from './public-site';
import './public-site.css';

export function generateMetadata() {
  return publicSiteMetadata(publicSiteOrigin(process.env.FIDELEO_PUBLIC_ORIGIN));
}

export default function PublicPage() {
  return <PublicHome />;
}
