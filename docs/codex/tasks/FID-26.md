# FID-26 — Émettre et résoudre le QR client

## Statut
- Jira: FID-26
- Branche: `feature/FID-26-customer-qr`
- Base exacte: `b103d7c48d3fcb5b0afd75ec2bcb2fe5a6293b90`
- Dépendances FID-21 et FID-24: Done
- FID-25: Done, sans dépendance fonctionnelle QR
- Ne pas merger sans validation externe explicite.

## Objectif
Permettre au Customer authentifié d’émettre un QR court et opaque, puis au staff authentifié de le résoudre dans un tenant/store autorisé afin d’obtenir uniquement le contexte Membership minimal de ce tenant. Un scan est une identification contextuelle, jamais une adhésion ni une opération de fidélité.

## Invariants
- Le QR/token ne contient jamais Customer UUID, Membership UUID, email, téléphone, provider/subject WorkOS, tenant ou store en clair.
- Token aléatoire à forte entropie ; seul un hash est persisté côté serveur.
- TTL V1 cible: 60 secondes, calculé côté serveur.
- Token expiré, révoqué ou déjà consommé/résolu avec succès est inutilisable.
- Une résolution réussie produit un contexte d’opération opaque lié au staff, tenant, store et Customer/Membership résolus côté serveur.
- Le contexte d’opération est borné dans le temps et ne constitue jamais une autorisation à gagner/dépenser des unités.
- Aucun scan ne crée de Membership. Si aucune Membership n’existe dans le tenant scannant, retourner un résultat borné indiquant qu’un parcours Customer explicite est requis, sans révéler les autres Memberships.
- Le staff ne reçoit jamais le Customer UUID global ni la liste des autres enseignes/Memberships.
- Un tenantId/storeId fourni par l’appelant ne confère aucun droit : StaffAuthorization et scopes magasins FID-21 doivent être relus côté serveur.
- Une Membership CLOSED/SUSPENDED ne doit pas être présentée comme ACTIVE ; le résultat expose uniquement le statut minimal nécessaire.

## Architecture applicable
- ADR-011/FID-21: WorkOS Staff, rôles/scopes PostgreSQL et `StaffAuthorization` côté serveur.
- ADR-002/FID-23: Customer global.
- ADR-005/FID-22/FID-24: isolation tenant, RLS, Membership Customer↔Tenant.
- FID-24: le QR seul ne crée jamais de Membership.
- FID-17: OpenAPI v1 canonique et client généré.
- docs/06-security.md: token opaque/forte entropie, TTL 60 s, stockage haché, contexte d’opération, anti-replay.
- docs/07-api.md: `POST /v1/me/qr-tokens` et `POST /v1/business/qr-resolutions`.

## Surface attendue
### Customer
- `POST /v1/me/qr-tokens` — Customer bearer uniquement, émission d’un token QR court.
- Prévoir une révocation explicite ou une stratégie serveur démontrable permettant de satisfaire « token révoqué inutilisable » sans inventer un gros lifecycle.

### Business
- `POST /v1/business/qr-resolutions` — Staff bearer uniquement.
- La requête comporte le token scanné et le store cible ; le tenant doit être sélectionné et revalidé selon les patterns API existants.
- Avant résolution : revalider Staff ACTIVE, tenant, permission de scan et scope sur le store.
- Réponse minimale : contexte d’opération opaque + état de résolution (`MEMBERSHIP_FOUND` / `MEMBERSHIP_REQUIRED` ou équivalent), membershipId uniquement lorsqu’il appartient au tenant courant, statut Membership minimal et éventuellement profil minimal déjà permis par FID-24.
- Ne jamais retourner Customer global id, provider, subject, WorkOS ids ou autres Memberships.

## Modèle de données à viser
Migration additive `0009_*`, sans modification 0001..0008.

Séparer conceptuellement :
1. `customer_qr_token` global Customer-owned : id opaque interne, customer_id, token_hash, issued_at, expires_at, revoked_at/consumed_at selon stratégie, aucun token brut persisté.
2. `qr_operation_context` tenant-owned : id/nonce opaque, tenant_id, store_id, staff membership/user context, membership_id nullable si aucune relation, timestamps/expiration et état strictement nécessaire.

Le schéma exact peut être adapté si une solution plus simple conserve tous les invariants. Utiliser FK composites tenant-owned lorsque pertinent. Le token global ne doit pas devenir un canal d’énumération Customer.

## Sécurité et anti-replay
- Génération CSPRNG (`node:crypto`), entropie suffisante malgré une représentation QR compacte.
- Comparaison via hash/index serveur ; ne jamais logger le token brut.
- TTL basé sur l’horloge serveur.
- Résolution atomique : concurrence de deux scans du même token ne peut pas créer deux contextes actifs indépendants si la règle retenue est one-shot.
- Si le token est one-shot, consommation atomique (`UPDATE ... WHERE consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING` ou équivalent).
- Un token invalide/expiré/révoqué/consommé doit produire une erreur générique qui n’indique pas si un Customer existe.
- Le contexte d’opération possède son propre TTL et ne contient aucun secret réutilisable pour authentifier un Customer.
- Aucune signature/JWT autoportant avec Customer UUID : préférer opaque + hash serveur pour la V1.

## RLS / isolation
- `qr_operation_context` est tenant-owned avec ENABLE+FORCE RLS.
- Staff/tenant ne voit que son tenant ; store scope reste vérifié par l’application/RBAC.
- Aucun principal Customer ne doit obtenir une vue tenant-wide par combinaison de policies.
- `customer_qr_token` est global mais accessible uniquement via un port Customer dédié ; ne pas l’exposer à des requêtes tenant arbitraires.
- Runtime NOSUPERUSER/NOBYPASSRLS ; privilèges minimum nécessaires.
- Ne pas modifier les policies Membership/Consent existantes sauf nécessité démontrée.

## Permissions
Réutiliser le RBAC FID-21. Introduire une permission nommée dédiée au scan/résolution si le modèle de permissions l’exige, plutôt que détourner `memberships.read` ou `loyalty.earn`.
- Cashier : résolution seulement sur ses stores autorisés.
- Manager/Owner : résolution si cohérente avec leurs scopes/all_stores.
- Marketing/Analyst : pas de résolution QR opérationnelle par défaut.
- Un rôle autorisé au scan n’obtient aucune permission de crédit/ledger par ce fait.

## Membership
- Si Customer possède une Membership dans le tenant courant, résoudre uniquement celle-ci.
- Ne jamais rechercher/retourner les Memberships d’autres tenants au staff.
- Si aucune Membership : `MEMBERSHIP_REQUIRED`/équivalent, sans création automatique.
- CLOSED/SUSPENDED restent leurs états réels ; aucun scan ne les réactive.
- Le staff ne reçoit pas le Customer UUID global.

## Tests obligatoires
- token brut absent de la DB ; hash seul persisté.
- tokens différents ont des valeurs/hashes distincts ; entropie/format borné.
- expiration à 60 s serveur et frontière juste avant/après expiration.
- révocation rend le token inutilisable.
- résolution valide Staff+tenant+store autorisé fonctionne.
- mauvais tenant, mauvais store, staff sans scope, staff suspendu/révoqué refusés.
- Marketing/Analyst refusés si non autorisés.
- Customer bearer ne peut appeler la résolution Business ; Staff bearer ne peut émettre un QR Customer.
- Customer X avec Memberships A+B scanné chez A => seul membership A visible.
- scan chez C sans Membership => aucune création, aucun identifiant des A/B révélé.
- Membership SUSPENDED/CLOSED non réactivée.
- scan seul ne crée aucune Activity, LoyaltyAccount, LedgerEntry, point, visite ou reward.
- deux résolutions concurrentes du même token respectent la stratégie anti-replay et n’engendrent pas plusieurs effets.
- token inconnu/expiré/révoqué/consommé réponses non énumérantes.
- RLS tenant A/B, pool max=1, rollback et absence de fuite de contexte.
- migrations 0001..0009 rerunnable/status.
- non-régression FID-21..FID-25.

## Hors périmètre
- création de Membership par scan ;
- points/visites/Activity/LoyaltyAccount/ledger ;
- rewards/redemptions ;
- paiement/wallet ;
- QR offline garanti ;
- POS ;
- campagnes/automations ;
- Customer 360 ;
- FID-27 export/effacement Customer ;
- Missions/Collections/Parrainage ;
- Kafka/outbox/microservices.

## Handoff final à maintenir
Mettre à jour uniquement avec : modèle SQL final, format/entropie/TTL token, hash/révocation/consommation, contexte opération, RBAC/store scope, RLS, endpoints et réponses minimales, anti-replay/concurrence, tests exacts, migration, SHA, PR, CI et risques résiduels.