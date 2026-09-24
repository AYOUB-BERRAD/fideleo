# FID-38 — Accueil client et fidélités

## Objectif et périmètre livré

FID-38 rend C01 à C05 utilisables dans l'application Customer : reprise de la session existante,
accueil avec Memberships paginées, sélection d'enseigne isolée, émission/renouvellement du QR
serveur, découverte minimale d'enseignes et adhésion. C08, C09 et C10 restent accessibles sans
modifier leurs règles Reward, Grant ou Redemption.

La navigation est un état typé local à l'application Expo. Elle n'ajoute pas de nouvelle stack de
navigation et ne remplace ni `CustomerSessionManager`, ni `CustomerRequestContext`. Les nouveaux
écrans consomment `@fideleo/ui-native` et `@fideleo/design-tokens`.

## APIs et persistance

- Réutilisées : `GET /v1/me/memberships`, `POST /v1/me/qr-tokens` et
  `POST /v1/tenants/{tenantId}/memberships`.
- Ajout additive : `GET /v1/me/merchants`, projection Customer-safe paginée/recherchable des tenants
  actifs ayant un programme publié, des magasins actifs et de la Membership du Customer courant.
- Migration `0023_fid_38_customer_merchant_directory.sql` : fonction étroite
  `SECURITY DEFINER`, sans nouvelle table ni lecture runtime brute cross-tenant.

La reprise d'une adhésion dont la réponse est incertaine relit les Memberships serveur. L'unicité
PostgreSQL Customer/tenant reste la garantie durable ; l'interface déduplique également les pages,
parcourt jusqu'à la cible ou la fin et refuse un curseur serveur répété.

## Invariants d'interface

- Toute requête dépendante porte les générations session, Customer, Membership et requête. Une
  réponse obsolète ne modifie ni données, ni curseur, ni erreur, ni chargement du contexte courant.
- L'accueil n'est marqué chargé qu'après acceptation de la réponse courante. Une navigation qui
  invalide le chargement initial entraîne donc un nouveau chargement au retour.
- Les métadonnées d'enseignes nécessaires aux Memberships chargées sont résolues sur les pages du
  directory jusqu'aux tenants recherchés. Elles sont distinctes des résultats filtrés de C04.
- Un changement A vers B vide les projections tenant-scoped avant le chargement B ; le retour tardif
  de A est ignoré.
- Le QR affiché provient uniquement du token opaque serveur. À `now >= expiresAt`, sa valeur n'est
  plus présentée comme valide et le renouvellement est proposé.
- C05 sépare explicitement l'adhésion du consentement marketing ; aucun `customerId` n'est envoyé.

## Validation

- Présentation Customer ciblée, cycle session/contexte, pagination, reprise d'adhésion et QR :
  25 tests Vitest (composant monté, intégration du vrai gestionnaire de session et helpers) réussis
  avec transport contrôlé. Ils couvrent aussi un nom hors première page, le retour après chargement
  initial invalidé, une reprise d'adhésion en page 21 et l'indépendance Home/Discovery.
- API/PostgreSQL réel : 3 tests de projection, pagination/recherche, isolation A/B et adhésion
  rejouée ; la base contient exactement une Membership Customer/tenant.
- Migration : base PostgreSQL 18 vierge `0001→0023`, upgrade isolé `0022→0023`, second passage
  `applied=[]`, statut `pending=[]` et aucune base temporaire résiduelle.
- Client : deux générations successives bit-à-bit identiques ; compatibilité OpenAPI additive verte.
- `pnpm install --frozen-lockfile` réussi ; `pnpm check` réussi avec 97 fichiers / 617 tests ;
  `pnpm build` réussi avec 12 tâches.

## Limites et handoff

Le QR est fourni sous forme de code serveur copiable avec alternative accessible ; aucune dépendance
graphique QR n'est ajoutée. Aucun test appareil/simulateur n'est revendiqué. FID-39 reste propriétaire
de la progression, des soldes et de l'historique ; FID-41 du profil transverse ; FID-73 de la carte,
géolocalisation, proximité, ranking et annuaire enrichi.
