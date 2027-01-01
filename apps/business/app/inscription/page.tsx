import { withAuth } from '@workos-inc/authkit-nextjs';
import { redirect } from 'next/navigation';
import { Progress } from './_lib/progress';
import styles from './inscription.module.css';

export const dynamic = 'force-dynamic';

/**
 * Écran 1 sur 4 (FID-81) : le compte. Google, Apple et le lien par e-mail passent tous par la page
 * d'inscription WorkOS (AuthKit) ; les méthodes proposées se règlent dans le tableau de bord WorkOS.
 */
export default async function SignupAccountPage() {
  const { user } = await withAuth();
  if (user) redirect('/inscription/commerce');
  return (
    <main className={styles.screen}>
      <header className={styles.hero}>
        <span className={styles.brand}>
          fideleoo<span className={styles.dot}>•</span>
        </span>
        <span className={styles.tag}>gratuit pour commencer</span>
        <h1 className={styles.heroTitle}>
          Crée ton
          <br />
          espace
          <br />
          commerçant
        </h1>
        <p className={styles.lead}>5 minutes, 4 étapes, et ta carte de fidélité est en ligne.</p>
      </header>
      <div className={styles.body}>
        <Progress step={1} />
        <a className={styles.buttonLight} href="/inscription/compte">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#04191B"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 12h8" />
          </svg>
          Continuer avec Google
        </a>
        <a className={styles.button} href="/inscription/compte">
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M12 7c-2-2-6-1-6 4s3 9 6 9 6-4 6-9-4-6-6-4z" />
            <path d="M12 7c0-2 1-3 3-4" />
          </svg>
          Continuer avec Apple
        </a>
        <div className={styles.or}>ou</div>
        <form
          method="get"
          action="/inscription/compte"
          className={styles.body}
          style={{ padding: 0 }}
        >
          <label className={styles.field}>
            Ton e-mail
            <input
              className={styles.input}
              type="email"
              name="email"
              autoComplete="email"
              inputMode="email"
              required
              placeholder="contact@cafeatlas.ma"
            />
          </label>
          <div className={styles.spacer} />
          <button type="submit" className={styles.buttonTurquoise}>
            Recevoir mon lien de connexion
          </button>
        </form>
        <span className={styles.small}>
          Déjà inscrit ? <a href="/sign-in">Se connecter</a>
        </span>
      </div>
    </main>
  );
}
