# FID-16 — Task context

## Décisions durables

- La CI des PR ne se déclenche que pour `pull_request` vers `main`; la validation après merge reste un
  événement `push` limité à `main`.
- Le check principal stable est `Fideleo quality gate` dans le workflow `Fideleo CI`.
- Le corps de PR doit contenir exactement un champ `Jira:` avec une ou plusieurs clés `FID-N`, et un
  champ `ADR:` avec une ou plusieurs références `ADR-NNN` ou la valeur explicite `N/A`.
- Le scan anti-secret est interne, déterministe et sans dépendance/action tierce. Il couvre les fichiers
  suivis et non ignorés, accepte seulement les placeholders locaux documentés, et ne journalise jamais
  la valeur détectée.
- Les frontières existantes restent inchangées; les tests prouvent aussi l'échec des imports relatifs
  cross-boundary et des deep imports de packages.

## État réalisé

- Triggers CI séparés PR/main et push/main, permissions `contents: read`, nom de check stable et timeout
  borné.
- Validation machine-readable Jira/ADR branchée sur le payload GitHub, avec modèle de PR correspondant.
- Scan anti-secret exécuté avant l'installation en CI et par `pnpm check` localement.
- Tests de contrat du workflow, de l'échec typecheck, des métadonnées PR, des secrets et des frontières
  renforcés.
- Frozen install, PostgreSQL 18, Redis 7, rôles/migrations, `pnpm check`, build et sondes API compilées
  conservés.

## Validations

- `pnpm install --frozen-lockfile`: OK avec Node 24.19.0 et pnpm 10.34.5.
- Tests ciblés des gates: 4 fichiers, 16 tests, tous réussis.
- `pnpm build`: 12 tâches réussies sur 12.
- Prettier, ESLint, typecheck, scanner de secrets, checker d'architecture et contrat OpenAPI: OK.
- Syntaxe `.github/workflows/ci.yml`: parse PyYAML réussi; contrat de workflow couvert par test.
- La validation PostgreSQL locale ne peut pas être rejouée dans cette session: accès au socket Docker
  refusé et `sudo` interactif requis. Le workflow GitHub conserve et exécutera les services réels.
- PR #6, run `34845358522` sur le SHA `4a724797e4a8127d049dc441fe863fcea2b6ad97`: un seul run
  `pull_request`, check `Fideleo quality gate` réussi en 2 min 06 avec PostgreSQL/Redis, migrations,
  `pnpm check`, build et sondes API compilées.

## Limitation du plan GitHub

Lecture réelle du 14 septembre 2026 sur le dépôt privé `mahirattar/fideleo` avec permission admin:
`main.protected=false`, aucune branch protection rule (`totalCount=0`). Les lectures REST branch
protection et rulesets répondent HTTP 403: `Upgrade to GitHub Pro or make this repository public to
enable this feature.` Le dépôt reste privé; aucun mécanisme local n'est présenté comme une protection
serveur.

## Handoff

PR GitHub #6 ouverte de `chore/FID-16-github-gates` vers `main`, issue Jira FID-16 en cours. Base et
merge-base: `876022af965c511115c959c2b77d19340233436c`. Relire le run du HEAD et l'état de protection
avant reprise. Ne pas merger.
