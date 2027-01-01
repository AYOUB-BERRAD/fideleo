import type { Metadata } from 'next';
import { LegalPage } from '../components/legal-page';
import { readLegalOperator } from '../_lib/legal';

export const metadata: Metadata = { title: 'Confidentialité · Fideleoo' };
// Les coordonnées viennent de l'environnement du serveur, pas de la compilation.
export const dynamic = 'force-dynamic';

export default function PrivacyPage() {
  return (
    <LegalPage title="Confidentialité" operator={readLegalOperator()}>
      <p>
        Fideleoo gère les cartes de fidélité de commerces indépendants. Cette page dit quelles
        données sont utilisées, pourquoi, et comment garder la main dessus.
      </p>
      <h2>Ce qui est enregistré</h2>
      <ul>
        <li>Votre compte : l’identité et l’adresse e-mail de la connexion que vous choisissez.</li>
        <li>Votre fidélité : commerces rejoints, passages, points ou tampons, récompenses.</li>
        <li>Votre anniversaire (jour et mois, jamais l’année), seulement si vous le donnez.</li>
        <li>Vos accords et vos retraits d’accord, avec leur date.</li>
      </ul>
      <h2>Si un commerce vous a invité</h2>
      <p>
        Un commerce peut enregistrer le nom et le numéro de ses propres clients pour les inviter à
        prendre leur carte. Il envoie lui-même le message. Ces données sont supprimées après 90
        jours. Répondez STOP pour ne plus être invité : le commerce garde alors seulement votre
        numéro, pour ne plus vous écrire.
      </p>
      <h2>À quoi cela sert</h2>
      <ul>
        <li>Faire fonctionner votre carte : compter vos passages et remettre vos récompenses.</li>
        <li>Permettre au commerce de suivre son programme et de noter ses échanges avec vous.</li>
        <li>
          Vous envoyer des messages sur votre carte. Les messages commerciaux ne partent qu’avec
          votre accord, donné commerce par commerce. La case n’est jamais cochée d’avance.
        </li>
      </ul>
      <h2>Qui y a accès</h2>
      <ul>
        <li>Le commerce rejoint voit votre relation avec lui, pas avec les autres commerces.</li>
        <li>Le service de connexion (WorkOS) vérifie votre identité.</li>
        <li>
          Si vous ajoutez la carte à votre téléphone, Google Wallet ou le fournisseur de cartes
          Apple Wallet reçoit ce qui s’affiche sur la carte.
        </li>
      </ul>
      <h2>Garder la main</h2>
      <ul>
        <li>
          Retirer votre accord : rouvrez la page d’adhésion du commerce (son QR), cochez « J’ai déjà
          donné mon accord et je veux le retirer », puis connectez-vous.
        </li>
        <li>
          Consulter, corriger ou supprimer vos données : écrivez au contact indiqué plus bas, ou
          parlez-en au commerce.
        </li>
      </ul>
      <h2>Cookies</h2>
      <p>
        Fideleoo n’utilise que les cookies nécessaires à la connexion, à l’adhésion et à la caisse.
        Il n’y a ni publicité ni mesure d’audience.
      </p>
    </LegalPage>
  );
}
