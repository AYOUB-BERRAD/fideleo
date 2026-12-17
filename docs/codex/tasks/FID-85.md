# FID-85 — Retrait en caisse avec la carte Wallet (lot A7)

## Goal

Un client qui n'a que sa carte Wallet est crédité et retire sa récompense en caisse.

## Scope

- In scope : lecture des codes `FDC1-…` par la console de caisse ; code de retrait à 4 chiffres par
  Membership affiché sur la carte Google Wallet quand une récompense est disponible ; route
  `POST /tenants/{tenantId}/stores/{storeId}/redemptions/counter` ; écran de caisse.
- Explicitly out of scope : Apple Wallet (A1), affichage du code sur une page web client, envoi du
  code par WhatsApp ou e-mail.

## Dependencies

- Jira : FID-85.
- ADRs : ADR-014 (accepté), ADR-018 (accepté par ayoub le 17/12).
- Existing modules : FID-36/37 (réservation et remise), FID-78 (carte et lecture), FID-84.

## Durable decisions

- La récompense retirée est celle affichée sur la carte (`loadCardPosition`), pas un choix du
  caissier.
- Code faux : la transaction est annulée puis l'échec est compté dans une transaction séparée
  (`fideleo_record_withdrawal_code_failure`) ; 5 échecs = blocage 15 minutes.
- Réservation et remise en deux transactions (les contrôles différés de `redemption_integrity`
  refusent une réservation et sa remise dans la même transaction) ; la remise utilise la clé
  `counter:<clé d'opération>`.
- Une lecture de carte (`wallet_card_resolution`) sert à un seul retrait
  (`wallet_counter_redemption`).

## Current state

- Migration 0056, domaine, adaptateur Google, passerelle PostgreSQL, contrat et OpenAPI, contrôleur
  API, routes Next `/operations/api/qr` et `/operations/api/counter-redemption`, console de caisse.

## Verification

- Tests : domaine, adaptateur, contrats, e2e API (validation), intégration PostgreSQL
  (`counter-redemption`, échoue en local PG16 sur `point_lot` comme les autres retraits ; CI PG18),
  routes Next, test navigateur de la console.

## Risks / deferred work

- Capture d'écran du dos de la carte pendant qu'une récompense est disponible.
- Clients sans Wallet : toujours le parcours de l'application.

## Handoff

- Next exact step : validation d'ADR-018 et merge par ayoub, puis lot A5 (avis Google).
