import Link from 'next/link';
import type { ShellUser } from './business-app-shell-client';
import { Icon, type IconName } from './icons';

const spaces: Array<{
  href: string;
  title: string;
  description: string;
  icon: IconName;
}> = [
  {
    href: '/onboarding',
    title: 'Onboarding',
    description: 'Configurez votre enseigne, votre premier magasin, le programme et son avantage.',
    icon: 'onboarding',
  },
  {
    href: '/operations',
    title: 'Opérations',
    description: 'Accédez au poste quotidien du magasin pour identifier, créditer et remettre.',
    icon: 'operations',
  },
  {
    href: '/resultats',
    title: 'Résultats',
    description: 'Suivez vos passages, clients actifs, retours et récompenses remises.',
    icon: 'engagement',
  },
  {
    href: '/rewards',
    title: 'Rewards',
    description: 'Gérez le catalogue, les versions publiées et les stocks par magasin.',
    icon: 'rewards',
  },
  {
    href: '/integrations/pos',
    title: 'Intégrations POS',
    description: 'Suivez vos connexions caisse, mappings explicites et diagnostics existants.',
    icon: 'integrations',
  },
  {
    href: '/settings',
    title: 'Paramètres',
    description: 'Consultez votre contexte autorisé et les informations de confidentialité.',
    icon: 'settings',
  },
];

export function BusinessHome({ user }: { user: ShellUser }) {
  const greeting = user.firstName || user.email;
  return (
    <div className="business-home">
      <section className="business-home__hero" aria-labelledby="business-home-title">
        <p className="page-header__eyebrow">Vue d’ensemble</p>
        <h1 id="business-home-title">Bonjour {greeting}</h1>
        <p className="business-home__intro">
          Pilotez votre programme de fidélité depuis un seul espace.
        </p>
        <div className="business-home__actions" aria-label="Actions principales">
          <Link className="business-home__action business-home__action--primary" href="/onboarding">
            Configurer mon enseigne
            <Icon name="arrow" width="18" height="18" />
          </Link>
          <Link className="business-home__action" href="/operations">
            Ouvrir les opérations
            <Icon name="arrow" width="18" height="18" />
          </Link>
        </div>
      </section>

      <section aria-labelledby="business-spaces-title">
        <div className="section-heading">
          <div>
            <h2 id="business-spaces-title">Votre espace Business</h2>
            <p>Accédez directement aux capacités déjà disponibles.</p>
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
