# FID-24 — Créer et administrer les memberships consenties

Status: In Progress — implementation pending
Parent: FID-3
Branch: `feature/FID-24-customer-memberships`
Base main: `f0db9eabb27aa8ee422344de593d228b4c4f8d0f`

## Objectif Jira

US-011 — relation volontaire entre le Customer global Fideleo et un Tenant.

Critères d’acceptation:
- deux requêtes concurrentes/répétées pour rejoindre le même tenant créent une seule Membership;
- le QR seul ne crée jamais une Membership;
- un tenant ne peut ni lire ni modifier les Memberships d’un autre tenant.

Dépendances livrées: FID-22 (RLS tenant) et FID-23 (Customer global/session Customer).

## Décisions durables

- `customer` reste global, sans `tenant_id` et hors RLS.
- La nouvelle Membership est tenant-owned et porte obligatoirement `tenant_id` + `customer_id`.
- Invariant SQL: une seule relation par `(tenant_id, customer_id)`; les retries/races doivent converger vers la même Membership.
- La Membership suit le modèle métier documenté: `ACTIVE`, `SUSPENDED`, `CLOSED`; une réactivation explicite réutilise la même relation et conserve l’historique autorisé.
- Une fermeture/suspension ne supprime jamais le Customer global.
- Toute lecture/écriture Membership passe par `withTenantTransaction` et la RLS `FORCE ROW LEVEL SECURITY`.
- Les FK tenant-owned utilisent les contraintes composites nécessaires pour empêcher tout mélange de tenant.
- Le Customer authentifié peut lire ses Memberships via un endpoint `me` adapté; le Staff ne peut lire que les Memberships du tenant courant et uniquement un profil minimal nécessaire.
- Ne jamais exposer `provider`, `subject` ou l’UUID Customer global au Staff si le contrat métier peut utiliser `membership_id` + profil minimal.
- L’email vérifié global ne devient pas un consentement marketing. Les consentements/préférences par canal restent FID-25.
- Le QR reste hors création d’adhésion: FID-26 pourra résoudre vers une Membership existante ou un parcours de consentement, jamais créer implicitement la relation.
- Aucun point, visite, reward, tier, challenge, streak ou loyalty account dans FID-24.

## Contrats et événements

- Toute nouvelle route est décrite dans l’OpenAPI v1 canonique et le client généré est régénéré/idempotent.
- Utiliser les codes Problem partagés existants; ajouter un code seulement s’il est réellement nécessaire.
- Si `MembershipJoined v1` est matérialisé dans le registre FID-17, son payload doit rester minimal, versionné et sans email/téléphone par défaut.
- Ne pas ajouter broker, outbox ou event sourcing dans ce ticket.

## Validation attendue

- migration additive suivante (`0007_*`), sans modifier 0001..0006;
- tests domaine/application Membership;
- tests PostgreSQL réels: unicité, concurrence, réactivation, RLS tenant A/B, absence de contexte tenant, privilèges runtime minimaux;
- tests API Customer/Staff et non-régression FID-21/FID-22/FID-23;
- preuve explicite qu’aucun flux QR ne crée de Membership;
- OpenAPI compatibility, client généré deux fois sans diff, secret scan, boundaries, `pnpm check`, `pnpm build`, migrations rerunnable/status et CI GitHub PostgreSQL/Redis.

## Hors périmètre

FID-25 consentements marketing; FID-26 QR; FID-27 export/fermeture/effacement Customer; fidélité/ledger/rewards/tiers/challenges/streaks; POS; campagnes; paiement/wallet; broker/outbox/microservices.

Ne pas merger la PR sans revue indépendante et autorisation explicite `GO merge FID-24`.
