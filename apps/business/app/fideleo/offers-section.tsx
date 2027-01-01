import type { PublicOffersResponse } from '@fideleo/contracts';
import { periodTotalMad } from './offers';
import { Tag } from './site-shell';

const number = new Intl.NumberFormat('fr-FR');

export function OffersSection({ offers }: { offers: PublicOffersResponse | null }) {
  const plans = offers?.offers ?? [];
  return (
    <section
      id="tarifs"
      className="site-section site-section--cream"
      aria-labelledby="tarifs-titre"
    >
      <div className="site-wrap">
        <Tag tone="teal">pas de surprise</Tag>
        <h2 id="tarifs-titre">
          Un prix clair,
          <br />
          affiché ici.
        </h2>
        {plans.length === 0 ? (
          <p className="site-lead">
            Les tarifs ne s’affichent pas pour le moment. Tu peux créer ta carte et voir l’offre
            avant de t’engager.
          </p>
        ) : (
          <div
            className={`site-grid ${plans.length === 2 ? 'site-grid--two' : 'site-grid--three'}`}
          >
            {plans.map((plan) => {
              const paid = plan.monthlyPriceMad > 0;
              const limits = [
                plan.maxCustomers === null
                  ? null
                  : `Jusqu’à ${number.format(plan.maxCustomers)} clients`,
                plan.maxStores === null
                  ? null
                  : `${number.format(plan.maxStores)} point${plan.maxStores > 1 ? 's' : ''} de vente`,
              ].filter((value): value is string => value !== null);
              return (
                <article key={plan.code} className="site-panel site-offer">
                  <h3>{plan.name}</h3>
                  <p className="site-offer__price">
                    <b>{number.format(plan.monthlyPriceMad)}</b> DH{paid ? ' / mois' : ''}
                  </p>
                  {paid && offers?.semiannualDiscountPercent ? (
                    <p className="site-note">
                      6 mois :{' '}
                      {number.format(
                        periodTotalMad(plan.monthlyPriceMad, 6, offers.semiannualDiscountPercent),
                      )}{' '}
                      DH
                    </p>
                  ) : null}
                  {paid && offers?.annualDiscountPercent ? (
                    <p className="site-note">
                      12 mois :{' '}
                      {number.format(
                        periodTotalMad(plan.monthlyPriceMad, 12, offers.annualDiscountPercent),
                      )}{' '}
                      DH
                    </p>
                  ) : null}
                  <ul className="site-list">
                    {[...limits, ...plan.features].map((feature) => (
                      <li key={feature}>{feature}</li>
                    ))}
                  </ul>
                  <a className="site-button" href="/inscription">
                    {paid ? 'Créer ma carte' : 'Commencer gratuitement'}
                  </a>
                </article>
              );
            })}
          </div>
        )}
        {offers?.trialDays ? (
          <p className="site-note">{offers.trialDays} jours d’essai pour tout nouveau commerce.</p>
        ) : null}
      </div>
    </section>
  );
}
