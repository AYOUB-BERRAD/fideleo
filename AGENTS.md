# Instructions de contribution Fideleo

## Sources de vérité

Lire `README.md`, `docs/00-governance.md`, `docs/02-scope.md`, `docs/08-adrs.md` et le lot
concerné avant toute modification. Un ADR `Proposé` ne vaut jamais décision acceptée.

## Périmètre et architecture

- Conserver le monolithe modulaire TypeScript et les noms existants.
- Ne pas introduire de paiement, wallet financier, Mission, Collection, Parrainage, Kafka,
  Kubernetes, Temporal, ClickHouse ou microservice.
- `packages/domain` reste pur et ne dépend d’aucun framework ou adaptateur.
- Les apps importent les API publiques des packages, jamais les sources internes d’une autre app ou
  d’un package.
- PostgreSQL fait foi; Redis ne fait jamais foi pour une écriture métier.
- N’ajouter ni endpoint ni table métier sans lot, ticket et ADR acceptés applicables.

## Qualité attendue

Utiliser Node 24.19.0 et pnpm 10.34.5. Avant livraison, exécuter séquentiellement :

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm build
```

Préserver les changements utilisateur et limiter chaque diff à l’exigence traitée. Toute migration
SQL est versionnée, immuable après application et exécutée avec le rôle de migration distinct du
rôle runtime.
