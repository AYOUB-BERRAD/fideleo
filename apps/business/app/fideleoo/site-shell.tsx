import type { ReactNode } from 'react';
import { trades, tradePath } from './trades';
import './public-site.css';

export function Wordmark() {
  return (
    <span className="site-wordmark">
      fideleoo<span aria-hidden="true">•</span>
    </span>
  );
}

/** Étiquette manuscrite du kit Essaouira. */
export function Tag({ children, tone = 'dark' }: { children: ReactNode; tone?: 'dark' | 'teal' }) {
  return <p className={`site-tag site-tag--${tone}`}>{children}</p>;
}

/** Cadre commun des pages publiques (FID-108) : maquette Essaouira validée le 15/12/2026. */
export function SiteShell({
  children,
  hero,
  whatsappUrl,
  home = false,
}: {
  children: ReactNode;
  hero: ReactNode;
  whatsappUrl: string | null;
  /** L'accueil garde l'en-tête à l'écran et place la scène en 3D sous lui (FID-111). */
  home?: boolean;
}) {
  return (
    <div className={home ? 'site site--home' : 'site'}>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      <link
        rel="stylesheet"
        precedence="default"
        href="https://fonts.googleapis.com/css2?family=Anton&family=Caveat:wght@700&family=Inter:wght@400;500;600;700&display=swap"
      />
      <a className="site-skip" href="#contenu">
        Aller au contenu principal
      </a>
      <div className="site-top">
        <header className="site-header">
          <a href="/fideleoo" aria-label="Fideleoo, accueil">
            <Wordmark />
          </a>
          <nav aria-label="Navigation du site">
            <a href="/fideleoo#fonctionnalites">Fonctionnalités</a>
            <a href="/fideleoo#etapes">Comment ça marche</a>
            <a href="/fideleoo#tarifs">Tarifs</a>
            <a href="/fideleoo#questions">FAQ</a>
          </nav>
          <div className="site-header__actions">
            <a className="site-header__login" href="/connexion">
              Connexion
            </a>
            <a className="site-button site-button--small" href="/inscription">
              Commencer
            </a>
          </div>
        </header>
        {hero}
      </div>
      <main id="contenu" tabIndex={-1}>
        {children}
      </main>
      <footer className="site-footer">
        <div className="site-wrap site-footer__grid">
          <div>
            <Wordmark />
            <p className="site-hand">La fidélité, version marocaine.</p>
          </div>
          <nav aria-label="Produit">
            <h2>Produit</h2>
            <a href="/fideleoo#fonctionnalites">Fonctionnalités</a>
            <a href="/fideleoo#etapes">Comment ça marche</a>
            <a href="/fideleoo#tarifs">Tarifs</a>
            <a href="/discover">Les commerces</a>
          </nav>
          <nav aria-label="Métiers">
            <h2>Métiers</h2>
            {trades.map((trade) => (
              <a key={trade.slug} href={tradePath(trade)}>
                {trade.name}
              </a>
            ))}
          </nav>
          <nav aria-label="Informations">
            <h2>Informations</h2>
            <a href="/confidentialite">Confidentialité</a>
            <a href="/conditions">Conditions</a>
            {whatsappUrl && (
              <a href={whatsappUrl} rel="noreferrer">
                WhatsApp
              </a>
            )}
          </nav>
        </div>
      </footer>
    </div>
  );
}

export function FinalCall({
  title,
  whatsappUrl,
}: {
  title: ReactNode;
  whatsappUrl: string | null;
}) {
  return (
    <section className="site-section site-section--teal site-final" aria-labelledby="fin-titre">
      <div className="site-wrap">
        <Tag>sans appli pour tes clients</Tag>
        <h2 id="fin-titre">{title}</h2>
        <div className="site-actions">
          <a className="site-button" href="/inscription">
            Créer ma carte <span aria-hidden="true">→</span>
          </a>
          {whatsappUrl && (
            <a className="site-button site-button--outline" href={whatsappUrl} rel="noreferrer">
              Parler sur WhatsApp
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
