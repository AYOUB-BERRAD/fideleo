import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { OperationsConsole } from '../operations/operations-console';
import { isTerminalCredential, TERMINAL_COOKIE } from './_lib/terminal';
import styles from './caisse.module.css';

export const dynamic = 'force-dynamic';

/** Console d'une caisse activée (FID-80) : scanner, créditer, remettre une récompense. */
export default async function TerminalPage() {
  if (!isTerminalCredential((await cookies()).get(TERMINAL_COOKIE)?.value))
    redirect('/caisse/activer');
  return (
    <main className={styles.screen}>
      <header className={styles.top}>
        <span className={styles.brand}>
          Caisse<span className={styles.dot}>•</span>
        </span>
        <form method="post" action="/caisse/api/sortie">
          <button type="submit" className={styles.ghost}>
            Oublier cette caisse
          </button>
        </form>
      </header>
      <section className={styles.console} aria-label="Console de caisse">
        <OperationsConsole />
      </section>
    </main>
  );
}
