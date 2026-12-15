# FID-81 — Inscription commerçant en 4 écrans

## Goal

Un commerçant crée seul son espace Fideleo, du compte jusqu'à l'affiche à poser sur le comptoir,
en 4 écrans (planche « écrans Essaouira » validée le 15 décembre 2026).

## Scope

- API (étape 1) : migration `0053` (`tenant_business_profile`, fonction de reprise
  `fideleo_list_pending_merchant_signups`), domaine `tenancy/merchant-signup.ts`, cas d'usage
  `SignUpMerchant` et `ListPendingMerchantSignups`, dépôt PostgreSQL, `GET|POST /business/signup`.
- Web (étape 2) : `/inscription` (compte via AuthKit), `/inscription/commerce`, `/inscription/carte`,
  `/inscription/prete` (QR d'adhésion `/join/{magasin}`, affiche imprimable, WhatsApp, caisses).
- Explicitly out of scope : plafond anti-abus des inscriptions, logo, horaires détaillés (le
  magasin démarre sans horaires, modifiables ensuite), boutons Google/Apple directs (AuthKit les
  affiche selon le tableau de bord WorkOS).

## Dependencies

- Jira : FID-81. ADR : ADR-016 (proposé), ADR-011 (WorkOS), ADR-005 (RLS).
- Existing modules : création d'enseigne FID-19, onboarding marchand FID-74, adhésion web FID-79.

## Durable decisions

- Tampons = programme `VISITS` (1 tampon par passage) ; points = `POINTS` (10 points par passage).
  Le nombre choisi devient le coût de la récompense.
- Une enseigne sans magasin actif reste invisible des contextes d'opération : la reprise passe par
  `GET /business/signup`.

## State

- Étape 1 API et étape 2 web : faites (PR unique). Écran 1 vérifié en navigateur (390 px).

## Validation

- Tests : domaine (12), application (3), base (4), API e2e (3, parcours complet jusqu'à la
  publication sur une base dédiée), web (7 + proxy), migrations (21 fichiers mis à jour).

## Handoff

- ADR-016 doit être accepté par ayoub avant le merge.
- WorkOS : activer Google, Apple et le lien magique dans AuthKit ; l'URI de retour `/callback`
  sert aussi à l'inscription.
