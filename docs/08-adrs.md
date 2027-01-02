# 08 — Registre des ADR

Chaque ADR a un statut explicite. Les ADR acceptés reflètent la demande utilisateur ; les autres sont des propositions conçues pour être décidées avant leur implémentation. Publier ce registre ne les accepte pas automatiquement.

| ID | Décision | Statut |
|---|---|---|
| ADR-001 | Stack et monolithe modulaire | Accepté — décision utilisateur |
| ADR-002 | Customer global et Membership séparée | Accepté — décision utilisateur |
| ADR-003 | Périmètre sans paiement ni wallet | Accepté — décision utilisateur |
| ADR-004 | Ledger immuable et événements durables | Accepté pour append-only et event-ready ; outbox proposée |
| ADR-005 | Isolation multi-tenant PostgreSQL | Accepté — RLS forcée et contexte tenant transactionnel, décision Mahir du 14 septembre 2026 |
| ADR-006 | Unités, retours et expiration | Accepté — décision Mahir du 17 septembre 2026 |
| ADR-007 | Réservation et remise des rewards | Accepté — décision Mahir du 19 septembre 2026 |
| ADR-008 | Tiers, challenges et streaks | Accepté — décision Mahir du 26 septembre 2026 |
| ADR-009 | Campagnes, consentements et avis | Proposé — validation Mahir |
| ADR-010 | Churn et Copilot assistif | Accepté pour le risque de départ H1 — délégation ayoub du 1er janvier 2027 ; Copilot proposé |
| ADR-011 | Authentification et fournisseurs externes | Accepté — WorkOS AuthKit, décision Mahir du 14 septembre 2026 |
| ADR-012 | Hébergement, versions et exploitation | Proposé — décision bloquante avant production |
| ADR-013 | Gouvernance dédiée Fideleo | Proposé — espace Confluence créé sur demande |
| ADR-014 | Carte de fidélité Wallet (Google, Apple) | Accepté — décision ayoub du 15 décembre 2026 ; avenant §9 (Apple via Passinstance) accepté le 19 décembre 2026 |
| ADR-015 | Caisses activées par lien ou code | Accepté — décision ayoub du 15 décembre 2026 |
| ADR-016 | Inscription commerçant en libre-service | Accepté — décision ayoub du 15 décembre 2026 |
| ADR-017 | Console superadmin, offres et abonnements suivis à la main | Accepté — décision ayoub du 16 décembre 2026 ; §7 (offres publiques) et §8 (prix de départ) du 1er janvier 2027 |
| ADR-018 | Retrait en caisse avec la carte Wallet et un code de retrait à 4 chiffres | Accepté — décision ayoub du 17 décembre 2026 |
| ADR-019 | Tableau de bord des résultats du commerçant | Accepté — décision ayoub du 17 décembre 2026 ; §6 (retour à 30 jours, magasins, export) du 1er janvier 2027 |
| ADR-020 | Relances Wallet automatiques | Accepté — décision ayoub du 17 décembre 2026 ; avenant §8 (anniversaire) accepté le 19 décembre 2026 |
| ADR-021 | Message du commerçant sur la carte Wallet | Accepté — décision ayoub du 19 décembre 2026 |
| ADR-022 | Pages client et carte Wallet en arabe | Accepté — décision ayoub du 19 décembre 2026 |
| ADR-023 | Caisse hors ligne : passages gardés puis envoyés | Accepté — décision ayoub du 20 décembre 2026 |
| ADR-024 | Pages client et carte Wallet en darija | Accepté — décision ayoub du 1er janvier 2027 |
| ADR-025 | Import d'une liste de clients et invitations par le commerçant | Accepté — décision ayoub du 31 décembre 2026 |
| ADR-026 | Apparence de la carte Wallet choisie par le commerçant | Accepté — demande et délégation ayoub du 1er janvier 2027 |

Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3473409
