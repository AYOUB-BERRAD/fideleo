# FID-25 — Gérer les consentements et préférences par canal

## Statut
- Jira: FID-25
- Branche: `feature/FID-25-consents-preferences`
- Base exacte: `2cf91ecc79edbbfd45ce5db0721a299fcaa1b2ad`
- Dépendance FID-24: Done
- Ne pas merger sans validation externe explicite.

## Objectif
Implémenter les décisions de consentement et préférences marketing par canal pour une Membership tenant-scoped, en conservant un historique append-only et une séparation stricte entre adhésion Membership et autorisation marketing.

## Invariants
- Une Membership peut exister et rester ACTIVE même si tous les consentements marketing sont refusés.
- Le consentement d’un tenant ne vaut jamais pour un autre tenant.
- L’identité Customer reste globale ; les décisions de consentement sont tenant-scoped et rattachées à la Membership.
- L’historique des décisions est append-only : aucune UPDATE/DELETE métier d’une décision historique.
- Chaque décision conserve au minimum canal, décision, texte/version de politique applicable, source de collecte et horodatage.
- L’état courant d’un canal est dérivé de la dernière décision applicable, jamais d’un écrasement de l’historique.
- Un retrait doit être effectif pour tout nouvel envoi marketing dès qu’il devient la dernière décision applicable.
- Aucune coordonnée globale n’implique automatiquement un consentement marketing.

## Architecture applicable
- ADR-002 : Customer global / données relationnelles tenant-scoped.
- ADR-005 + FID-22/FID-24 : PostgreSQL RLS tenant-owned, runtime NOSUPERUSER/NOBYPASSRLS, contextes transaction-locaux via `set_config(..., true)`.
- FID-24 : Membership = relation Customer↔Tenant consentie, RLS double perspective Customer/Tenant déjà livrée.
- FID-17 : OpenAPI v1 canonique, api-client généré, checker de rupture.
- FID-23 : Customer/session WorkOS ; ne pas utiliser WorkOS comme source d’autorité des consentements métier.

## Surface attendue
- Client : `PUT /v1/me/memberships/{membershipId}/consents/{channel}` conformément aux guidelines API existantes.
- Lecture Client de l’état courant et/ou de l’historique minimal nécessaire, sans exposer les autres tenants.
- Business : lecture tenant-scoped des consentements strictement nécessaires aux opérations autorisées ; aucune permission d’altérer l’historique au nom du Customer sauf exigence métier explicitement cadrée.
- OpenAPI/client généré obligatoires.

## Modèle à viser
Préférer une table d’événements/décisions append-only tenant-owned, par exemple `consent_decision`, avec identifiant opaque et clés vers Membership/tenant. Le modèle exact doit empêcher les liens cross-tenant au niveau SQL, idéalement via FK composite `(tenant_id, membership_id)` vers `membership(tenant_id,id)`.

Le canal doit être un enum métier borné à la V1 réellement requise ; ne pas inventer de canaux non nécessaires. Distinguer clairement marketing opt-in/opt-out des notifications transactionnelles nécessaires au service.

La source de collecte doit être bornée/validée (ex. CUSTOMER_APP, BUSINESS_ASSISTED si réellement permis) et ne doit pas permettre à un Staff de fabriquer un consentement marketing Customer sans preuve explicite.

## Sécurité/RLS
- Décisions de consentement tenant-owned avec ENABLE+FORCE RLS.
- Customer : accès uniquement aux décisions liées à ses propres Memberships.
- Tenant/Staff : accès uniquement au tenant autorisé, avec RBAC explicite.
- Customer+tenant ne doit jamais ouvrir une visibilité tenant-wide sur les autres Customers ; conserver la leçon/correction FID-24 sur les policies permissives OR-combinées.
- Aucun bypass RLS, SECURITY DEFINER ou rôle privilégié applicatif.
- Runtime sans DELETE/TRUNCATE et idéalement sans UPDATE sur les décisions append-only.

## Concurrence et ordre
Définir un ordre déterministe des décisions par Membership+canal. La lecture courante doit être stable même si deux décisions arrivent très proches. Utiliser un tuple stable (par ex. `recorded_at,id`) ou une séquence/version monotone si nécessaire. Tester deux écritures concurrentes et la détermination de la dernière décision applicable.

## Tests obligatoires
- Refus marketing n’empêche pas de rejoindre/rester membre.
- Tenant A opt-in / Tenant B opt-out sont indépendants.
- Opt-in puis retrait => état courant refusé, historique intact.
- Retrait puis nouvel opt-in => état courant accepté, historique intact.
- Customer X ne lit/écrit jamais les consentements de Customer Y.
- Tenant A ne lit jamais Tenant B.
- Customer+tenant ne voit jamais les autres Customers du tenant.
- Aucun UPDATE/DELETE historique par `fideleo_app`.
- Pool reuse/rollback ne fuit aucun contexte.
- Staff permissions/champs minimisés ; Analyst pas de PII nominative par défaut.
- OpenAPI/client, non-régressions FID-21..FID-24, migrations rerunnable/status, CI PostgreSQL/Redis.

## Hors périmètre
- Campagnes et envoi effectif de communications.
- QR FID-26.
- Export/fermeture/effacement global Customer FID-27.
- Points/visites/ledger/rewards/tiers/challenges/streaks.
- Paiement/wallet/Missions/Collections/Parrainage.
- Broker/outbox/Kafka/microservices.

## Handoff final à maintenir
Mettre à jour uniquement avec : modèle SQL final, canaux/sources retenus, RLS, endpoints, logique de dernière décision, tests exacts, migration, SHA, PR, CI et risques résiduels.
