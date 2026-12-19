# FID-88 — Relances Wallet automatiques (lot A2)

## Goal

Envoyer automatiquement, sur la carte Google Wallet, les relances que proposent Fidelix et Trohet :
bienvenue, récompense prête, client absent ; puis l'anniversaire avec consentement.

## Scope

- Étape 1 (PR #70, mergée) : trois relances de service, réglages par commerce, écran `/relances`.
- Étape 2 : date de naissance (jour + mois), consentement Wallet du client, relance anniversaire
  (avenant ADR-020 §8).
- Hors périmètre : textes modifiables (lot A4), Apple Wallet (lot A1), mesure des clics.

## Dependencies

- Jira : FID-88. Plan lot A (16/12). ADR-014 (cartes Wallet), ADR-018 (code de retrait).
- ADR-020 accepté par ayoub le 17/12 (textes par défaut, messages de service sans consentement).

## Durable decisions

- PostgreSQL décide ce qui est dû (`wallet_card_reminder`, clé de dédoublonnage par carte) ; le
  worker décide à l'envoi (réglages, 1/24 h, 3/7 jours, 21 h–9 h locale) et compose le texte.
- Bienvenue : déclencheur sur `wallet_card_sync` (Google). Récompense prête : demandée par la
  synchronisation quand la carte montre un code de retrait. Client absent : balayage du worker.
- Identifiant de message Google stable (`fideleo-reminder-<id>`) : un renvoi ne fait pas doublon.

## Current state

- Migration 0059. Domaine `wallet/reminders.ts`, port `WalletCardProvider.notify`, adaptateur
  Google `addMessage`, dépôts PostgreSQL, `WalletReminderPoller`, API, écran Business.
- Étape 2 : migration 0060 (canal de consentement WALLET, `membership_birthday`, suppression au
  retrait du consentement ou à la fermeture, `fideleo_enqueue_wallet_card_birthdays`), endpoint
  `PUT /me/memberships/{membershipId}/birthday`, case de consentement + jour/mois sur `/join`
  (formulaire POST, origine vérifiée, enregistrement au mieux après l'émission de la carte),
  4e relance sur `/relances`.

## Verification

- Tests : domaine (textes, décision, plafonds), adaptateur Google, worker, intégration
  PostgreSQL (dédoublonnage, réglages, isolation), e2e API, proxy Business, composant navigateur.

## Risks / deferred work

- Textes validés par ayoub ; arabe avec le lot A8.
- Avenant ADR-020 §8 accepté par ayoub le 19/12 (texte d'anniversaire, texte du consentement WALLET).
- Pas encore d'écran web pour que le client retire son consentement WALLET : seule l'API
  (`PUT /me/memberships/{id}/wallet-consent`) le permet aujourd'hui.
