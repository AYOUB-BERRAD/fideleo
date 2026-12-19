# FID-89 — Message du commerçant sur la carte Wallet (lot A4)

## Goal

Permettre au commerçant d'envoyer un message court (offre du jour, événement) sur la carte Google
Wallet de ses clients consentants, au plus une fois par semaine, comme Fidelix et Trohet.

## Scope

- Texte libre (titre 40, texte 200), envoi à toutes les cartes Google actives avec consentement
  WALLET, un message tous les 7 jours par commerce, écran `/messages`.
- Hors périmètre : ciblage par segment, programmation à une date, Apple Wallet (A1), mesure des
  clics.

## Dependencies

- Jira : FID-89. Plan lot A (16/12). ADR-020 et avenant §8 (consentement WALLET), ADR-021 proposé.

## Durable decisions

- Même circuit que les relances : `wallet_card_reminder` de type `MERCHANT` + `merchant_message_id`.
- Règle des 7 jours vérifiée en base sous verrou consultatif par commerce ; un message sans
  destinataire n'est pas gardé.
- Le worker revérifie le consentement ; message abandonné après 48 h.

## Current state

- Migration 0061, domaine (`normalizeWalletMerchantMessage`, `walletMessageFor`), dépôt
  `PostgresWalletMerchantMessageRepository`, cas d'usage, API, écran Business `/messages`.

## Verification

- Tests : domaine, application, worker, intégration PostgreSQL (consentement, 7 jours, isolation,
  runtime en lecture seule), e2e API, proxy Business, composant navigateur.

## Risks / deferred work

- ADR-021 à valider par ayoub.
- Les messages ne sont pas relus par Fideleo : le commerçant est responsable de son texte.
