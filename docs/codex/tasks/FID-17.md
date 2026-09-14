# FID-17 — Task context

## Décisions durables

- `packages/contracts/openapi/v1.json` reste le contrat HTTP canonique sous `/v1`; le client généré
  est un dérivé versionné et ne se modifie jamais à la main.
- Les erreurs publiques utilisent un registre partagé de codes stables et de statuts HTTP; les codes
  et comportements tenant/store/auth existants restent inchangés.
- Tout entier pouvant dépasser `Number.MAX_SAFE_INTEGER` traverse JSON comme chaîne décimale, sans
  notation exponentielle ni conversion intermédiaire en `number`; cette règle n'est pas monétaire.
- ADR-004 autorise ici uniquement les contrats event-ready. Aucun outbox, inbox, broker, BullMQ de
  publication, event sourcing ou microservice n'est introduit.

## Architecture retenue

- `openapi-typescript` 7.13.0 génère les types v1; `openapi-fetch` 0.17.0 fournit le runtime léger
  exporté par `@fideleo/api-client`.
- `scripts/check-generated-api-client.mjs` régénère en répertoire temporaire et compare exactement la
  sortie attendue au fichier versionné.
- `scripts/check-openapi.mjs` conserve les invariants `/v1`/WorkOS et compare sémantiquement le contrat
  courant au SHA base Git de la PR. La CI récupère l'historique complet et utilise
  `github.event.pull_request.base.sha`.
- Zod porte les contrats d'erreur et d'événement exécutables; OpenAPI expose le même registre d'erreurs
  de manière machine-readable et des tests vérifient leur cohérence.

## Commandes de génération

```bash
pnpm generate:api-client
pnpm check:api-client
node scripts/check-openapi.mjs --baseline <git-ref>
```

La première commande met à jour `packages/api-client/src/generated/v1.ts`; la seconde compare une
nouvelle génération temporaire sans modifier le worktree.

## Politique de compatibilité OpenAPI

- Refus: suppression d'endpoint/opération/status public/champ de réponse, ajout de paramètre ou champ
  d'entrée obligatoire, optionnel devenu obligatoire, réduction d'enum, type/format incompatible,
  media type ou header de réponse supprimé, et durcissement de contraintes d'entrée.
- Accepté: nouvel endpoint/opération/status, nouveau champ de réponse, champ d'entrée optionnel,
  élargissement d'enum ou relaxation de contrainte.
- Les `$ref` doivent être locaux et résolus; un `$ref` externe, cyclique ou invalide échoue explicitement.
- La baseline est l'OpenAPI lu depuis le commit base réel de `main`, pas un snapshot éditable. Une
  rupture assumée nécessite une nouvelle version de contrat au lieu de modifier une baseline v1.

## Registre et versioning événement

- `tenant.created` + `schemaVersion: 1` -> payload strict `name`, `slug`, `locale`.
- `store.created` + `schemaVersion: 1` -> payload strict `name`, `code`, `timezone`.
- `type` fixe la sémantique; `schemaVersion` fixe le payload. Type/version inconnus, payload invalide,
  champ payload ou enveloppe inattendu sont rejetés.
- Une évolution additive reste dans la version seulement si les consommateurs déclarés la tolèrent;
  toute suppression, réinterprétation ou contrainte incompatible crée une nouvelle `schemaVersion`.
  Une version historique reste interprétée par son schéma tant qu'elle figure dans le registre.

## Résultats de validation

- Revue OpenAPI: 11/11 tests ciblés réussis, couvrant les trois transitions de `requestBody`, les
  types nullable et les enums dans les deux directions input/response; toutes les fixtures passent.
- Compatibilité du contrat courant avec `origin/main`: OK.
- Double génération du client, contrôle temporaire et diff: aucun écart.
- `pnpm build`: 12/12 tâches réussies; format global: OK.
- `pnpm check` local passe secrets, frontières, contrats, lint et typecheck, puis termine avec 79 tests
  réussis, 34 ignorés et 4 échecs exclusivement liés à PostgreSQL indisponible
  (`ECONNREFUSED 127.0.0.1:5432`).
- SHA du correctif `12de9117c255a31b40213f03d4f70156ac7bcfd7`: exactement un workflow
  `pull_request`, run `34863106642`, conclusion `success` en 2 min 21 s.
- Le job stable `Fideleo quality gate` valide avec PostgreSQL/Redis réels les métadonnées PR, secrets,
  compatibilité OpenAPI, installation figée, migrations rejouables, 117 tests, build et sondes API.

## SHA et PR

- Branche: `feature/FID-17-contracts-events`.
- Base et merge-base: `2b67ad7ed4ce7028d8fa3760f19b8268491a72ca`.
- SHA d'implémentation: `5b28a94c1a43e419fb3e2b047fd56c7fba0ec809`.
- PR ouverte vers `main`, non mergée: `#7`, <https://github.com/mahirattar/fideleo/pull/7>.

## Risques et reprises

- Le comparateur couvre le sous-ensemble OpenAPI 3.1 utilisé par Fideleo avec `$ref` locaux; étendre ses
  règles et fixtures avant d'introduire des constructions nouvelles comme des schémas récursifs.
- GitHub signale que les actions `checkout@v4`, `setup-node@v4` et `pnpm/action-setup@v4` ciblent
  encore Node.js 20; leur mise à niveau est une reprise CI séparée, sans échec du gate FID-17.
