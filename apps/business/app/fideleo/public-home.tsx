import { PublicDemo, DemoSymbol } from './demo';
import { Arrow } from './arrow';

function Wordmark() {
  return (
    <span className="public-wordmark">
      fideleo<span aria-hidden="true">•</span>
    </span>
  );
}

const features = [
  {
    number: '01',
    title: 'Un QR personnel',
    text: 'Une identité client, et des adhésions que chacun choisit. En magasin, le QR facilite la reconnaissance du membre.',
  },
  {
    number: '02',
    title: 'Points ou visites',
    text: 'Chaque enseigne définit son programme. Le client retrouve sa progression et les règles qui lui donnent du sens.',
  },
  {
    number: '03',
    title: 'Des récompenses claires',
    text: 'Un avantage, ses conditions et une remise en magasin. Chaque récompense reste liée à son enseigne.',
  },
  {
    number: '04',
    title: 'Customer 360',
    text: 'Une vue de la relation client propre à votre enseigne, avec historique, consentements et notes de votre équipe.',
    upcoming: true,
  },
  {
    number: '05',
    title: 'Campagnes & avis Google',
    text: 'Des communications consenties et des invitations neutres à donner un avis, sans récompense liée à cet avis.',
    upcoming: true,
  },
  {
    number: '06',
    title: 'Analytics',
    text: 'Comprendre la fidélité et comparer les magasins autorisés, avec des indicateurs expliqués et datés.',
    upcoming: true,
  },
];

export function PublicHome() {
  return (
    <div className="public-site">
      <a className="public-skip" href="#public-main">
        Aller au contenu principal
      </a>
      <header className="public-header">
        <a href="#top" aria-label="Fideleo, haut de page">
          <Wordmark />
        </a>
        <nav aria-label="Navigation du site">
          <a href="#experiences">Les expériences</a>
          <a href="#fonctionnalites">La fidélité Fideleo</a>
          <a href="/discover">Les commerces</a>
          <a href="#questions">Vos questions</a>
        </nav>
        <a className="public-header__business" href="/sign-in">
          Espace Business <Arrow />
        </a>
      </header>
      <main id="public-main" tabIndex={-1}>
        <section id="top" className="public-hero" aria-labelledby="public-title">
          <div className="public-hero__copy">
            <p className="public-eyebrow">
              <span aria-hidden="true" /> Pour les commerces au Maroc
            </p>
            <h1 id="public-title">
              Une visite.
              <br />
              Le début d’une
              <br />
              <em>relation.</em>
            </h1>
            <p className="public-hero__intro">
              Vos clients ont leurs habitudes. Donnez-leur une place dans votre commerce, avec une
              fidélité simple à vivre et à piloter.
            </p>
            <div className="public-hero__actions">
              <a className="public-button" href="#demonstration">
                Voir la démonstration <Arrow />
              </a>
              <a className="public-text-link" href="#experiences">
                Découvrir les deux expériences <span aria-hidden="true">↓</span>
              </a>
            </div>
            <p className="public-hero__note">
              QR personnel · Points ou visites · Récompenses par enseigne
            </p>
          </div>
          <div className="public-hero__visual" aria-label="Illustration de la fidélité Fideleo">
            <div className="public-hero__orbit public-hero__orbit--one" />
            <div className="public-hero__orbit public-hero__orbit--two" />
            <p className="public-hero__visual-label">Un lien qui se cultive.</p>
            <div className="public-hero__card">
              <span className="public-hero__card-top">
                <Wordmark />
                <span>Votre fidélité</span>
              </span>
              <div className="public-hero__gift">
                <DemoSymbol kind="gift" />
              </div>
              <strong>
                Vos passages.
                <br />
                Vos petits privilèges.
              </strong>
              <span className="public-hero__card-bottom">
                Votre commerce, vos avantages <Arrow />
              </span>
            </div>
            <div className="public-hero__qr">
              <DemoSymbol kind="qr" />
              <div>
                <strong>Un geste en magasin.</strong>
                <span>Une relation, dans la durée.</span>
              </div>
            </div>
            <span className="public-hero__illustration">Illustration · QR non utilisable</span>
          </div>
        </section>

        <section id="experiences" className="public-section" aria-labelledby="experiences-title">
          <div className="public-section-heading">
            <div>
              <p className="public-eyebrow">Deux expériences, une relation</p>
              <h2 id="experiences-title">
                Simple pour vos clients.
                <br />
                Précieux pour votre commerce.
              </h2>
            </div>
            <p className="public-section-intro">
              Du café de quartier à l’enseigne multi-magasins, chaque commerce garde son identité,
              ses règles et sa relation client.
            </p>
          </div>
          <div className="public-experiences">
            <article className="public-experience public-experience--client">
              <p className="public-eyebrow">Côté client</p>
              <h3>
                Vos fidélités,
                <br />à portée de main.
              </h3>
              <p>
                Un compte pour retrouver les enseignes que vous avez choisi de rejoindre. Une
                progression distincte dans chacune.
              </p>
              <ol>
                <li>Choisissez votre commerce et rejoignez son programme.</li>
                <li>Présentez votre QR personnel lors de votre passage.</li>
                <li>Retrouvez vos points, visites et récompenses, avec leurs conditions.</li>
              </ol>
              <a className="public-text-link" href="#demonstration">
                Explorer le parcours client <Arrow />
              </a>
            </article>
            <article className="public-experience public-experience--business">
              <p className="public-eyebrow">Côté Business</p>
              <h3>
                Votre fidélité.
                <br />À votre image.
              </h3>
              <p>
                Un espace pour configurer votre programme et accompagner votre équipe dans les
                gestes du quotidien.
              </p>
              <ol>
                <li>Définissez vos règles de points ou de visites.</li>
                <li>Accueillez vos membres et enregistrez leurs activités en magasin.</li>
                <li>Gérez vos récompenses et confirmez leur remise.</li>
              </ol>
              <a className="public-text-link" href="/sign-in">
                Accéder à l’espace Business <Arrow />
              </a>
            </article>
          </div>
        </section>

        <section
          id="fonctionnalites"
          className="public-section public-features-section"
          aria-labelledby="features-title"
        >
          <div className="public-section-heading">
            <div>
              <p className="public-eyebrow">Au cœur de Fideleo</p>
              <h2 id="features-title">
                De bonnes raisons
                <br />
                de garder le lien.
              </h2>
            </div>
            <p className="public-section-intro">
              Le parcours de fidélité prend forme. Les outils signalés « En préparation »
              complèteront l’expérience ; ils ne sont pas encore proposés sur ce site.
            </p>
          </div>
          <div className="public-features">
            {features.map((feature) => (
              <article key={feature.number} className="public-feature">
                <div className="public-feature__top">
                  <span>{feature.number}</span>
                  {feature.upcoming && <span className="public-badge">En préparation</span>}
                </div>
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section
          id="demonstration"
          className="public-section public-demo-section"
          aria-labelledby="demo-title"
        >
          <PublicDemo />
        </section>

        <section className="public-principles" aria-labelledby="principles-title">
          <p className="public-eyebrow">Une relation qui vous appartient</p>
          <h2 id="principles-title">
            La fidélité reste
            <br />
            chez votre commerçant.
          </h2>
          <div>
            <p>
              Les points n’ont aucune valeur monétaire. Fideleo n’intègre ni paiement, ni wallet, ni
              monnaie transférable.
            </p>
            <p>
              Chaque enseigne conserve ses propres fidélités. L’historique client d’un commerce
              n’est pas partagé avec les autres enseignes.
            </p>
          </div>
        </section>

        <section
          id="questions"
          className="public-section public-faq"
          aria-labelledby="questions-title"
        >
          <div>
            <p className="public-eyebrow">Tout simplement</p>
            <h2 id="questions-title">
              Vos questions,
              <br />
              nos réponses.
            </h2>
          </div>
          <div className="public-faq__items">
            <details>
              <summary>
                À qui s’adresse Fideleo ?<span aria-hidden="true">+</span>
              </summary>
              <p>
                Aux restaurants, cafés et commerces physiques au Maroc qui souhaitent structurer
                leur fidélité, et aux clients qui veulent retrouver leurs avantages simplement.
              </p>
            </details>
            <details>
              <summary>
                Les points sont-ils partagés entre enseignes ?<span aria-hidden="true">+</span>
              </summary>
              <p>
                Non. Chaque programme est indépendant. Les points et visites ne se transfèrent pas
                entre enseignes et ne se convertissent pas en argent.
              </p>
            </details>
            <details>
              <summary>
                Faut-il rejoindre tous les programmes ?<span aria-hidden="true">+</span>
              </summary>
              <p>
                Non. Le client choisit chaque adhésion. Présenter son QR ne l’inscrit pas
                automatiquement au programme d’un autre commerce.
              </p>
            </details>
            <details>
              <summary>
                La démonstration crée-t-elle un compte ?<span aria-hidden="true">+</span>
              </summary>
              <p>
                Non. La démonstration de cette page est illustrative. Elle ne crée aucun compte, ne
                collecte aucun contact et n’ajoute ni points ni visites à un programme réel.
              </p>
            </details>
            <details>
              <summary>
                Toutes les fonctionnalités sont-elles disponibles ?<span aria-hidden="true">+</span>
              </summary>
              <p>
                Cette page présente le projet Fideleo et son parcours de fidélité. Customer 360, les
                campagnes, les invitations aux avis Google et les analytics sont signalés en
                préparation. Leur présentation ne constitue pas une annonce de disponibilité.
              </p>
            </details>
          </div>
        </section>

        <section className="public-final" aria-labelledby="final-title">
          <p className="public-eyebrow">La prochaine visite commence ici</p>
          <h2 id="final-title">
            Imaginez la fidélité
            <br />
            dans votre commerce.
          </h2>
          <a className="public-button" href="#demonstration">
            Voir la démonstration <Arrow />
          </a>
        </section>
      </main>
      <footer className="public-footer">
        <a href="#top" aria-label="Fideleo, haut de page">
          <Wordmark />
        </a>
        <p>La fidélité, simplement.</p>
        <nav aria-label="Liens de pied de page">
          <a href="#experiences">Les expériences</a>
          <a href="/discover">Les commerces</a>
          <a href="#questions">Vos questions</a>
          <a href="/confidentialite">Confidentialité</a>
          <a href="/conditions">Conditions</a>
          <a href="/sign-in">Espace Business</a>
        </nav>
      </footer>
    </div>
  );
}
