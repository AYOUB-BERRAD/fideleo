# FID-33 — Hotfix CI post-merge : timeout génération API client

## Contexte

FID-33 a été squash-mergé dans `main` :

- PR source : #19
- SHA source revu : `82d66486bc66924a104ec8a6ddfa395bdd0fc78a`
- SHA `main` : `f732131d33233315b3063c7df8abff4aa1b134d1`
- CI post-merge : run `35333056364`, événement `push`, échec

Les migrations `0001→0016`, le second passage, le statut des migrations, le secret scan, les frontières d’architecture, OpenAPI, lint, TypeScript et 467 tests ont réussi.

L’unique échec est :

```text
scripts/generate-api-client.test.mjs
OpenAPI client generation > is reproducible and idempotent
Test timed out in 5000ms
Durée observée : 5031ms
```

La PR avait déjà validé le même test et la génération reproductible. Le défaut est un timeout de test implicite trop court sur runner froid, pas une divergence du client généré.

## Périmètre strict

Corriger uniquement le harnais de génération du client API.

Fichier métier attendu :

- `scripts/generate-api-client.test.mjs`

Éventuellement mettre à jour uniquement la section Validation de ce handoff.

Ne modifier aucun code métier, SQL, migration, API, OpenAPI, client généré, package de domaine, worker ou configuration fonctionnelle.

## Correction attendue

1. Remplacer le timeout Vitest implicite de 5 secondes par un timeout explicite et raisonnable, local à ce test, par exemple 15 secondes.
2. Conserver exactement les preuves existantes :
   - première génération ;
   - lecture du fichier généré ;
   - seconde génération ;
   - égalité bit-à-bit ;
   - présence de l’en-tête auto-généré.
3. Ne pas désactiver le test, ne pas le marquer flaky, ne pas ajouter de retry masquant une divergence.
4. Une erreur réelle de génération doit continuer à échouer immédiatement.
5. Améliorer éventuellement le diagnostic `spawnSync` avec stdout/stderr sans exposer de secret, uniquement si cela reste un petit delta.

## Validation obligatoire

- exécuter le test ciblé au moins 10 fois dans des processus indépendants ;
- chaque passage doit réussir sans timeout ;
- vérifier deux générations successives sans diff ;
- `pnpm check` ;
- `pnpm build` ;
- aucun fichier généré modifié ;
- ouvrir une PR vers `main` ;
- corps PR :

```text
Jira: FID-33
ADR: N/A
```

- CI GitHub verte dès la tentative 1 ;
- ne jamais merger la PR.

### Résultats du hotfix

- le test de génération conserve ses deux générations, leur comparaison bit-à-bit et le contrôle
  de l'en-tête, avec un timeout local de `15_000` ms ;
- 10 processus Vitest indépendants du test de génération : 10 réussites, 1 test réussi par
  passage, entre 1,80 s et 2,25 s, sans timeout ;
- après chaque passage, `packages/api-client/src/generated/v1.ts` est resté sans diff et son SHA-256
  est resté `65ac7ee5a821a621176d00cbc8299a82916195a7ea541299307f33b9afde6aa5` ;
- les trois scénarios d'ajustement sensibles à l'heure utilisent une base lue depuis PostgreSQL,
  strictement postérieure à l'horloge et aux timestamps du compte, puis des offsets relatifs ;
- 10 processus Vitest indépendants de `loyalty-adjustments.database.integration.test.ts` :
  10 réussites, 14 tests réussis par passage, entre 908 ms et 1,13 s ;
- `pnpm install --frozen-lockfile` : réussi avec pnpm 10.34.5, lockfile inchangé ;
- `pnpm check` sur une base PostgreSQL 18 fraîche migrée de `0001` à `0016` : réussi, secret scan,
  frontières d'architecture, OpenAPI/client, lint, types et formatage verts, 69 fichiers et
  468 tests réussis ;
- `pnpm build` : réussi, 12 tâches sur 12 ;
- aucune modification du client généré, d'OpenAPI, des migrations ou du code métier.

## Hors scope

- migration `0017` ;
- modification de `0016` ;
- logique FIFO, expiration, holds, rapprochement ou dette ;
- changement OpenAPI ou api-client ;
- modification globale du timeout de toute la suite Vitest.

## Handoff attendu

Retourner :

- SHA final ;
- numéro/URL de PR ;
- diff exact ;
- timeout final ;
- résultats des 10 passages ciblés ;
- résultat `pnpm check` ;
- résultat `pnpm build` ;
- preuve zéro diff généré ;
- run CI tentative 1 ;
- état PR non mergé.
