import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { isCardOnline, readOnboarding, readSituation } from '../_lib/flow';
import { Progress } from '../_lib/progress';
import { QrCode } from '../_lib/qr';
import { joinUrl, posterLine, whatsappShareUrl } from '../_lib/signup';
import styles from '../inscription.module.css';
import { PrintButton } from './print-button';
import { PublishForm } from './publish-form';

export const dynamic = 'force-dynamic';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Origine publique des liens d'adhésion : JOIN_PUBLIC_ORIGIN (FID-79), sinon l'hôte appelé. */
async function publicOrigin(): Promise<string> {
  const configured = (process.env.JOIN_PUBLIC_ORIGIN ?? '').replace(/\/+$/u, '');
  if (configured) return configured;
  const list = await headers();
  const host = list.get('x-forwarded-host') ?? list.get('host') ?? 'localhost:3000';
  const protocol =
    list.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  return `${protocol}://${host}`;
}

/** Écran 4 sur 4 (FID-81) : la carte est en ligne, affiche à imprimer et à partager. */
export default async function SignupReadyPage({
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
  const storeId = onboarding.resources.storeId;
  if (onboarding.status !== 'COMPLETED' || !storeId)
    redirect(`/inscription/carte?tenantId=${encodeURIComponent(tenantId)}`);
  if (!(await isCardOnline(tenantId, storeId)))
    return (
      <main className={`${styles.screen} ${styles.dark}`}>
        <div className={styles.body}>
          <Progress step={4} bright />
          <span className={styles.tagTurquoise}>dernière étape</span>
          <h1 className={`${styles.title} ${styles.yellow}`}>
            Mets ta carte
            <br />
            en ligne
          </h1>
          <p className={`${styles.lead} ${styles.muted}`}>
            Ta carte est créée. Confirme ces informations pour que tes clients puissent la scanner :
            ton affiche arrive juste après.
          </p>
          <PublishForm tenantId={tenantId} />
        </div>
      </main>
    );
  const url = joinUrl(await publicOrigin(), storeId);
  const line = posterLine(onboarding.draft);
  return (
    <main className={`${styles.screen} ${styles.dark}`}>
      <div className={styles.body}>
        <div className={styles.noPrint}>
          <Progress step={4} bright />
        </div>
        <span className={`${styles.tagTurquoise} ${styles.noPrint}`}>bravo !</span>
        <h1 className={`${styles.title} ${styles.yellow} ${styles.noPrint}`}>
          Ta carte
          <br />
          est en ligne
        </h1>
        <p className={`${styles.lead} ${styles.muted} ${styles.noPrint}`}>
          Imprime cette affiche et pose-la sur le comptoir. Tes clients scannent, la carte
          s&apos;ajoute.
        </p>
        <section className={styles.poster} aria-label="Affiche à imprimer">
          <span className={styles.posterTitle}>
            Scanne,
            <br />
            c&apos;est ta carte fidélité
          </span>
          <div className={styles.qr}>
            <QrCode value={url} label={`QR code de ${tenant.tenantName}`} />
          </div>
          <span className={styles.posterLine}>
            {tenant.tenantName}
            {line ? ` · ${line}` : ''}
          </span>
        </section>
        <div className={styles.spacer} />
        <div className={`${styles.body} ${styles.noPrint}`} style={{ padding: 0, flex: 0 }}>
          <PrintButton className={styles.buttonYellow} />
          <a
            className={styles.buttonOutline}
            href={whatsappShareUrl(tenant.tenantName, url)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Partager sur WhatsApp
          </a>
          <a className={styles.link} href="/caisses">
            Ouvrir la caisse →
          </a>
        </div>
      </div>
    </main>
  );
}
