import type { Metadata } from 'next';
import { StatusPage } from '../../components/status-page';

export const metadata: Metadata = { title: 'Connexion interrompue · Fideleoo' };

export default function SignInInterruptedPage() {
  return (
    <StatusPage
      title="La connexion n’a pas abouti"
      text="Elle a été annulée, ou le lien a déjà servi. Rien n’a été modifié : tu peux réessayer."
      home="/fideleoo"
      action={<a href="/connexion">Se connecter</a>}
    />
  );
}
