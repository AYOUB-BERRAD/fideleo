# Instructions de contribution Fideleo

## Sources de vérité

Lire `README.md`, `docs/00-governance.md`, `docs/02-scope.md`, `docs/08-adrs.md` et le lot
concerné avant toute modification. Un ADR `Proposé` ne vaut jamais décision acceptée.

Pour une branche liée à un ticket Jira `FID-XX`, lire `docs/codex/tasks/FID-XX.md` s'il existe.
Jira fait foi pour le besoin fonctionnel, les ADR acceptés pour les décisions structurantes, et Git,
le code, les migrations et les tests pour l'état réellement implémenté. Ne pas charger
`backlog.json`, toute la documentation ou tout l'historique par défaut : ouvrir seulement les sources
nécessaires au ticket courant.

## Reprise après interruption ou compactage

Si le contexte conversationnel est incomplet, compacté ou repris dans une nouvelle session :

1. exécuter `git status`, `git branch --show-current`, `git log --oneline -10` et `git diff` ;
2. relire le fichier `docs/codex/tasks/FID-XX.md` du ticket courant et le ticket Jira ;
3. inspecter uniquement les ADR, modules et tests directement concernés ;
4. déterminer ce qui est déjà fait, ce qui reste à faire et les contraintes actives avant d'écrire ;
5. ne jamais refaire un travail validé ni deviner une décision absente des sources de vérité.

Maintenir le fichier de tâche avec seulement les faits durables : périmètre, décisions, état,
validation, risques et handoff. Éviter les journaux détaillés de conversation ou de commandes.

## Périmètre et architecture

- Conserver le monolithe modulaire TypeScript et les noms existants.
- Ne pas introduire de paiement, wallet financier, Mission, Collection, Parrainage, Kafka,
  Kubernetes, Temporal, ClickHouse ou microservice.
- `packages/domain` reste pur et ne dépend d'aucun framework ou adaptateur.
- Les apps importent les API publiques des packages, jamais les sources internes d'une autre app ou
  d'un package.
- PostgreSQL fait foi; Redis ne fait jamais foi pour une écriture métier.
- N'ajouter ni endpoint ni table métier sans lot, ticket et ADR acceptés applicables.

## Qualité attendue

Utiliser Node 24.19.0 et pnpm 10.34.5. Avant livraison, exécuter séquentiellement :

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm build
```

Préserver les changements utilisateur et limiter chaque diff à l'exigence traitée. Toute migration
SQL est versionnée, immuable après application et exécutée avec le rôle de migration distinct du
rôle runtime.
