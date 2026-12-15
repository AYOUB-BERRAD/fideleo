import { redirect } from 'next/navigation';
import { readOnboarding, readSituation } from '../_lib/flow';
import { BackLink, Progress } from '../_lib/progress';
import styles from '../inscription.module.css';
import { BusinessFormView } from './business-form';

export const dynamic = 'force-dynamic';

/** Écran 2 sur 4 (FID-81) : ton commerce. Reprend une inscription commencée au lieu d'en créer une autre. */
export default async function SignupBusinessPage() {
  const situation = await readSituation();
  const owned = situation.owned[0];
  if (owned) {
    const { onboarding } = await readOnboarding(owned.tenantId);
    redirect(
      onboarding.status === 'COMPLETED'
        ? '/'
        : `/inscription/carte?tenantId=${encodeURIComponent(owned.tenantId)}`,
    );
  }
  const pending = situation.pending[0] ?? null;
  return (
    <main className={styles.screen}>
      <div className={styles.body}>
        <BackLink href="/inscription" />
        <Progress step={2} />
        <h1 className={styles.title}>
          Parle-nous de
          <br />
          ton commerce
        </h1>
        <BusinessFormView resumeName={pending?.tenantName ?? null} />
      </div>
    </main>
  );
}
