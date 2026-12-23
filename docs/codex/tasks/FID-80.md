# FID-80 — Caisses activées par lien ou code

## Goal

Ouvrir une caisse sur la tablette ou le téléphone du comptoir sans compte personnel pour l'employé :
le propriétaire crée la caisse, l'appareil l'active avec un lien ou un code, puis scanne les cartes.

## Scope

- In scope (étape 1, cette PR) : migration `0052`, domaine `tenancy/store-terminal.ts`, cas d'usage,
  dépôt PostgreSQL, routes `POST|GET /tenants/{id}/stores/{id}/terminals`,
  `POST /tenants/{id}/store-terminals/{id}/revocation`, `POST /terminal-activations` (publique),
  authentification `Bearer fdt_…` devant WorkOS.
- Étape 2 (même PR) : `apps/business` — `/caisse/activer` (lien `#t=…` ou code), `/caisse/api/activation`
  (cookie httpOnly `fideleo_terminal`, SameSite=Lax depuis FID-97, 400 jours), `/caisse` (console d'opérations
  existante), `/caisse/api/sortie` ; écran propriétaire `/caisses` (créer, lien + code + WhatsApp,
  couper). Le proxy Next laisse passer une caisse uniquement vers ses routes de console ; la route
  `/operations/api/*` utilise l'identifiant de caisse s'il est présent, sinon la session WorkOS.
- Explicitly out of scope : PIN personnel par employé, plafond de débit de la route publique.

## Dependencies

- Jira : FID-80. ADR : ADR-015 (accepté), ADR-011 (WorkOS reste l'identité des personnes),
  ADR-005 (RLS).
- Existing modules : accès Staff FID-21, poste d'opérations FID-40.

## Durable decisions

- Une caisse = identité technique `fideleo-terminal` + StaffMembership CASHIER sur un seul magasin :
  aucune route existante n'est modifiée, les permissions et scopes sont relus en base.
- Lien (32 octets) et code (8 caractères Crockford, 40 bits) : 24 h, usage unique, consommés
  ensemble, stockés hachés. Identifiant de poste `fdt_` + 32 octets, stocké haché.
- Seules les fonctions `SECURITY DEFINER` de `0052` créent, activent ou révoquent ; des
  déclencheurs empêchent le rôle runtime de créer ou modifier une identité, une Membership ou un
  scope de caisse.
- Création et révocation : OWNER actif seulement (`staff.manage`, session WorkOS revalidée).

## Current state

- Branch : `claude/project-thread-o5yzw8`.
- Completed : étapes 1 et 2, avec tests domaine, application, PostgreSQL, API, proxy et routes web.
- Remaining : essai sur une vraie tablette en préproduction ; plafond de débit de l'activation.

## Verification

- Tests : domaine 5, application 5, PostgreSQL 7, API 4, web 6 + proxy ; tests de migration mis à jour.
- `pnpm check:contracts`, lint, typecheck, format verts.

## Risks / deferred work

- La route publique d'activation n'a pas encore de plafond de débit (40 bits rendent la devinette
  improbable ; à ajouter devant la route si besoin).
