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
