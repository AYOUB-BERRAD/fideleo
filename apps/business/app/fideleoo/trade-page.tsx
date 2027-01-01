import { StampCard } from './card-art';
import { FinalCall, SiteShell, Tag } from './site-shell';
import { tradePath, trades, type Trade } from './trades';

/** Une page par métier (FID-108) : même cadre que l'accueil, exemple et usages du métier. */
export function TradePage({
  trade,
  whatsappUrl = null,
}: {
  trade: Trade;
  whatsappUrl?: string | null;
}) {
  return (
    <SiteShell
      whatsappUrl={whatsappUrl}
      hero={
        <section className="site-hero site-wrap" aria-labelledby="titre">
          <div className="site-hero__copy">
            <Tag>Carte de fidélité pour {trade.plural}</Tag>
            <h1 id="titre" className="site-hero__title--trade">
              {trade.title.join(' ')}
            </h1>
            <p className="site-lead">{trade.intro}</p>
            <div className="site-actions">
              <a className="site-button" href="/inscription">
                Créer ma carte <span aria-hidden="true">→</span>
              </a>
              <a className="site-button site-button--outline" href="/fideleoo#etapes">
                Voir comment ça marche
              </a>
            </div>
            <p className="site-hero__note">Gratuit pour commencer · sans matériel à acheter</p>
          </div>
          <div className="site-hero__cards site-hero__cards--one">
            <StampCard {...trade.card} />
            <span className="site-hand">Carte d’exemple</span>
          </div>
        </section>
      }
    >
      <section className="site-section site-section--cream" aria-labelledby="constat">
        <div className="site-wrap">
          <Tag tone="teal">le constat</Tag>
          <h2 id="constat">Ce que tu perds aujourd’hui</h2>
          <p className="site-lead">{trade.problem}</p>
        </div>
      </section>
      <section className="site-section site-section--mist" aria-labelledby="usages">
        <div className="site-wrap">
          <Tag>dans ton commerce</Tag>
          <h2 id="usages">Comment tu t’en sers</h2>
          <ul className="site-grid site-grid--three site-plain">
            {trade.uses.map((use) => (
              <li key={use.title} className="site-panel">
                <h3>{use.title}</h3>
                <p>{use.text}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>
      <section className="site-section site-section--dark" aria-labelledby="reglage">
        <div className="site-wrap">
          <Tag tone="teal">pour bien démarrer</Tag>
          <h2 id="reglage">Le réglage conseillé</h2>
          <p className="site-lead">{trade.advice}</p>
          <p className="site-note">Tu peux changer la règle et la récompense quand tu veux.</p>
        </div>
      </section>
      <section className="site-section" aria-labelledby="autres">
        <div className="site-wrap">
          <h2 id="autres">Un autre métier ?</h2>
          <ul className="site-trades site-trades--compact">
            {trades
              .filter((item) => item.slug !== trade.slug)
              .map((item) => (
                <li key={item.slug}>
                  <a href={tradePath(item)}>
                    <strong>{item.name}</strong>
                  </a>
                </li>
              ))}
          </ul>
        </div>
      </section>
      <FinalCall title="Prêt à faire revenir tes clients ?" whatsappUrl={whatsappUrl} />
    </SiteShell>
  );
}
