# FID-91 — Carte Apple Wallet via Passinstance (lot A1)

## Goal

Donner au client iPhone sa carte dans Apple Wallet, mise à jour en direct comme la carte Google,
via Passinstance pendant les pilotes (décision d'ayoub du 4 décembre 2026, ADR-014).

## Scope

- Étape 1 : adaptateur Passinstance, lien « Ajouter à Apple Wallet » à l'émission, bouton sur la
  page « Ta carte est prête », mises à jour par la file `wallet_card_sync`.
- Étape 2 (plus tard) : relances, anniversaire et message du commerçant sur les cartes Apple.

## Dependencies

- Jira : FID-91. ADR-014 §9 accepté par ayoub le 19/12.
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
- Compte d'essai ouvert et modèle « Carte Fideleo » publié le 1er janvier 2027 (certificat de
  démonstration) ; une carte fictive créée depuis le studio.
- À vérifier avec une vraie clé `pi_test_` : création, nouveau scan, mise à jour et annulation par
  l'API, puis ajout sur un iPhone.

## Risks / deferred work

- L'adaptateur suit la documentation publiée de Passinstance ; aucun appel réel n'a encore été fait.
- Compte Apple Developer obligatoire avant le premier vrai client sur iPhone.
- Traduction arabe de la carte Apple selon le modèle Passinstance.
