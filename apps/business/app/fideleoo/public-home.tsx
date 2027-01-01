import type { PublicOffersResponse } from '@fideleo/contracts';
import { CalculatorPanel } from './calculator-panel';
import { HeroForm } from './hero-form';
import { OffersSection } from './offers-section';
import { SiteShell } from './site-shell';
import { Story } from './story';
import type { SampleCard } from './story-art';
import { tradePath, trades } from './trades';
import './home.css';

// La carte du café raconte l'histoire ; les autres métiers forment l'éventail.
const [main, ...others] = trades.map((trade) => trade.card) as [SampleCard, ...SampleCard[]];

const features = [
  {
    title: 'Une carte qu’on garde',
    tag: 'côté client',
    items: [
      ['Dans le téléphone', 'Une carte Google Wallet, ou une carte web sur iPhone. Aucune appli.'],
      ['Tampons ou points', 'Tu choisis la règle et la récompense de ton commerce.'],
      ['Français, arabe, darija', 'Le client lit sa carte et son inscription dans sa langue.'],
    ],
  },
  {
    title: 'Zéro attente en caisse',
    tag: 'côté comptoir',
    items: [
      ['Scan au téléphone', 'N’importe quel téléphone de l’équipe devient ta caisse.'],
      ['Même sans réseau', 'Les passages sont gardés, puis envoyés au retour de la connexion.'],
      ['Récompense sécurisée', 'Un code à 4 chiffres, utilisable une seule fois.'],
    ],
  },
  {
    title: 'Ça tourne tout seul',
    tag: 'relances et chiffres',
    items: [
      ['Relances sur la carte', 'Bienvenue, récompense prête, client absent, anniversaire.'],
      ['Avis Google honnêtes', 'Une invitation après la visite, jamais en échange d’un cadeau.'],
      ['Tableau de bord', 'Passages, clients qui reviennent, récompenses : des faits mesurés.'],
    ],
  },
] as const;
const questions = [
  [
    'Mes clients doivent-ils télécharger une appli ?',
    'Non. Ils scannent ton QR, se connectent avec Google, Apple ou leur e-mail, et la carte est prête.',
  ],
  [
    'Ça marche sur iPhone et Android ?',
    'Oui. Sur Android, la carte s’ajoute à Google Wallet. Sur iPhone, elle s’ouvre dans le navigateur, avec le même QR à montrer en caisse.',
  ],
  [
    'Est-ce que je vois qui sont mes clients ?',
    'Oui. Ta fiche client réunit les passages, les récompenses et les notes de ton équipe. Tu ne vois que tes clients, et aucun autre commerce ne voit les tiens.',
  ],
  [
    'Que se passe-t-il si mon client change de téléphone ?',
    'Il scanne de nouveau ton QR et se connecte avec le même compte. Il retrouve sa carte et ses tampons.',
  ],
  [
    'Et si la connexion coupe ?',
    'La caisse garde les passages pendant 24 heures et les envoie au retour du réseau. Les récompenses, elles, demandent une connexion.',
  ],
  [
    'Pourquoi pas de cadeau contre un avis Google ?',
    'Parce que Google l’interdit et peut supprimer tes avis. Fideleoo invite chaque client à donner son avis, librement.',
  ],
  [
    'Les points valent-ils de l’argent ?',
    'Non. Ils servent seulement à obtenir les récompenses de ton commerce. Fideleoo ne gère aucun paiement de tes clients.',
  ],
] as const;

export function PublicHome({
  offers = null,
  whatsappUrl = null,
}: {
  offers?: PublicOffersResponse | null;
  whatsappUrl?: string | null;
}) {
  return (
    <SiteShell home whatsappUrl={whatsappUrl} hero={<Story main={main} others={others} />}>
      <section
        id="metiers"
        className="site-section site-section--cream"
        aria-labelledby="metiers-titre"
      >
        <div className="site-wrap">
          <h2 id="metiers-titre">Tes clients peuvent revenir.</h2>
          <ul className="home-trades">
            {trades.map((trade) => (
              <li key={trade.slug}>
                <a href={tradePath(trade)}>
                  <strong>{trade.name}</strong>
                  <span>
                    {trade.card.stamps} passages = {trade.card.reward.toLowerCase()}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="site-section site-section--teal" aria-labelledby="calcul">
        <div className="site-wrap">
          <h2 id="calcul">Et s’ils passaient un peu plus ?</h2>
          <CalculatorPanel />
        </div>
      </section>

      <section
        id="fonctionnalites"
        className="site-section site-section--mist"
        aria-labelledby="fonctions"
      >
        <div className="site-wrap">
          <h2 id="fonctions">Tout pour garder tes clients</h2>
          <div>
            {features.map((group) => (
              <div key={group.title} className="home-feature">
                <div>
                  <h3>{group.title}</h3>
                  <p className="site-hand">{group.tag}</p>
                </div>
                <ul>
                  {group.items.map(([title, text]) => (
                    <li key={title}>
                      <strong>{title}</strong>
                      <p>{text}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      <OffersSection offers={offers} />

      <section id="questions" className="site-section home-half" aria-labelledby="faq">
        <div className="site-wrap home-split">
          <h2 id="faq">Les questions qu’on nous pose</h2>
          <div className="site-faq">
            {questions.map(([question, answer], index) => (
              <details key={question} open={index === 0}>
                <summary>{question}</summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="site-section home-final" aria-labelledby="fin-titre">
        <div className="site-wrap">
          <h2 id="fin-titre">Prêt à les faire revenir ?</h2>
          <HeroForm />
          <p className="site-hand">Gratuit pour commencer, sans matériel à acheter</p>
          {whatsappUrl && (
            <a className="site-button site-button--outline" href={whatsappUrl} rel="noreferrer">
              Parler sur WhatsApp
            </a>
          )}
        </div>
      </section>
    </SiteShell>
  );
}
