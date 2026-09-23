import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { FulfillmentForm } from './fulfillment-form';

export default function FulfillmentPage() {
  return (
    <main>
      <h1>Validation d’avantage en magasin</h1>
      <p>
        Saisissez le code affiché par le Customer. Une connexion active et l’accès au magasin sont
        vérifiés avant toute consommation.
      </p>
      <FulfillmentForm operationKey={randomUUID()} />
      <Link href="/">Retour</Link>
    </main>
  );
}
