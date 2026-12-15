# FID-79 — Adhésion web /join

## Goal

Permettre à un client de rejoindre la carte fidélité d'un commerce depuis un QR posé au comptoir,
sans installer l'application : il se connecte avec Google, Apple ou un code e-mail (WorkOS, ADR-011),
son adhésion est créée et sa carte Wallet émise (FID-78), puis il l'ajoute à Google Wallet.

## Scope

- In scope : pages publiques `apps/business/app/join` (`/join/{storeId}`, `/join/{storeId}/sign-in`,
  `/join/callback`, `/join/{storeId}/carte`) au style Essaouira ; PKCE côté serveur ; cookies scellés
  (AES-256-GCM, 10 min, `path=/join`, httpOnly, SameSite=Lax) ; appels aux routes API existantes.
- Explicitly out of scope : nouvelle table, nouvelle route API, téléphone non vérifié, SMS,
  consentement marketing (case à ajouter avec la version de politique), Apple Wallet (Passinstance,
  FID-78 étape 3c).

## Dependencies

- Jira : FID-79 (dépend de FID-78).
- ADRs : ADR-011 (identité client WorkOS), ADR-014 (cartes Wallet, accepté le 15/12/2026).
- Existing modules : `GET /public/directory/stores/{id}`, `POST /tenants/{id}/memberships`,
  `POST /me/memberships/{id}/wallet-card`.

## Durable decisions

- Décision d'ayoub (15/12/2026) : identification par Google, Apple ou code e-mail via WorkOS.
- Le commerce doit être publié dans l'annuaire pour que son QR /join fonctionne.
- Adhésion et émission de carte sont idempotentes : rescanner le QR redonne la même carte.
- Le jeton d'accès WorkOS ne quitte jamais le serveur et n'est pas conservé après l'émission.

## Current state

- Branch : `claude/project-thread-8zyhxl-join`, empilée sur la PR #57.
- Completed : pages, routes, proxy public, tests unitaires.
- Remaining : configuration WorkOS (URI de redirection), secrets `JOIN_COOKIE_SECRET`, essai de bout
  en bout en préproduction.

## Verification

- Tests/checks run : `vitest` (proxy + `app/join`), typecheck, lint, `pnpm check`, build.
- Expected gates before PR : CI complète.

## Risks / deferred work

- Known limitation : pas de consentement marketing ni d'Apple Wallet sur cette page pour l'instant.
- Follow-up ticket : FID-78 étape 3c (Apple Wallet).

## Handoff

- Next exact step : déclarer `<origine>/join/callback` dans WorkOS et tester sur un commerce pilote.
