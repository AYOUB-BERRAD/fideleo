'use client';

import {
  readableTextColor,
  walletCardBadgeSvg,
  walletCardBrandSvg,
  walletCardStripSvg,
  type WalletCardDesign,
} from '@fideleo/contracts';
import { QrCode } from '../inscription/_lib/qr';
import styles from './ma-carte.module.css';

export interface CardExample {
  mode: 'VISITS' | 'POINTS';
  filled: number;
}

const stampTotal = 10;
const pointTotal = 500;

/** Dessin produit par Fideleoo : les textes saisis y sont échappés (voir wallet-card-design). */
function Drawing({ svg, className }: { svg: string; className?: string | undefined }) {
  return (
    <span className={className} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
  );
}

function Field({ label, value, end }: { label: string; value: string; end?: boolean }) {
  return (
    <div className={end ? `${styles.field} ${styles.end}` : styles.field}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

/** Aperçu des deux cartes, avec les mêmes dessins que les vraies. */
export function CardPreview({
  name,
  design,
  logoPngBase64,
  example,
}: {
  name: string;
  design: WalletCardDesign;
  logoPngBase64: string | null;
  example: CardExample;
}) {
  const stamps = example.mode === 'VISITS';
  const progress = stamps ? { filled: example.filled, total: stampTotal } : null;
  const ready = example.filled >= stampTotal;
  const points = (example.filled * pointTotal) / stampTotal;
  const missing = stamps ? stampTotal - example.filled : pointTotal - points;
  const unit = stamps ? 'tampon' : 'point';
  const identity = {
    name,
    design,
    logoDataUri: logoPngBase64 ? `data:image/png;base64,${logoPngBase64}` : null,
  };
  const colors = { background: design.cardColor, color: readableTextColor(design.cardColor) };
  const balanceLabel = stamps ? 'Tampons' : 'Points';
  const balance = stamps ? `${example.filled} / ${stampTotal}` : String(points);
  const reward = (
    <Field label={ready ? 'Récompense prête' : 'Prochaine récompense'} value="Ta récompense" />
  );
  const extra = ready ? (
    <Field label="Code de retrait" value="4827" end />
  ) : (
    <Field label="Encore" value={`${missing} ${unit}${missing > 1 ? 's' : ''}`} end />
  );
  const qr = (
    <div className={styles.qr}>
      <QrCode value="FDC1-EXEMPLE" label="QR d’exemple" />
      FDC1-EXEMPLE
    </div>
  );
  return (
    <div className={styles.stage}>
      <figure>
        <figcaption>iPhone, Apple Wallet</figcaption>
        <div className={styles.apple} style={colors} data-testid="carte-apple">
          <div className={styles.top}>
            <Drawing className={styles.brand} svg={walletCardBrandSvg(identity)} />
            <Field label={balanceLabel} value={balance} end />
          </div>
          <div className={styles.strip}>
            <Drawing svg={walletCardStripSvg({ design, progress, width: 375, height: 144 })} />
            {stamps ? null : (
              <div className={styles.points}>
                <strong>{points}</strong>
                <span>Points</span>
              </div>
            )}
          </div>
          <div className={styles.fields}>
            {reward}
            {extra}
          </div>
          {qr}
        </div>
      </figure>
      <figure>
        <figcaption>Android, Google Wallet</figcaption>
        <div className={styles.google} style={colors} data-testid="carte-google">
          <div className={styles.issuer}>
            <Drawing className={styles.badge} svg={walletCardBadgeSvg(identity)} />
            <span>{name}</span>
          </div>
          <div className={styles.fields}>
            <Field label={balanceLabel} value={balance} />
            {extra}
          </div>
          <div className={styles.fields}>{reward}</div>
          {qr}
          <Drawing
            className={styles.hero}
            svg={walletCardStripSvg({ design, progress, width: 384, height: 125 })}
          />
        </div>
      </figure>
    </div>
  );
}
