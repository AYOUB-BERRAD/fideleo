import styles from '../inscription.module.css';

/** Barre d'étapes « ÉTAPE n SUR 4 » de la planche Essaouira. */
export function Progress({ step, bright = false }: { step: 1 | 2 | 3 | 4; bright?: boolean }) {
  return (
    <div className={styles.progress}>
      <div className={styles.bars} aria-hidden="true">
        {[1, 2, 3, 4].map((index) => (
          <span
            key={index}
            className={index <= step ? (bright ? styles.barBright : styles.barDone) : styles.bar}
          />
        ))}
      </div>
      <span className={styles.step}>ÉTAPE {step} SUR 4</span>
    </div>
  );
}

export function BackLink({ href }: { href: string }) {
  return (
    <a href={href} aria-label="Retour" className={styles.back}>
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="#04191B"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M15 18l-6-6 6-6" />
      </svg>
    </a>
  );
}
