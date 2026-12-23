# FID-95 — Commerce choisi automatiquement, session propriétaire prioritaire

## Goal

Permettre au propriétaire de publier son magasin sans identifiant technique, même sur un navigateur
déjà activé comme caisse.

## Scope

- Les pages du propriétaire (Annuaire public, Clients, Segments, Campagnes, Audit, Engagement,
  Onboarding, Paramètres, Intégrations POS) appellent toujours l'API avec la session WorkOS. Avant, une caisse
  activée sur le même navigateur passait devant et l'API répondait 403.
- Le champ « Tenant » de sept pages est remplacé par la liste des commerces du compte. Avec un seul
  commerce, la page s'ouvre directement.
- « Publier le magasin » (affiches) ouvre le bon commerce et le bon magasin.
- Une caisse activée peut appeler `POST /operations/api/counter-redemption` (code de retrait,
  FID-85) sans session WorkOS ; l'API vérifie toujours l'identifiant de la caisse.
- Hors périmètre : `/operations` ouvert sur un navigateur activé comme caisse agit encore au nom de
  la caisse, car la console est partagée avec `/caisse`.

## Dependencies

- Jira : FID-95. Aucun ADR : ni endpoint API, ni table ; ADR-015 et ADR-018 inchangés.

## Verification

- Tests unitaires : choix du commerce, session propriétaire malgré le cookie de caisse, routes de la
  caisse. Composants navigateur : liste des commerces, lien des affiches, annuaire.
