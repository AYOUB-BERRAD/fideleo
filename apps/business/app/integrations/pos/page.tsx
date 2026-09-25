import Link from 'next/link';
import { PosIntegrationConsole } from './pos-integration-console';

export default function PosIntegrationPage() {
  return (
    <main style={{ marginInline: 'auto', maxInlineSize: 1040, padding: 24 }}>
      <PosIntegrationConsole />
      <p>
        <Link href="/">Retour à l’accueil Business</Link>
      </p>
    </main>
  );
}
