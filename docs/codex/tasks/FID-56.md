# FID-56 — Webhooks POS signés et inbox durable

## Périmètre livré

- `POST /v1/integrations/pos/{connectionId}/events`, authentification machine HMAC et aucun bearer
  WorkOS.
- Réutilisation stricte de `parsePosEventV1`; aucune Activity, écriture ledger, résolution de Store ou
  Membership.
- Connexions tenant-owned, références de secrets primaire/secondaire, inbox durable, preuves de
  conflits et quota PostgreSQL par connexion.
- Migration initiale `0026_fid_56_pos_webhook_inbox.sql`, complétée sans réécriture par
  `0027_fid_56_pos_rate_bucket_cleanup.sql`; aucun Redis, worker ou fournisseur réel.

## Protocole et invariants

- Headers : `X-Fideleo-POS-Timestamp` en secondes Unix et
  `X-Fideleo-POS-Signature: v1=<hex HMAC-SHA256>`.
- Message signé : octets ASCII du timestamp, `.` puis octets HTTP bruts. La comparaison utilise une
  primitive constant-time. Fenêtre V1 inclusive : `abs(now - timestamp) <= 300 s`, configurable
  entre 30 et 900 secondes.
- Les références PostgreSQL désignent des variables serveur dont la valeur est du base64 canonique,
  décodé en 32 à 128 octets. Aucun secret, HMAC ou raw body n'est persisté ou journalisé.
- Limite V1 : 64 KiB sur `rawBody.length`, plafond serveur borné; quota par défaut 120 requêtes par
  minute et connexion, consommé seulement après authentification valide. À chaque consommation,
  la fonction privilégiée supprime uniquement les fenêtres terminées de la connexion courante;
  aucune permission `DELETE` directe n'est accordée au runtime.
- Le contrat OpenAPI partage avec le parseur les contraintes POS : bigint positif borné à
  `9223372036854775807`, liste canonique ISO-4217 et références 1..200 sans espace externe ni
  caractère de contrôle.
- `payload_hash = sha256(rawBody)` alors que `event_payload` contient la représentation validée et
  normalisée FID-55. `HTTP 202` n'est renvoyé qu'après commit.
- Même connexion/eventId/hash : même inbox et `DUPLICATE`. Hash différent : inbox canonique
  `QUARANTINED` et preuve append-only unique par hash. La quarantaine ne revient jamais à RECEIVED.

## Persistance et sécurité

- Tables : `pos_connection`, `pos_inbox`, `pos_inbox_conflict`, `pos_ingress_rate_bucket`.
- RLS activée et forcée, FK composites tenant-safe, aucun CRUD runtime. Les fonctions
  `fideleo_resolve_active_pos_connection`, `fideleo_consume_pos_ingress_quota` et
  `fideleo_receive_pos_event` sont `SECURITY DEFINER`, `search_path=pg_catalog`, sans EXECUTE PUBLIC.
- Le lookup initial ne retourne que les références de secret. Quota et réception revalident tenant
  et connexion ACTIVE sous la transaction pour fermer le TOCTOU.

## Validation

- 72 tests ciblés application, contrats, API et PostgreSQL : HMAC, raw bytes, timestamp, rotation,
  taille, contrat, quota, nettoyage borné, duplicate/conflit concurrent, rollback, RLS/tenant et
  absence d'Activity.
- `pnpm check` : 116 fichiers et 758 tests passés sur une base dédiée fraîche; secrets,
  architecture, OpenAPI/client, lint, typecheck et format passés. `pnpm build` : 12 tâches passées.
- Migration : fresh 0001→0027, upgrade 0026→0027 et rerun/status `applied=[]`, `pending=[]`.
- OpenAPI contrôlé et client généré deux fois à l'identique; la route expose deux schémas machine
  requis ensemble (`X-Fideleo-POS-Timestamp` et `X-Fideleo-POS-Signature`).

## Handoff et limites

FID-57 doit claim/traiter l'inbox, mapper Store/Membership, créer l'Activity POS et rapprocher les
retours orphelins/désordonnés. FID-58 qualifiera un fournisseur réel et son éventuel protocole
spécifique. La politique de rétention finale de l'inbox doit être décidée avant production; les
identités et hashes nécessaires à la déduplication ne doivent pas être purgés arbitrairement.
