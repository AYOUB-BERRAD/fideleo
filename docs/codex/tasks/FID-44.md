# FID-44 — Streaks en calendrier local

## Périmètre

- Base : `1f71b41599558d7f5ea1eb67d7c1aad5cd336f2b` (`main` après merge FID-43).
- Branche : `feature/FID-44-local-calendar-streaks`.
- Jira : FID-44, In Progress, parent FID-7.
- Référence backlog : US-031 — Calculer les streaks en calendrier local.
- ADR-008 acceptée par Mahir le 26 septembre 2026.
- Dépendances préparatoires : US-015, US-018, US-019, US-022 ; FID-43 est livré.
- Hors périmètre : FID-45, FID-76, Missions, Collections, Parrainage, campagnes et automations.

## Sources de vérité

Lire avant implémentation :
- `AGENTS.md`, `CODEX_HANDOFF.md`, `docs/12-handoff.md`.
- `docs/02-scope.md`, en particulier RG-09 et RG-11.
- `docs/04-domain.md`, `docs/data-model.json`, `docs/09-screens.md`.
- `docs/adr-008.md`.
- FID-28 pour ProgramVersion/timezone, FID-31 pour fiabilité, FID-32 pour RETURN/CORRECTION,
  FID-42 pour projection temporelle et FID-43 pour contribution/bonus/idempotence.

Jira fait foi pour le besoin ; ADR-008 pour les choix structurants ; le code, les migrations et les
tests sur `main` font foi pour les invariants déjà livrés.

## Besoin Jira

### Exigences
- Périodes quotidiennes ou hebdomadaires.
- Fuseau IANA de la ProgramVersion.
- Une semaine commence le lundi.
- Un succès maximum par période locale.
- Tolérance de retard : 48 heures.
- Historique et ruptures explicables.
- RETURN/CORRECTION et événements tardifs recalculent sans double bonus.
- Bonus non récursif.

### Critères d'acceptation
- Deux visites dans la même période locale comptent un seul succès.
- Les passages DST sont corrects.
- Les semaines commencent le lundi local.
- Un événement tardif dans la tolérance recalcule correctement.
- Au-delà de 48 h, aucune mutation silencieuse : revue/état explicite.
- RETURN/CORRECTION recalcule sans double contribution, bonus ou événement.
- Replay et concurrence convergent vers une seule projection.
- RLS, tenant scope et ownership Customer sont démontrés.

## Modèle préparatoire à confronter au code réel

Le snapshot `docs/data-model.json` prévoit :
- `streak_rule` : tenant, ProgramVersion, version, period, timezone, target_periods, bonus_units,
  status ;
- `streak_period` : tenant, règle, Membership, period_start, status, unique par période locale ;
- `streak_contribution` : Activity source et éventuel ActivityReversal, avec unicité partielle
  comme les challenge_contribution.

Ce snapshot est un design logique, pas une migration. Adapter uniquement ce qui est nécessaire aux
invariants réels, à l'idempotence, à l'audit, à la concurrence et à l'explicabilité.

## Sémantique temporelle obligatoire

1. Une période DAILY est une date civile dans le fuseau IANA de la ProgramVersion, de minuit local
   inclus à minuit local suivant exclu. Sa durée réelle peut donc être différente de 24 h lors d'un
   changement DST.
2. Une période WEEKLY commence le lundi local à 00:00 et finit le lundi local suivant à 00:00.
   Ne jamais découper les semaines par blocs UTC de 7×24 h.
3. L'Activity est classée dans sa période à partir de `activity.occurred_at` converti dans le fuseau
   de la ProgramVersion qui a effectivement produit l'Activity. `received_at` sert à la politique
   de retard, pas à déterminer la période métier.
4. Le fuseau de règle doit rester cohérent avec celui de sa ProgramVersion. Ne pas autoriser une règle
   à introduire silencieusement un autre fuseau.
5. Une ProgramVersion publiée ou retirée reste immutable ; une Activity historique continue d'être
   interprétée avec la version/timezone qui lui appartient.
6. Tester explicitement heure inexistante, heure répétée, passage été/hiver et offset non entier
   lorsque supporté par IANA. Ne pas coder de décalage UTC fixe.

## Politique de retard 48 h

- Une Activity reçue après la fin de sa période locale mais dans les 48 h suivant cette fin peut
  encore reconstruire automatiquement la projection.
- Au-delà de 48 h, ne pas modifier silencieusement le streak ou un bonus déjà décidé. Conserver un
  signal durable et auditable de revue explicite ; ne pas se contenter d'un log.
- Un RETURN/CORRECTION doit rester applicable selon les invariants FID-32/RG-09. S'il remet en cause
  une période historique, le résultat doit rester explicable et idempotent.
- Ne pas inventer un cron global pour "fermer" les jours. Préférer une projection reconstruisible et,
  si un worker est réellement requis pour matérialiser une échéance, le rendre borné, indexé,
  cursor-based, idempotent et compatible SKIP LOCKED.

## Invariants de streak

1. Une Activity `ACCEPTED` qualifiante peut contribuer au plus une fois à une règle et à une
   période locale.
2. Plusieurs Activities valides dans la même période donnent toujours un seul succès de période.
   Les contributions peuvent être historisées mais la cardinalité du succès reste 0/1.
3. Une période n'est réussie que si au moins une contribution nette qualifiante subsiste après
   RETURN/CORRECTION.
4. Une rupture de streak est dérivée de la séquence de périodes locales. Ne pas effacer l'historique
   d'une période ; matérialiser les changements de projection de manière explicable.
5. La continuité doit être calculée sur les clés de périodes locales successives, pas sur les écarts
   en secondes.
6. Un replay Activity ou reversal ne change pas le résultat.
7. Deux transactions concurrentes sur la même Membership/règle/période doivent être sérialisées ou
   protégées par contraintes afin de produire une seule période et un seul effet secondaire.
8. Le bonus de streak est un CREDIT ledger append-only avec une source durable `STREAK` (ou la
   convention existante équivalente). Il ne crée jamais d'Activity et ne peut donc redéclencher
   challenge/streak.
9. La source métier du bonus doit être suffisamment stable pour qu'un replay ou recalcul ne double
   jamais le crédit. Réutiliser les primitives ledger/idempotence existantes, sans affaiblir FID-31.
10. Membership `SUSPENDED` ou `CLOSED` : préserver la projection historique si nécessaire, mais
    ne pas créer de nouvel effet secondaire de fidélité si les invariants existants l'interdisent.
11. Un bonus déjà écrit au ledger reste append-only. Si un retour historique casse ensuite le streak,
    ne jamais éditer/supprimer ce CREDIT ; appliquer la stratégie de compensation autorisée par
    RG-09/FID-32 si le modèle existant le permet, sinon documenter explicitement la limite plutôt que
    muter l'historique.
12. Aucun bonus de streak ne doit être pris en compte comme visite dans FID-43, FID-44 ou les futurs
    moteurs d'engagement.

## Sémantique du seuil targetPeriods

Le modèle logique contient `target_periods`. La sémantique minimale retenue pour US-031 est :
- la transition qui atteint pour la première fois `targetPeriods` périodes consécutives dans une
  même série peut produire un bonus ;
- les périodes supplémentaires de cette même série ne redonnent pas le même bonus en boucle ;
- après une rupture puis une nouvelle série complète, une nouvelle attribution peut être permise si
  sa source métier identifie la nouvelle série de façon durable.

Ne pas introduire de paliers multiples, multiplicateurs ou récompenses récurrentes à chaque période
sans nouvelle décision produit.

## API et projections

Implémenter le minimum vertical nécessaire à US-031 et préparer C13/B12 sans livrer FID-45 :
- configuration/listing Business des streak rules d'une ProgramVersion DRAFT puis lecture
  historique ;
- lecture Business du streak d'une Membership autorisée ;
- projection Customer-scoped : règle, période courante, succès consécutifs, historique borné,
  prochaine échéance locale, rupture éventuelle et état de retard/revue si applicable ;
- OpenAPI et client généré cohérents.

Suivre les conventions FID-42/FID-43 pour routes, permissions, erreurs, bigint sérialisés et lecture
Customer. Aucun endpoint public ne doit forcer un succès ou un bonus.

## Intégration Activity / RETURN

- Raccorder FID-44 dans les mêmes transactions que les traitements Activity et RETURN/CORRECTION,
  après validation des invariants source.
- Préserver l'ordre de verrouillage déjà stabilisé par FID-42/FID-43 ; analyser le risque de deadlock
  avant d'ajouter un nouveau verrou.
- Une erreur du moteur streak ne doit pas transformer arbitrairement une Activity métier valide en
  erreur si le cas relève uniquement d'une Membership inactive ou d'une revue tardive ; distinguer
  erreur d'intégrité réelle et effet secondaire inéligible.
- Toute écriture métier, audit et outbox associée à une transition doit être atomique.

## Tests de risques minimum

Couvrir au minimum :
- deux Activities dans la même journée locale → un succès ;
- deux Activities dans la même semaine locale → un succès ;
- lundi 00:00 local et dimanche fin de journée ;
- passage DST printemps et automne dans au moins un fuseau IANA réel ;
- heure répétée pendant le retour DST ;
- Activity dont date UTC diffère de la date locale ;
- changement de ProgramVersion/timezone : l'historique reste lié à sa version ;
- arrivée tardive juste avant 48 h, exactement à la borne et juste après ;
- arrivée désordonnée complétant une série passée ;
- RETURN/CORRECTION annulant l'unique contribution d'une période ;
- RETURN partiel lorsque d'autres contributions subsistent dans la période ;
- replay d'Activity et de reversal ;
- deux transactions concurrentes sur la même période ;
- concurrence sur la transition qui atteint `targetPeriods` ;
- rupture puis nouvelle série et unicité du bonus par série ;
- bonus ledger ne déclenchant ni challenge ni streak ;
- Membership SUSPENDED/CLOSED au moment du bonus ;
- isolation tenant A/B et lecture Customer étrangère refusée ;
- publication immuable ;
- bornes numériques `targetPeriods` / `bonusUnits` jusqu'à PostgreSQL ;
- migration depuis 0034 et installation fraîche depuis 0001.

## Validation attendue

- migration complète 0001 → nouvelle migration, rerun et `migrate:status` propres ;
- tests ciblés domaine/application/database/API et worker uniquement s'il est réellement introduit ;
- `pnpm generate:api-client` et `pnpm check:api-client` ;
- compatibilité OpenAPI avec `main` ;
- `pnpm check` ;
- `pnpm build` ;
- CI GitHub verte ;
- review des risques concurrence/DST/late events avant merge.

## Contraintes de livraison

- Zero auto-deploy.
- Ne pas merger automatiquement.
- Ne pas modifier FID-45 ou FID-76.
- Préserver les fichiers locaux non suivis `5432` / `6379` et tout changement préexistant hors
  FID-44.
- PR finale liée à FID-44 et ADR-008.
- Après review/corrections : re-review du SHA final, merge uniquement sur validation, commentaire de
  livraison Jira puis passage FID-44 à Done.
