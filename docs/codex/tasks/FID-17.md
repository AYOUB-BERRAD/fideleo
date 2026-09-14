# FID-17 — Task context

## Statut et dépendances

- Jira : FID-17 — Formaliser OpenAPI et les enveloppes d’événements.
- Statut : In Progress.
- Dépendance Jira : FID-14 Done.
- Bloque notamment FID-23.
- Branche : `feature/FID-17-contracts-events`.
- Base main : `2b67ad7ed4ce7028d8fa3760f19b8268491a72ca`.

## État déjà livré avant FID-17

- OpenAPI 3.1 versionné dans `packages/contracts/openapi/v1.json`, serveur `/v1`.
- Contrats Zod pour les surfaces tenant/store déjà utilisés en production.
- `scripts/check-openapi.mjs` vérifie aujourd’hui la version OpenAPI, les routes attendues et la sécurité WorkOS.
- `domainEventEnvelopeSchema` existe déjà avec `schemaVersion`, identifiants, timestamps, corrélation/causation, acteur et payload.
- `aggregateVersion` traverse JSON comme chaîne décimale afin d’éviter la perte de précision JavaScript.
- `packages/api-client` existe mais ne contient pas encore de client généré/utilisable.
- FID-16 fournit désormais le quality gate CI stable et `pnpm check` doit rester la porte d’entrée des contrôles repo.

## Décisions durables applicables

- Les contrats HTTP publics restent versionnés sous `/v1` pour ce ticket.
- Une modification incompatible de v1 doit être détectée automatiquement et échouer ; une rupture assumée nécessite une nouvelle version de contrat et ne doit pas être maquillée comme un changement compatible.
- Les entiers pouvant dépasser `Number.MAX_SAFE_INTEGER` traversent les frontières JSON sous forme de chaînes décimales ; aucune conversion intermédiaire en `number` n’est autorisée.
- Les événements sont des contrats versionnés par type + version de schéma ; un payload inconnu, une version inconnue ou un payload invalide doit être rejeté.
- ADR-004 s’applique uniquement au principe append-only/event-ready déjà accepté. L’outbox PostgreSQL reste proposée et est hors périmètre FID-17.
- Ne pas introduire Kafka, autre broker, microservices ou event sourcing global.
- Les erreurs API doivent conserver des codes machine-readable stables et être décrites de manière cohérente dans OpenAPI/contrats.

## Périmètre FID-17 à réaliser

1. Rendre le contrat OpenAPI réellement exploitable pour générer le client Fideleo.
   - La génération doit être déterministe et reproductible localement/CI.
   - Le package `@fideleo/api-client` doit devenir utilisable par les applications sans duplication manuelle des types HTTP.
   - Le code généré ne doit pas devenir la source de vérité ; OpenAPI/contrats restent canoniques.
   - Documenter clairement la commande de génération et la politique de mise à jour.

2. Ajouter un contrôle sémantique de compatibilité OpenAPI v1.
   - Une suppression d’endpoint/opération, d’un champ de réponse requis, d’une valeur supportée ou un durcissement incompatible d’un input doit échouer.
   - Les changements purement additifs compatibles doivent rester autorisés.
   - Le contrôle doit être testable avec des fixtures et intégré au quality gate ; ne pas se limiter à un hash ou à une simple comparaison texte.
   - La comparaison PR doit utiliser une baseline fiable de main/v1 sans dépendre d’un service externe fragile.

3. Formaliser les contrats d’erreur.
   - Centraliser/documenter le format machine-readable déjà utilisé par l’API.
   - OpenAPI et les types partagés doivent refléter les codes réellement émis.
   - Éviter de casser les comportements FID-19/FID-20/FID-21/FID-22.

4. Formaliser les événements versionnés.
   - Rendre l’enveloppe stricte.
   - Introduire un registre explicite type + `schemaVersion` -> schéma de payload.
   - Fournir au moins un ou plusieurs événements représentatifs utiles au socle actuel, sans inventer un bus ni un traitement asynchrone hors ticket.
   - `parseDomainEvent` doit rejeter type/version inconnus et payload invalide.
   - Les schémas de payload doivent être exportables/consommables par les futurs producteurs/consommateurs.

5. Prouver la sérialisation bigint sans perte.
   - Ajouter des tests avec une valeur strictement supérieure à `Number.MAX_SAFE_INTEGER`.
   - Prouver le round-trip exact sous forme de chaîne décimale.
   - Rejeter les représentations JSON numériques dangereuses lorsqu’un entier potentiellement grand est attendu.

## Tests obligatoires

- génération client reproductible/idempotente ;
- client généré/typecheck utilisable depuis `packages/api-client` ;
- changement OpenAPI compatible accepté ;
- suppression/rupture v1 refusée ;
- contrat d’erreur cohérent avec OpenAPI ;
- enveloppe d’événement valide acceptée ;
- payload invalide refusé ;
- type d’événement inconnu refusé ;
- version d’événement inconnue refusée ;
- bigint > 2^53 conservé exactement sous forme décimale ;
- bigint fourni en `number` rejeté lorsque la précision pourrait être perdue ;
- régression des contrats tenant/store et de la sécurité WorkOS ;
- `pnpm check` et `pnpm build` verts ;
- quality gate GitHub vert sur la PR.

## Hors périmètre

- outbox/inbox PostgreSQL ;
- BullMQ pour publier/consommer les événements ;
- Kafka ou autre broker ;
- event sourcing global ;
- nouveaux endpoints métier uniquement pour démontrer les contrats ;
- nouvelle version `/v2` sans rupture réelle nécessitant cette décision.

## Handoff

Avant de coder, inspecter uniquement les fichiers liés aux contrats : `packages/contracts`, `packages/api-client`, `scripts/check-openapi.mjs`, les schémas d’erreur API et la CI. Maintenir ce fichier avec les décisions durables, validations réelles, SHA/PR et risques. Pousser la branche et ouvrir une PR vers `main` lorsque tout est vert. Ne pas merger la PR.