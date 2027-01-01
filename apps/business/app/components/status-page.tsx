import type { ReactNode } from 'react';
import styles from './status-page.module.css';

/** Écran d'arrêt commun (adresse inconnue, erreur inattendue), sans aucun détail technique. */
export function StatusPage({
  title,
  text,
  action,
  home = '/',
}: {
  title: string;
  text: string;
  action?: ReactNode;
  /** Page publique pour un visiteur sans session, que `/` renverrait à la connexion. */
  home?: '/' | '/fideleoo';
}) {
  return (
    <main className={styles.page}>
      <p className={styles.brand}>
        fideleoo<span aria-hidden="true">•</span>
      </p>
      <h1>{title}</h1>
      <p>{text}</p>
      <div className={styles.actions}>
        {action}
        <a href={home}>Retour à l’accueil</a>
      </div>
    </main>
  );
}
