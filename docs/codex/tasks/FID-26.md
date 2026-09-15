# FID-26 — Émettre et résoudre le QR client

## Modèle SQL final

- `customer_qr_token` globale : UUID interne, Customer global, hash unique, émission/expiration,
  révocation et consommation exclusives.
- `qr_operation_context` tenant-owned : résolution opaque, tenant, store, StaffMembership, Customer
  interne, Membership nullable, outcome et expiration. FK composites tenant/store/staff/membership.
- Migration additive `0009_fid_26_customer_qr.sql`; migrations 0001..0008 inchangées.

## Token, hash, TTL et lifecycle

- `randomBytes(24)` via `node:crypto`, base64url sans padding, 32 caractères, 192 bits d'entropie.
- Aucun payload JSON ni identifiant Customer/Membership/tenant/store/WorkOS/PII dans le token.
- SHA-256 déterministe sur le token UTF-8 ; seul le hash de 32 octets est persisté.
- TTL token serveur : 60 secondes ; valide à `expiresAt - 1 ms`, invalide à `expiresAt`.
- Émission et révocation explicite prennent le même verrou `FOR UPDATE` sur la ligne Customer : les
  mutations d'un Customer sont totalement ordonnées. `GREATEST(timestamp demandé, issued_at)`
  neutralise un timestamp capturé avant le verrou sans permettre `revoked_at < issued_at`.
- Consommation one-shot par UPDATE conditionnel atomique ; inconnu, expiré, révoqué et consommé
  retournent uniformément `QR_TOKEN_INVALID`.

## Contexte, RBAC et RLS

- TTL contexte : 3 minutes, distinct du TTL QR. Aucune opération loyalty/visite/reward n'est créée.
- Permission dédiée `qr.resolve` : Owner, Manager et Cashier ; Marketing/Analyst refusés.
- `StaffAuthorization` précède la résolution ; Staff/StaffMembership/tenant/store ACTIVE et scope
  magasin sont aussi revalidés dans la transaction avant le lookup token.
- `qr_operation_context` : ENABLE+FORCE RLS, policy Business tenant transaction-local activée
  uniquement si `fideleo_current_customer_id() IS NULL`, runtime NOSUPERUSER/NOBYPASSRLS,
  SELECT/INSERT seulement ; aucune policy Customer.
- `customer_qr_token` : aucun privilège table runtime ; fonctions SQL étroites SECURITY DEFINER pour
  émission, révocation et consommation. Membership/Consent RLS inchangées.

## Endpoints et réponses

- `POST /v1/me/qr-tokens`, Customer bearer uniquement : `{ token, expiresAt }`.
- `POST /v1/business/qr-resolutions`, Staff bearer uniquement : `{ resolutionId,
  status: MEMBERSHIP_FOUND, membershipId, membershipStatus, expiresAt }` ou `{ resolutionId,
  status: MEMBERSHIP_REQUIRED, expiresAt }`.
- Aucun endpoint public, `customerId`, PII, provider/subject, autre tenant ou autre Membership.
- Une Membership absente n'est jamais créée ; ACTIVE/SUSPENDED/CLOSED restent inchangées.

## Validation

- Tests domaine/application/contrats/API et PostgreSQL : format/entropie, hash-only, frontière
  d'expiration, révocation/remplacement, consommation/replay, rollback, FK, RLS A/B, pool max=1,
  absence de fuite, audiences, JSON exact, scopes adversariaux et états Staff/Membership. Un contexte
  Customer+Tenant ne lit aucune ligne et son INSERT direct est refusé avec `42501`.
- Concurrence PostgreSQL : 12 émissions simultanées donnent 12 lignes, exactement 1 token actif,
  aucune incohérence temporelle, puis 1 seule résolution du token final ; issue+revoke est ordonné.
  Les 12 scans simultanés existants donnent exactement 1 réussite et au plus 1 contexte.
- Scan sans Membership : aucun changement Customer/tenant/store/staff/Membership/Consent ; seules
  consommation QR et création du contexte sont autorisées.
- OpenAPI v1 compatible avec `origin/main`; client généré deux fois sans diff.
- Node 24.19.0 / pnpm 10.34.5 : install frozen, `pnpm check` (45 fichiers, 252 tests) et
  `pnpm build` verts. OpenAPI compatible avec `origin/main`; double génération sans diff ; probes
  compilées live/ready 200 et deux routes QR sans bearer 401.
- PostgreSQL local 18.6 : migration 0001→0009 sur base vierge, second migrate et status sans pending ;
  rôle runtime et privilèges/RLS contrôlés.
- SHA correctif revue indépendante : `b84aa59fd669c6fd16a1e48c27a2497884852fdb`.
- PR ouverte vers `main`, non mergée : https://github.com/mahirattar/fideleo/pull/11.
- CI GitHub PostgreSQL 18 + Redis 7 : run `35010544736` réussi (métadonnées, secrets, OpenAPI,
  migrations/rerun/status, check, build et probes).

## Risques et reprise

- Rate limiting/quotas antifraude, consommation du contexte par les futures commandes et QR offline
  restent hors FID-26. Aucun event/outbox/broker ajouté.
- Branche `feature/FID-26-customer-qr`, base exacte
  `b103d7c48d3fcb5b0afd75ec2bcb2fe5a6293b90`; ne pas merger sans validation externe.
