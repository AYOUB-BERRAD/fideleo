# Database

Le modèle logique reste dans `docs/data-model.json` et l’ERD. Aucune migration métier n’est
présente ou simulée en L0.

Les fichiers SQL sont ordonnés dans `migrations/` avec le format `NNNN_description.sql`. Le runner
vérifie leur checksum, sérialise les exécutions avec un advisory lock et enregistre les versions dans
la table technique globale `fideleo_schema_migrations`.

```bash
pnpm --filter @fideleo/database migrate:status
pnpm --filter @fideleo/database migrate
```

Ces commandes utilisent `DATABASE_MIGRATION_URL`, jamais le rôle runtime. Le rôle de migration
possède les futurs objets ; `fideleo_app` ne doit être ni owner, superuser, ni `BYPASSRLS`. Les
migrations métier devront ajouter explicitement grants, RLS, contraintes composites, rollback et
tests PostgreSQL avant le branchement d’un endpoint métier.

## FID-19 — tenant onboarding

`0002_fid_19_tenant_onboarding.sql` crée uniquement `tenant` et `audit_event`. L'unicité du slug et
le schéma JSONB de marque sont contraints par PostgreSQL. Le rôle runtime peut créer/lire les deux
ressources et ne peut modifier que le statut et les horodatages de suspension du tenant ; il ne peut
ni modifier, ni supprimer, ni tronquer l'audit.

Les migrations appliquées sont immuables et il n'existe pas de commande `down`. Avant application,
le rollback consiste à ne pas déployer la version. Après application, toute correction ou retrait
doit être une nouvelle migration forward-only qui préserve d'abord les tenants et audits existants ;
les tables ne doivent pas être supprimées automatiquement.

## FID-20 — store management

`0003_fid_20_store_management.sql` ajoute la table `store`, la contrainte unique
`(tenant_id, code)`, les contraintes d'état, de marque et d'horaires, puis étend les valeurs autorisées
de l'audit pour les mutations magasin. La fonction immuable `fideleo_store_hours_valid` protège la
structure des sept jours, le format des heures et l'absence de chevauchement en complément des
validations domaine/API. Le rôle runtime ne peut ni supprimer un magasin, ni modifier son code ou
son tenant, ni altérer l'historique d'audit.

La migration ne met pas en place de RLS : celle-ci appartient explicitement à FID-22 et dépend de
l'acceptation de l'ADR correspondant. Avant application, le rollback reste l'absence de déploiement ;
après application, toute correction doit prendre la forme d'une nouvelle migration forward-only.

## FID-21 — Staff et autorisations

`0004_fid_21_staff_access.sql` ajoute les identités Staff globales, les memberships tenant et les
scopes magasins explicites. Les FK composites empêchent de rattacher un scope à un membership ou un
magasin d'un autre tenant. PostgreSQL contraint les cinq rôles, les états de révocation et les formes
de scope : Owner est tenant-wide ; Cashier et Analyst exigent des magasins explicites.

WorkOS ne remplace pas ces tables comme source d'autorisation métier. Le rôle runtime peut les lire et
effectuer les mutations métier prévues, mais ne peut supprimer une identité ou un membership. La
migration ne crée ni contexte tenant ni politique RLS, réservés à FID-22. Le rollback reste
forward-only après application.
