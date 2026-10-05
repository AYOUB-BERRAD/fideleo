# FID-68 — Qualification locale sauvegarde/restauration

## Périmètre de cette branche

FID-68 correspond à US-055. Le ticket complet dépend notamment de FID-65/US-052 et
FID-66/US-053 ; ADR-012 reste proposé. Cette branche fournit donc une preuve locale partielle,
sans revendiquer la qualification d'une exploitation réelle :

- création de deux bases PostgreSQL 18 éphémères et exclusivement synthétiques ;
- migration fraîche de la source, dump logique en mémoire et restauration isolée ;
- vérification du ledger et de sa projection de solde après restauration ;
- effacement postérieur au dump, puis replay du journal externe sur l'état restauré ;
- rapport JSON borné aux mesures réellement exécutées.

## Garde-fous

- URL PostgreSQL strictement locale ; aucune adresse distante acceptée ;
- noms de bases aléatoires avec préfixe fixe et refus de toute collision ;
- suppression limitée aux bases créées et suivies par l'exécution courante ;
- aucune lecture ou sauvegarde de la base `fideleo` existante ;
- dump conservé en mémoire, données et PII toutes synthétiques ;
- aucun fournisseur, stockage objet, PITR, déploiement ou coût externe.

## Limites ouvertes

- aucun RPO, RTO, SLA ou p95 de production n'est mesuré ;
- la charge multi-tenant, la contention complète et le rollback applicatif restent hors de cette
  preuve locale ;
- la rétention, le chiffrement, la région, le fournisseur managé et la conservation séparée du
  journal exigent une décision ADR-012 et un environnement de recette réel ;
- FID-68 ne peut pas être déclaré terminé sur ce seul résultat.

## Validation attendue

- test des garde-fous de nommage et d'URL ;
- exécution réelle du script contre PostgreSQL 18 local ;
- `pnpm check` et `pnpm build` ;
- revue indépendante avant commit et push.

## Validation obtenue

- PostgreSQL 18 local, migrations 0001→0046 : dump logique de 1 054 998 octets en 535 ms,
  restauration en 1 827 ms et replay d'effacement en 23 ms ;
- ledger restauré : deux écritures, somme et projection de solde égales à 35 ; ACL représentatives
  app/worker/PUBLIC et FORCE RLS membership/ledger vérifiées après restauration ;
- aucune base `fid68_local_restore_*` restante après l'exécution ;
- checkout sans `packages/database/dist` : 3 tests de garde-fous passés ;
- suite finale sur une base fraîche `template0` : 163 fichiers et 1 121 tests passés ;
- `pnpm check` et `pnpm build` passés avec Node 24.19.0 et pnpm 10.34.5 ;
- revue indépendante `gpt-5.6-sol` (effort élevé) : approuvée sans constat bloquant.

Les durées ci-dessus décrivent un seul échantillon local exécuté. Elles ne constituent pas un p95,
un RPO, un RTO ou un engagement d'exploitation.
