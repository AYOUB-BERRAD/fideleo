import { redirect } from 'next/navigation';
import { readOnboarding, readSituation } from '../_lib/flow';
import { BackLink, Progress } from '../_lib/progress';
import styles from '../inscription.module.css';
import { CardFormView } from './card-form';

export const dynamic = 'force-dynamic';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Écran 3 sur 4 (FID-81) : ta carte de fidélité, puis mise en ligne. */
export default async function SignupCardPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string }>;
}) {
  const { tenantId = '' } = await searchParams;
  if (!uuid.test(tenantId)) redirect('/inscription/commerce');
  const situation = await readSituation();
  const tenant = situation.owned.find((item) => item.tenantId === tenantId);
  if (!tenant) redirect('/inscription/commerce');
  const { onboarding } = await readOnboarding(tenantId);
  if (onboarding.status === 'COMPLETED')
    redirect(`/inscription/prete?tenantId=${encodeURIComponent(tenantId)}`);
  return (
    <main className={styles.screen}>
      <div className={styles.body}>
        <BackLink href="/inscription/commerce" />
        <Progress step={3} />
        <h1 className={styles.title}>
          Ta carte
          <br />
          de fidélité
        </h1>
        <CardFormView tenantId={tenantId} businessName={tenant.tenantName} />
      </div>
    </main>
  );
}
