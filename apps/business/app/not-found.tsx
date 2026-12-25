import { StatusPage } from './components/status-page';

export default function NotFound() {
  return (
    <StatusPage
      title="Page introuvable"
      text="Cette adresse n’existe pas ou n’existe plus. Vérifiez le lien, ou repartez de l’accueil."
    />
  );
}
