# FID-65 — Fondation d'observabilité opérationnelle

## Périmètre de cette branche

FID-65 correspond à US-052. Les dépendances US-039/FID-52 (runs d'automations) et US-043/FID-54
(résultats de campagnes), ainsi que le fournisseur d'alertes lié à l'ADR-012 encore proposé,
empêchent de déclarer le ticket terminé. Cette branche prépare un socle indépendant et vérifiable :

- request ID et correlation ID UUID opaques générés par le runtime ; le contrat client de cette
  fondation les expose seulement sur les trois endpoints `/health/*` ;
- observation durable de chaque boucle worker avec délais et volumes bornés par composant ;
- erreur réduite à un composant et un code fixe, sans message, stack, secret, tenant ou PII ;
- lecture publique agrégée `GET /v1/health/operations`, sans identifiant d'instance ;
- détection explicite `ok`, `degraded`, `stalled`, `unknown` et runbook de reprise.

## Décisions et limites

- PostgreSQL conserve le dernier heartbeat de chaque instance et fait foi pour l'état exposé.
- Le rôle worker peut seulement écrire via une fonction `SECURITY DEFINER`; le rôle app peut seulement
  lire le rapport agrégé. Les deux rôles n'ont aucun accès brut à la table.
- La projection opérationnelle ne participe à aucune autorisation métier.
- Aucun fournisseur d'alertes, SLA, rétention de logs, canal, automation ou envoi de campagne n'est
  choisi ici. Cette fondation ne permet donc pas de déclarer FID-65 terminé.
- Une ligne reste conservée par identifiant d'instance après chaque redémarrage. La politique de
  rétention et son nettoyage attendent la décision de rétention/ADR-012.
- Les métriques de contention et de quotas propres aux runs/campagnes attendent FID-52 et FID-54.

## Validation attendue

- migrations fraîches, upgrade 0045→0046 et rerun ;
- séparation des privilèges app/worker et rejet des séquences stale ;
- redaction d'une erreur contenant URL, secret et e-mail dans le test worker ;
- génération OpenAPI/client, tests ciblés, `pnpm check` et `pnpm build` ;
- revue indépendante avant commit/push.

## Validation obtenue

- installation fraîche 0001→0046, statut sans migration restante, upgrade 0045→0046 et rerun ;
- suite complète : 162 fichiers, 1118 tests passés ;
- `pnpm check` et `pnpm build` passés avec Node 24.19.0 et pnpm 10.34.5 ;
- seconde revue indépendante `gpt-5.6-sol` (effort élevé) : approuvée sans constat bloquant.

## Rollback

Le changement de schéma est additif. Un rollback applicatif peut revenir au release précédent en
laissant `worker_observation` et ses fonctions inutilisées. Aucune migration historique n'est
modifiée et aucun `down` destructif n'est fourni.
