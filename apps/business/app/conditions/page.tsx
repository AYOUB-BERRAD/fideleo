import type { Metadata } from 'next';
import { LegalPage } from '../components/legal-page';
import { readLegalOperator } from '../_lib/legal';

export const metadata: Metadata = { title: 'Conditions d’utilisation · Fideleoo' };
export const dynamic = 'force-dynamic';

export default function TermsPage() {
  return (
    <LegalPage title="Conditions d’utilisation" operator={readLegalOperator()}>
      <h2>Le service</h2>
      <p>
        Fideleoo fournit aux commerces un programme de fidélité : carte du client, passages, points
        ou tampons, récompenses. Ce n’est ni un moyen de paiement ni un porte-monnaie : les points
        et les tampons n’ont pas de valeur en argent.
      </p>
      <h2>Pour les clients</h2>
      <ul>
        <li>L’adhésion est gratuite et se fait commerce par commerce.</li>
        <li>La carte est personnelle. Le commerce peut refuser un passage manifestement abusif.</li>
        <li>
          Chaque commerce fixe ses règles et ses récompenses, et les remet lui-même. Pour toute
          question sur une récompense, adressez-vous à lui.
        </li>
      </ul>
      <h2>Pour les commerces</h2>
      <ul>
        <li>Le commerce décrit honnêtement son programme et remet les récompenses annoncées.</li>
        <li>Il n’utilise les données de ses clients que pour sa relation de fidélité avec eux.</li>
        <li>Il protège l’accès de ses caisses et de ses comptes.</li>
      </ul>
      <h2>Disponibilité</h2>
      <p>
        Le service peut être interrompu pour une maintenance ou un incident. Les passages déjà
        enregistrés sont conservés.
      </p>
    </LegalPage>
  );
}
