import { ActivationForm } from './activation-form';
import styles from '../caisse.module.css';

/** Activation d'une caisse par le lien reçu (`#t=…`) ou par le code `XXXX-XXXX` (FID-80). */
export default function TerminalActivationPage() {
  return (
    <main className={styles.screen}>
      <header className={styles.top}>
        <span className={styles.brand}>
          Caisse<span className={styles.dot}>•</span>
        </span>
      </header>
      <div className={styles.hero}>
        <span className={styles.tag}>sans compte</span>
        <h1 className={styles.title}>
          Ouvre la caisse
          <br />
          de ton commerce
        </h1>
        <p className={styles.lead}>
          Ouvre le lien envoyé par le propriétaire, ou tape le code à 8 caractères qu&apos;il
          t&apos;a donné.
        </p>
      </div>
      <ActivationForm />
    </main>
  );
}
