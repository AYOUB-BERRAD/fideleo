import Link from 'next/link';
import { OperationsConsole } from './operations-console';

export default function OperationsPage() {
  return (
    <main style={{ marginInline: 'auto', maxInlineSize: 960, padding: 24 }}>
      <OperationsConsole />
      <p>
        <Link href="/">Retour à l’accueil Business</Link>
      </p>
    </main>
  );
}
