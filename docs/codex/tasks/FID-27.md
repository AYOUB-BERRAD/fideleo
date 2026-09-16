# FID-27 — Gérer export, fermeture et effacement client

## Base, branche et état

- Base exacte : `main@078fdb61f70558ed11cbe62f4ea3404b5f2873b3` (post-FID-26).
- Branche : `feature/FID-27-customer-data-rights`; préparation :
  `3b06b5055d3ff80fc9de9179aab4e69f6d931a10`.
- Jira : FID-27 / US-014. ADR applicables : ADR-002, ADR-005, ADR-011.
- Implémentation : `838f188260d06f79befc292d2b4472adf5288504`; PR :
  https://github.com/mahirattar/fideleo/pull/12 vers `main`, non mergée.
- Implémentation locale validée; aucun merge sans revue indépendante puis `GO merge FID-27`.

## Modèle SQL et privilèges

- Migration additive unique `0010_fid_27_customer_data_rights.sql`; 0001..0009 inchangées.
- `customer_export_grant`, globale et sans PII/blob : UUID opaque, `customer_id`, émission,
  expiration, révocation et premier téléchargement. TTL serveur : 10 minutes.
- `customer_erasure_journal`, global et sans PII : UUID, `customer_id`, version 1, événements
  append-only `REQUESTED`/`APPLIED`, date canonique; unicité par Customer/version/type.
- Pas de `tenant_id` artificiel ni RLS sur ces tables globales. Le runtime n'a aucun accès table
  direct; fonctions SECURITY DEFINER strictement `app.customer_id`-scoped. Pas d'UPDATE, DELETE ni
  TRUNCATE runtime sur le journal. Rôle `fideleo_app` NOSUPERUSER/NOBYPASSRLS.

## API et export

- Customer bearer uniquement, sans `customerId` fourni : `POST /v1/me/exports`,
  `GET /v1/me/exports/{exportId}`, `POST /v1/me/closure`, `POST /v1/me/erasure`.
- Le grant retourne `exportId`, URL relative et `expiresAt`; le lien seul n'est pas une credential.
  Accessible à `expiresAt - 1 ms`, refusé à `expiresAt`, après expiration/révocation/fermeture/effacement.
- Aucun snapshot PII persistant. Le téléchargement verrouille/revalide Customer+grant puis lit dans
  la même transaction : profil exportable (id, email vérifié et dates/lifecycle), Memberships de ce
  Customer dans tous ses tenants, historique complet Consent de ces seules Memberships (id, canal,
  décision, policy version/texte, source, séquence, date).
- Exclus : provider/subject, autre Customer, QR/token/hash/contexte Business, sessions/credentials,
  Staff, audit interne et secrets. Réponses fermeture/effacement : `{status: "CLOSED"}`.

## Fermeture et état CLOSED

- Fermeture idempotente sous verrou Customer : conserve Membership/Consent, fixe une seule valeur
  `closed_at`, révoque QR actifs et grants export, puis révoque la session WorkOS courante.
- `CUSTOMER_CLOSED` est le Problem 409 stable pour les endpoints Customer opérationnels. Aucun
  nouveau join/rejoin, consentement, QR ou export. L'activation Business vérifie aussi Customer ACTIVE.
- Le profil Membership Business rend `verifiedEmail: null` pour un Customer CLOSED; le placeholder
  technique d'effacement n'est jamais exposé. `CanSendMarketingCommunication` retourne false.

## Effacement, WorkOS et cohérence

- Stratégie : purge/désidentification irréversible des PII applicatives avec conservation minimale
  des références et historiques, jamais `DELETE customer`.
- Ordre : événement `REQUESTED` durable; Customer immédiatement CLOSED + QR/grants révoqués;
  `WorkOS.userManagement.deleteUser(subject)`; puis DB `provider=erased`,
  `subject=erased:<uuid>`, `verified_email=erased+<uuid>@example.invalid`, événement `APPLIED`.
- Un 404 WorkOS est un succès idempotent; une panne provider garde provider/subject en DB pour retry,
  mais le Customer est déjà non opérationnel. Si la DB échoue après suppression provider, la CLI
  ops `erasure-journal:resume` reprend tout `REQUESTED` sans `APPLIED` avec
  `DATABASE_MIGRATION_URL`; elle verrouille le Customer, rappelle WorkOS (404 = succès), puis
  réutilise `fideleo_apply_customer_erasure` sous contexte Customer explicite.
- La session active est revalidée côté WorkOS et provider/subject sont recroisés avec PostgreSQL.
  Aucune primitive Customer de step-up/ré-auth récente n'existe dans l'intégration actuelle : limite
  explicite, sans faux MFA ni `confirm=true`.
- Memberships et ConsentDecisions append-only restent intacts; QR non consommés sont révoqués; les
  contextes historiques restent. Les futurs ledgers devront référencer l'UUID opaque sans PII;
  aucun ledger n'est créé ici.

## Journal externe et restore/replay

- Format JSONL strict : `{"schemaVersion":1,"customerId":"uuid","erasedAt":"ISO-8601"}`;
  aucun email, subject, provider, tenant ni liste de Memberships.
- Commandes internes silencieuses : `erasure-journal:export` (stdout JSONL pur) et
  `erasure-journal:replay` (stdin), via le rôle migration/ops. Parser strict, replay par Customer,
  idempotent; un Customer absent donne `MISSING` sans arrêter le batch.
- `erasure-journal:resume`, côté API/ops et sans HTTP, utilise le rôle migration et les credentials
  WorkOS Customer. Sa sortie contient seulement les compteurs `applied`, `pending`, `failed`.
  Une panne provider laisse `REQUESTED` pending sans anonymiser PostgreSQL; la prochaine exécution
  reprend. Après succès, l'effacement apparaît dans l'export JSONL.
- En exploitation, la copie JSONL doit être stockée/répliquée séparément de la sauvegarde
  restaurable puis rejouée après restore. FID-27 ne fournit ni S3/GCS ni orchestration backup.
- Test PostgreSQL : PII A → effacement → tombstone externe → restauration simulée de PII A au même
  UUID sans journal → replay deux fois → placeholders stables, 2 événements, FK Membership/Consent
  intactes, aucune ancienne PII retrouvable.

## Concurrence, validation et risques

- Verrou Customer commun aux grants, download, fermeture, effacement, émission/consommation QR;
  téléchargements cohérents et absence de TOCTOU post-effacement.
- Tests PostgreSQL : cross-Customer/cross-tenant, frontières TTL, 12 fermetures, 12 effacements,
  fermeture+effacement, export+effacement, reprise ops après WorkOS réussi/DB échouée, panne provider
  puis retry, restore/replay double, recherche PII, QR/Consent/Membership, privilèges et RLS; tests
  domaine/application/API/WorkOS/OpenAPI en place.
- Validation locale : Node 24.19.0/pnpm 10.34.5, installation frozen, `pnpm check`
  (50 fichiers/282 tests), `pnpm build`, OpenAPI contre `origin/main`, génération client répétée
  bit-à-bit, secret scan et frontières d'architecture. PostgreSQL 18.6 vierge migré 0001→0010;
  second migrate et status : `pending=[]`. Redis 7.4.11 et probes API compilée : live/ready 200,
  routes FID-27 sans bearer 401. Quality gate GitHub PostgreSQL 18 + Redis 7 vert sur la PR avant
  correction du blocker de reprise (run réellement revu `35017655956`). Corps PR conforme :
  `Jira: FID-27` et `ADR: ADR-002, ADR-005, ADR-011`.
- Risques : l'infrastructure externe de conservation du JSONL et la politique légale de rétention
  restent à fournir avant production; le step-up Customer reste absent. La reprise ops est manuelle
  et doit être supervisée/planifiée par l'exploitation avant production.
