# Qualification locale d'une sauvegarde/restauration PostgreSQL

## Portée

Cette procédure FID-68 exerce uniquement le PostgreSQL local Docker Compose avec des données
synthétiques. Elle ne lit, ne sauvegarde et ne restaure aucune base existante. Le script crée deux
bases portant un nom aléatoire `fid68_local_restore_*`, refuse toute collision et ne supprime que
les bases qu'il a créées pendant son exécution.

Elle démontre localement qu'un dump logique restaure les migrations, deux écritures de ledger et la
projection de solde, puis que le journal externe d'effacement peut supprimer de nouveau la PII que
la sauvegarde antérieure avait réintroduite. Elle ne mesure ni RPO, ni RTO, ni p95 de production.

## Prérequis

- Node 24.19.0 et pnpm 10.34.5 ;
- Docker Compose local du dépôt démarré avec PostgreSQL 18 ;
- `DATABASE_MIGRATION_URL` pointant strictement vers `localhost`, `127.0.0.1` ou `::1` ;
- aucune donnée réelle dans les entrées : le script génère lui-même tous ses identifiants et valeurs.

## Exécution

```bash
docker compose -f infra/compose.yaml up -d postgres
pnpm --filter @fideleo/database qualify:local-restore
```

Si le conteneur ne provient pas de ce fichier Compose, fournir explicitement son nom :

```bash
FID_LOCAL_POSTGRES_CONTAINER=nom-local pnpm --filter @fideleo/database qualify:local-restore
```

Le succès produit une seule ligne JSON sans identifiant ni PII. Les durées sont un échantillon
local du dump, du restore et du replay. Elles servent à détecter une régression grossière de cette
procédure et ne prouvent aucun SLA.

## Échec et nettoyage

Le script ferme ses pools puis supprime ses deux bases éphémères, succès ou échec. En cas
d'interruption brutale, rechercher uniquement les bases préfixées `fid68_local_restore_` et vérifier
leur absence de connexions avant toute intervention manuelle. Ne jamais substituer un autre nom de
base dans une commande de suppression.

Une qualification de production reste bloquée par ADR-012 : fournisseur, sauvegarde managée,
rétention, chiffrement, stockage externe du journal d'effacement, PITR, région et procédure
d'exploitation ne sont pas décidés.
