# FID-77 — Shell premium Fideleo Business

## Périmètre

- Refonte frontend des routes Business protégées `/`, `/onboarding`, `/operations`, `/rewards`,
  `/settings` et `/integrations/pos` autour d'un AppShell partagé.
- Navigation desktop et drawer mobile, topbar WorkOS, accueil de navigation honnête sans KPI simulé.
- Harmonisation visuelle des parcours FID-74, FID-40, Rewards, B24 et B22 existants.
- Réutilisation de `@fideleo/design-tokens` et `@fideleo/ui-web`; aucun second design system.

## Contraintes et décisions

- Base obligatoire `41d694aecff22297bab5ef03474b9ca36622ad99`.
- Aucun changement métier, API, OpenAPI, domaine, migration, schéma PostgreSQL, RLS ou permission.
- WorkOS AuthKit, les routes `/sign-in` et `/callback`, les actions et transports existants sont
  conservés.
- Aucune donnée KPI inventée et aucune navigation vers une capacité non livrée.
- FID-76, FID-58, le déploiement, le merge et le passage Jira à Done restent hors périmètre.

## État

- Branche : `feature/FID-77-business-premium-ui`.
- AppShell, home et harmonisation des cinq écrans métier terminés.
- Revue visuelle locale terminée aux viewports 1440×900, 768×1024 et 390×844.

## Validation

- `pnpm install --frozen-lockfile` : réussi avec Node 24.19.0 et pnpm 10.34.5.
- `pnpm check` : réussi sur une base PostgreSQL isolée fraîchement migrée, 123 fichiers et 799
  tests. La base locale partagée contenait des expirations résiduelles de passages antérieurs.
- `pnpm build` : réussi, 12 tâches sur 12 et toutes les routes Business incluses.
- Playwright Component Business : 22 tests réussis, dont shell/navigation/home aux viewports
  1440×900, 768×1024 et 390×844, plus les non-régressions onboarding, opérations, rewards,
  settings et POS.

## Risques et handoff

- Les tests navigateur simulent les transports métier existants; aucune donnée de production ni
  secret n'est journalisé.
- La recette visuelle locale Chromium ne remplace pas une recette WorkOS réelle multi-navigateurs.
- Aucun changement backend, API, OpenAPI, domaine, migration, schéma PostgreSQL ou RLS.
