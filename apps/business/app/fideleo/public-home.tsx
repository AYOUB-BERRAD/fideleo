import type { PublicOffersResponse } from '@fideleo/contracts';
import { CalculatorPanel } from './calculator-panel';
import { PointsCard, StampCard } from './card-art';
import { HeroForm } from './hero-form';
import { OffersSection } from './offers-section';
import { FinalCall, SiteShell, Tag } from './site-shell';
import { tradePath, trades } from './trades';

const without = [
  'Cartes en carton perdues ou oubliées à la maison',
  'Aucune idée de qui revient, ni quand',
  'Un client qui part sans que tu le voies',
  'Un habitué traité comme un inconnu',
];
const withFideleo = [
  'La carte vit dans le téléphone, toujours sur eux',
  'Chaque passage est compté au scan',
  'Une relance part quand un client ne vient plus',
  'Tu reconnais tes habitués et tu les récompenses',
];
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
const steps = [
  ['Crée ta carte', 'Ta règle, ta récompense. Quelques minutes depuis ton téléphone.'],
  ['Affiche ton QR', 'L’affiche est prête à imprimer. Le client la scanne et prend sa carte.'],
  ['Scanne et récompense', 'À chaque passage, un scan. La récompense se débloque toute seule.'],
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
    'Parce que Google l’interdit et peut supprimer tes avis. Fideleo invite chaque client à donner son avis, librement.',
  ],
  [
    'Les points valent-ils de l’argent ?',
    'Non. Ils servent seulement à obtenir les récompenses de ton commerce. Fideleo ne gère aucun paiement de tes clients.',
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
    <SiteShell
      whatsappUrl={whatsappUrl}
      hero={
        <section className="site-hero site-wrap" aria-labelledby="titre">
          <div className="site-hero__copy">
            <Tag>Sans appli pour tes clients</Tag>
            <h1 id="titre">Tes clients reviennent. Toujours.</h1>
            <p className="site-lead">
              Une carte de fidélité dans leur téléphone. Ils scannent ton QR, tu scannes leur carte,
              et la récompense se débloque.
            </p>
            <HeroForm />
            <div className="site-actions">
              <a className="site-button site-button--outline" href="#etapes">
                Voir comment ça marche
              </a>
            </div>
            <p className="site-hero__note">Gratuit pour commencer · sans matériel à acheter</p>
          </div>
          <div className="site-hero__cards">
            <PointsCard />
            <StampCard business="Café Atlas" stamps={10} filled={6} reward="Café offert" />
            <span className="site-hand">Cartes d’exemple</span>
          </div>
        </section>
      }
    >
      <ul className="site-band" aria-label="L’essentiel">
        <li className="site-hand">Pourquoi pas toi ?</li>
        {['Carte sans appli', 'Scan en caisse', 'Récompenses', 'Relances', 'Avis Google'].map(
          (item) => (
            <li key={item}>{item}</li>
          ),
        )}
      </ul>

      <section className="site-section site-section--cream" aria-labelledby="constat">
        <div className="site-wrap">
          <Tag tone="teal">le constat</Tag>
          <h2 id="constat">Tes clients passent. Ils ne reviennent pas assez.</h2>
          <div className="site-grid site-grid--two">
            <div className="site-panel">
              <h3>Sans Fideleo</h3>
              <ul className="site-list site-list--no">
                {without.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <div className="site-panel site-panel--dark">
              <h3>Avec Fideleo</h3>
              <ul className="site-list">
                {withFideleo.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </section>

      <section className="site-section site-section--teal" aria-labelledby="calcul">
        <div className="site-wrap">
          <Tag>fais le calcul</Tag>
          <h2 id="calcul">Et si tes habitués passaient un peu plus ?</h2>
          <CalculatorPanel />
        </div>
      </section>

      <section id="metiers" className="site-section" aria-labelledby="metiers-titre">
        <div className="site-wrap">
          <Tag tone="teal">c’est pour toi si…</Tag>
          <h2 id="metiers-titre">Tes clients peuvent revenir.</h2>
          <ul className="site-trades">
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

      <section
        id="fonctionnalites"
        className="site-section site-section--mist"
        aria-labelledby="fonctions"
      >
        <div className="site-wrap">
          <Tag>tout est dedans</Tag>
          <h2 id="fonctions">Tout pour garder tes clients</h2>
          <div className="site-grid site-grid--three">
            {features.map((group) => (
              <div key={group.title} className="site-features">
                <h3>{group.title}</h3>
                <p className="site-hand">{group.tag}</p>
                <ul>
                  {group.items.map(([title, text]) => (
                    <li key={title} className="site-panel">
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

      <section id="etapes" className="site-section site-section--dark" aria-labelledby="trois">
        <div className="site-wrap">
          <Tag tone="teal">simple comme bonjour</Tag>
          <h2 id="trois">Lance-toi en 3 étapes</h2>
          <ol className="site-grid site-grid--three site-steps">
            {steps.map(([title, text], index) => (
              <li key={title}>
                <span aria-hidden="true">0{index + 1}</span>
                <h3>{title}</h3>
                <p>{text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <OffersSection offers={offers} />

      <section id="questions" className="site-section" aria-labelledby="faq">
        <div className="site-wrap">
          <Tag tone="teal">on te répond</Tag>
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

      <FinalCall title="Prêt à faire revenir tes clients ?" whatsappUrl={whatsappUrl} />
    </SiteShell>
  );
}
