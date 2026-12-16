# FID-83 — Console superadmin, offres et abonnements suivis à la main

## Goal

Donner à l'équipe Fideleo une console pour voir tous les commerces, fixer les offres et leurs prix,
et suivre à la main les abonnements payés hors Fideleo (planche « écrans Essaouira », page
Superadmin, validée par ayoub le 15 décembre 2026).

## Scope

- In scope : migration `0054` (offres, réglages, abonnement par enseigne, règlements, audit
  plateforme, deux fonctions de lecture multi-enseignes), règles du domaine, service console,
  dépôt PostgreSQL, routes `/platform/*`, contrat OpenAPI, écrans `/admin` (étape 2).
- Explicitly out of scope : paiement en ligne, facture légale, blocage automatique d'un commerce
  suspendu ou impayé, prix définitifs (à saisir par ayoub dans la console).

## Dependencies

- Jira : FID-83. ADR : ADR-017 (accepté par ayoub le 16 décembre 2026).
- Décision ayoub du 16 décembre 2026 (carte) : règlements suivis à la main d'abord.

## Durable decisions

- Superadmin = session Staff WorkOS listée dans `FIDELEO_PLATFORM_OPERATORS` (secret hébergeur).
- Offres de départ : Découverte (0 MAD, publiée), Commerce et Réseau (brouillons sans prix).
- Essai et remises vides tant qu'ayoub ne les fixe pas ; essai vide = pas de fin d'essai lue.
- `PAST_DUE` est lu, jamais enregistré. Un règlement ne se supprime pas : il s'annule.

## Current state

- Étape 1 (API) faite avec tests domaine, application, base et e2e.
- Étape 2 faite : `/admin` (vue d'ensemble), `/admin/commerces` (liste, offre, règlements),
  `/admin/offres` (prix, essai, remises) dans le shell Business en variante « Console », relais
  `/admin/api/*` vers `/platform/*` ; tests navigateur avec API simulée.

## Risks and handoff

- Mettre l'identifiant WorkOS d'ayoub (`user_…`) dans `FIDELEO_PLATFORM_OPERATORS` en local et chez
  l'hébergeur, sinon la console reste fermée.
