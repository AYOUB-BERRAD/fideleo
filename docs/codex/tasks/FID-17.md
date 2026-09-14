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

- Node 24.19.0, pnpm 10.34.5; `pnpm install --frozen-lockfile`: OK.
- Double génération puis diff du client: aucun écart; checker temporaire: OK.
- Compatibilité avec `origin/main` et fixtures compatible/breaking: OK.
- Tests ciblés client/OpenAPI/erreurs/événements/bigint/workflow: 26/26 réussis.
- ESLint et typecheck global: OK; `pnpm build`: 12/12 tâches réussies.
- `pnpm check` local passe tous les contrôles puis termine avec 72 tests réussis, 34 ignorés et 4
  échecs de setup exclusivement dus à PostgreSQL indisponible (`ECONNREFUSED 127.0.0.1:5432`).
- GitHub Actions run `34858186515`: succès en 2 min 43 s du job stable `Fideleo quality gate`,
  incluant métadonnées PR, secrets, compatibilité OpenAPI, PostgreSQL/Redis, migrations rejouables,
  `pnpm check`, build et sondes API compilées.
- Le SHA d'implémentation a exactement un workflow `pull_request`: run `34858186515`, conclusion
  `success`.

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
