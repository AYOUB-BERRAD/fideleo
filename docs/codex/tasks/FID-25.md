# FID-25 — Gérer les consentements et préférences par canal

## État final

- Branche : `feature/FID-25-consents-preferences`, base exacte
  `main@2cf91ecc79edbbfd45ce5db0721a299fcaa1b2ad`.
- SHA d'implémentation : `61f03def7017f774d4a3b13d315970d59b6d746b`.
- PR : https://github.com/mahirattar/fideleo/pull/10, ouverte vers `main`, non mergée.
- CI : https://github.com/mahirattar/fideleo/actions/runs/34950086863, quality gate réussi sur
  PostgreSQL 18 + Redis 7 pour le SHA d'implémentation.

## Modèle SQL et décisions

- Migration additive `0008_fid_25_consents.sql`; migrations 0001..0007 inchangées.
- Table tenant-owned `consent_decision` : UUID opaque, `tenant_id`, `membership_id`, canal,
  décision, snapshot texte/version, source, séquence et `recorded_at` serveur.
- FK composite `(tenant_id,membership_id) → membership(tenant_id,id)` avec `ON DELETE RESTRICT`.
- Canal V1 minimal : `EMAIL`. Aucun SMS, WhatsApp, push ou message transactionnel n'est modélisé.
- Décisions explicites : `GRANTED`, `DENIED`. Source unique : `CUSTOMER_APP`, dérivée serveur.
- Politique canonique : `email-marketing-v1`; texte exact snapshoté à chaque décision. Le caller ne
  peut fournir ni texte, source, tenant/customer, subject fournisseur ni timestamp.
- Historique faisant foi, sans colonne mutable de consentement. Le rôle runtime a seulement
  `SELECT, INSERT`; `UPDATE, DELETE, TRUNCATE` sont révoqués.

## Ordre, lifecycle et RLS

- `decision_sequence bigint` est unique par `(tenant_id,membership_id,channel)`. La ligne
  Membership est verrouillée `FOR UPDATE`, puis la séquence suivante est allouée atomiquement : les
  écritures concurrentes ont un ordre total stable. L'état courant est le plus grand numéro.
- Le retrait ajoute `DENIED` et devient immédiatement courant. PostgreSQL reste la source de vérité;
  aucun cache ni moteur de campagne n'a été ajouté.
- Le port `CanSendMarketingCommunication` relit l'état tenant-scoped au moment de l'envoi et refuse
  par défaut absence, décision négative ou Membership non ACTIVE.
- Refuser le marketing ne change jamais Membership. `CLOSED` conserve l'historique et bloque une
  nouvelle décision; le rejoin réutilise la même Membership et son historique.
- `consent_decision` a `ENABLE/FORCE RLS`. Customer SELECT/INSERT passe par sa propre Membership;
  tenant SELECT exige l'absence de principal Customer. Le contexte Customer+Tenant reste
  Customer-scoped. `fideleo_app` reste `NOSUPERUSER NOBYPASSRLS`.
- Aucune policy existante Tenant/Store/Staff/Customer/Membership n'a été modifiée.

## API, permissions et contrats

- Customer bearer uniquement :
  - `GET /v1/me/memberships/{membershipId}/consents` : états courants minimaux;
  - `PUT /v1/me/memberships/{membershipId}/consents/{channel}` : ajoute une décision.
- Body PUT : `decision`, `policyVersion`. Réponse : `channel`, `decision`, `policyVersion`,
  `recordedAt`. L'historique et le texte juridique ne sont pas exposés à l'UI V1.
- Aucun endpoint Business et aucune écriture Staff, quel que soit le rôle. Le bearer Staff est rejeté
  sur ces routes Customer.
- OpenAPI v1 canonique étendu sans rupture; `@fideleo/api-client` régénéré et reproductible.
- Registre logique `consent.decision-recorded` v1 : membershipId, canal, décision, version, sans PII.
  Aucun outbox/broker et aucune publication durable ne sont revendiqués.

## Validation

- Versions : Node `24.19.0`, pnpm `10.34.5`; `pnpm install --frozen-lockfile` réussi.
- Ciblé : 11 fichiers / 86 tests consent, contrats, PostgreSQL, API, FID-21, FID-23 et FID-24.
- Gate local : `pnpm check`, 41 fichiers / 218 tests; secret scan, frontières, OpenAPI, génération,
  lint, typecheck et format tous réussis.
- `pnpm build` réussi; probes compilés : live/readiness 200 et routes protégées 401 sans bearer.
- Base neuve : migrations 0001→0008 appliquées; second migrate `applied=[]`; status `pending=[]`;
  tests consent/API/Membership 3 fichiers / 22 tests réussis sur cette base.
- Double génération api-client : checksum identique
  `f5b1de13e87b56b6831a82294685cd23ea380532cd24bef91fb310cd940bacf6`.
- CI GitHub : metadata PR, secrets, OpenAPI vs base, migrations/rerun/status, `pnpm check`, build et
  probes réussis sur PostgreSQL 18 + Redis 7.

## Risques et reprises

- V1 ne couvre que l'e-mail et l'app Customer, faute d'autre canal/source canonique. Tout ajout exige
  enum, contrat, migration et tests dédiés; aucune source Business assistée n'est autorisée.
- Le texte `email-marketing-v1` doit recevoir la validation juridique avant production. Une nouvelle
  formulation exige une nouvelle version et un nouveau snapshot; les anciennes lignes restent intactes.
- La lecture Business/Customer 360 et le moteur de campagne restent hors périmètre. Le futur sender
  doit utiliser le port de recontrôle sans cache stale.
- La CI signale seulement l'avertissement GitHub Actions sur Node 20 des actions v4 forcées sous
  Node 24; aucun échec FID-25.
