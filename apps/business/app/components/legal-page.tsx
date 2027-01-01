import type { ReactNode } from 'react';
import type { LegalOperator } from '../_lib/legal';
import styles from './legal-page.module.css';

export function LegalPage({
  title,
  operator,
  children,
}: {
  title: string;
  operator: LegalOperator;
  children: ReactNode;
}) {
  return (
    <main className={styles.page}>
      <nav className={styles.nav} aria-label="Pages légales">
        <a href="/fideleoo">Fideleoo</a>
        <a href="/confidentialite">Confidentialité</a>
        <a href="/conditions">Conditions</a>
      </nav>
      <h1>{title}</h1>
      {children}
      <h2>Éditeur et contact</h2>
      {operator.name ? (
        <ul>
          <li>{operator.name}</li>
          {operator.address ? <li>{operator.address}</li> : null}
          {operator.registration ? <li>{operator.registration}</li> : null}
          {operator.cndp ? <li>CNDP : {operator.cndp}</li> : null}
          {operator.host ? <li>Hébergement : {operator.host}</li> : null}
          {operator.email ? (
            <li>
              <a href={`mailto:${operator.email}`}>{operator.email}</a>
            </li>
          ) : null}
        </ul>
      ) : (
        <p>Les coordonnées de l’éditeur seront publiées ici avant l’ouverture du service.</p>
      )}
    </main>
  );
}
