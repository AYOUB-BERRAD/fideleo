import { EmptyState } from '@fideleo/ui-web';

/** Compte connecté sans aucun commerce (FID-99) : un chemin vers l'inscription, pas une impasse. */
export function NoBusinessState() {
  return (
    <EmptyState
      title="Aucun commerce sur ce compte"
      description="Créez votre commerce et votre carte de fidélité en quelques minutes. Si vous attendiez un commerce existant, vérifiez que vous êtes connecté avec la bonne adresse e-mail."
      action={
        <a className="page-header__action" href="/inscription/commerce">
          Créer mon commerce
        </a>
      }
    />
  );
}
