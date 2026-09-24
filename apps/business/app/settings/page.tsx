import Link from 'next/link';
import { BusinessSettings } from './settings-panel';

export default function SettingsPage() {
  return (
    <main style={{ marginInline: 'auto', maxInlineSize: 960, padding: 24 }}>
      <BusinessSettings />
      <nav aria-label="Navigation Business" style={{ marginBlockStart: 24 }}>
        <Link href="/">Retour à l’accueil Business</Link>
      </nav>
    </main>
  );
}
