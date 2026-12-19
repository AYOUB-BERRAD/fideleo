# FID-91 — Carte Apple Wallet via Passinstance (lot A1)

## Goal

Donner au client iPhone sa carte dans Apple Wallet, mise à jour en direct comme la carte Google,
via Passinstance pendant les pilotes (décision d'ayoub du 4 décembre 2026, ADR-014).

## Scope

- Étape 1 : adaptateur Passinstance, lien « Ajouter à Apple Wallet » à l'émission, bouton sur la
  page « Ta carte est prête », mises à jour par la file `wallet_card_sync`.
- Étape 2 (plus tard) : relances, anniversaire et message du commerçant sur les cartes Apple.

## Dependencies

- Jira : FID-91. ADR-014 §9 proposé, validation ayoub attendue.
- Compte Passinstance d'ayoub (offre gratuite jusqu'à 5 cartes pour les essais, Starter
  16 € par mois jusqu'à 200) et modèle de carte préparé dans le studio.

## Durable decisions

- Identifiant externe `card-<uuid>` ; QR envoyé à la création seulement.
- Le worker ne crée jamais de carte Apple : il retrouve puis modifie, ou annule.

## Current state

- `parsePassinstanceEnvironment`, `PassinstanceCardProvider`, `IssueWalletCard` (lien Apple),
  API et worker branchés, page `/join/{storeId}/carte`.

## Verification

- Tests : configuration, adaptateur (transport simulé), émission, e2e API, pages `/join`.
- À vérifier sur un compte d'essai : noms exacts des champs (`appleWalletUrl`, `id`), attributs
  du modèle, comportement de `PATCH` et de l'annulation.

## Risks / deferred work

- Documentation publique de Passinstance partielle : les noms de champs sont à confirmer.
- Traduction arabe de la carte Apple selon le modèle Passinstance.
