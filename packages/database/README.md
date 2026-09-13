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
