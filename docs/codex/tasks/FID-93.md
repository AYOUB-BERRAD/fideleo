# FID-93 — Suivi d'activation des commerces (lot B4)

## Goal

Repérer dans la console superadmin les commerces inscrits qui n'ont pas démarré, pour les relancer
avant qu'ils abandonnent.

## Scope

- Vue d'ensemble : section « Commerces à activer » avec l'état, la date d'inscription, le dernier
  passage et un lien « Relancer sur WhatsApp » au message pré-rempli (le superadmin choisit le
  contact dans WhatsApp ; aucun envoi automatique).
- Commerces : colonne « Activation » et case « À activer seulement ».
- Règles (`app/admin/_lib/activation.ts`) :
  - aucun client et inscrit depuis moins de 3 jours : « Nouveau » (pas de relance) ;
  - aucun client après 3 jours : « Aucun client » (le message renvoie au menu « Affiches QR ») ;
  - des clients mais aucun passage depuis 14 jours : « Sans passage » ;
  - sinon : « Actif ».
- Hors périmètre : envoi WhatsApp automatique (ADR-009 non décidé), historique des relances.

## Dependencies

- Jira : FID-93. Plan du 16/12, lot B4. Aucun ADR : ni endpoint ni table, données déjà renvoyées
  par `GET /platform/merchants` (createdAt, activeMembers, lastActivityAt).

## Verification

- Tests unitaires des règles et du message ; composants navigateur (section, lien WhatsApp,
  colonne, filtre).
