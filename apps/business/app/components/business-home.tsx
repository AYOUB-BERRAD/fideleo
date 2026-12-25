import Link from 'next/link';
import type { ShellUser } from './business-app-shell-client';
import { Icon, type IconName } from './icons';
import { NoBusinessState } from './no-business-state';

const spaces: Array<{
  href: string;
  title: string;
  description: string;
  icon: IconName;
}> = [
  {
    href: '/operations',
    title: 'Poste de caisse',
    description: 'Scannez la carte d’un client, enregistrez son passage, remettez sa récompense.',
    icon: 'operations',
  },
  {
    href: '/resultats',
    title: 'Résultats',
    description: 'Suivez vos passages, clients actifs, retours et récompenses remises.',
    icon: 'engagement',
  },
  {
    href: '/affiches',
    title: 'Affiches QR',
    description:
      'Imprimez l’affiche à poser près de la caisse : vos clients scannent et ont leur carte.',
    icon: 'operations',
  },
  {
    href: '/caisses',
    title: 'Caisses',
    description: 'Donnez accès à la caisse à vos employés, avec un lien et un code.',
    icon: 'operations',
  },
  {
    href: '/rewards',
    title: 'Récompenses',
    description: 'Changez ce que vos clients gagnent et le stock de chaque magasin.',
    icon: 'rewards',
  },
  {
    href: '/customers',
    title: 'Clients',
    description: 'Retrouvez vos clients, leurs passages et leurs notes.',
    icon: 'customers',
  },
  {
    href: '/messages',
    title: 'Message aux clients',
    description: 'Envoyez une offre ou une information sur la carte de vos clients.',
    icon: 'engagement',
  },
  {
    href: '/horaires',
    title: 'Horaires',
    description: 'Mettez à jour les heures d’ouverture de vos magasins.',
    icon: 'settings',
  },
];

export function BusinessHome({
  user,
  hasBusiness = true,
}: {
  user: ShellUser;
  hasBusiness?: boolean;
}) {
  const greeting = user.firstName || user.email;
  if (!hasBusiness)
    return (
      <div className="business-screen">
        <h1>Bonjour {greeting}</h1>
        <NoBusinessState />
      </div>
    );
  return (
    <div className="business-home">
      <section className="business-home__hero" aria-labelledby="business-home-title">
        <p className="page-header__eyebrow">Vue d’ensemble</p>
        <h1 id="business-home-title">Bonjour {greeting}</h1>
        <p className="business-home__intro">
          Pilotez votre programme de fidélité depuis un seul espace.
        </p>
        <div className="business-home__actions" aria-label="Actions principales">
          <Link className="business-home__action business-home__action--primary" href="/operations">
            Ouvrir le poste de caisse
            <Icon name="arrow" width="18" height="18" />
          </Link>
          <Link className="business-home__action" href="/affiches">
            Imprimer mon affiche QR
            <Icon name="arrow" width="18" height="18" />
          </Link>
        </div>
      </section>

      <section aria-labelledby="business-spaces-title">
        <div className="section-heading">
          <div>
            <h2 id="business-spaces-title">Votre espace Business</h2>
            <p>Tout ce dont vous avez besoin au comptoir et pour animer votre fidélité.</p>
          </div>
        </div>
        <div className="app-card-grid">
          {spaces.map((space) => (
            <Link className="app-card" href={space.href} key={space.href}>
              <div className="app-card__top">
                <span className="app-card__icon">
                  <Icon name={space.icon} width="23" height="23" />
                </span>
                <Icon name="arrow" width="20" height="20" />
              </div>
              <div>
                <h3>{space.title}</h3>
                <p>{space.description}</p>
              </div>
              <span className="app-card__cta">
                Ouvrir
                <Icon name="arrow" width="16" height="16" />
              </span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
