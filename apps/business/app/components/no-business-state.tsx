import { EmptyState } from '@fideleo/ui-web';

/** Compte connecté sans aucun commerce (FID-99) : un chemin vers l'inscription, pas une impasse. */
export function NoBusinessState() {
  return (
    <EmptyState
      title="Aucun commerce sur ce compte"
      description="Crée ton commerce et ta carte de fidélité en quelques minutes. Si tu attendais un commerce existant, vérifie que tu es connecté avec la bonne adresse e-mail."
      action={
        <a className="page-header__action" href="/inscription/commerce">
          Créer mon commerce
        </a>
      }
    />
  );
}
