# FID-57 — Mapping POS et rapprochement des retours

## Objectif et périmètre

FID-57 traite les messages authentifiés de `pos_inbox` lorsque leurs références externes sont
explicitement mappées. Il réutilise Activity et ActivityReversal : aucune adhésion automatique,
recherche par email, logique de paiement, fournisseur réel ou nouveau moteur ledger.

## Décisions durables

- Les mappings Store et Membership sont tenant-owned, versionnés et administrés par un Staff
  `tenant.manage`; un remap exige la version courante. Un verrou transactionnel par référence
  sérialise aussi la première création concurrente en `CREATED`/`REPLAY` ou conflit contrôlé.
- Le worker réclame un lot global via une fonction PostgreSQL réservée à `fideleo_worker`, puis
  exécute les effets dans le contexte tenant avec le rôle runtime.
- Les sources métier sont des SHA-256 non ambigus de `connectionId` et de `saleRef`, `visitRef` ou
  `reversalRef`; elles rendent un crash après commit rejouable sans double CREDIT/DEBIT.
- Une vente crée `POS/PURCHASE`; une visite crée `POS/VISIT`. Un retour complet crée un `RETURN`
  FID-32. Un retour partiel, excédentaire, de devise ou de membre incohérent attend une décision
  explicite : aucun prorata n'est inventé.
- Un retour reçu avant sa vente attend durablement puis est remis en file lorsque le lien
  sale→Activity apparaît. Une inbox FID-56 en quarantaine reste définitivement non réclamable.
- Un remap correctif ne réveille que les attentes qu'il peut réparer : Store non opérationnel,
  Membership inéligible ou membre de retour incohérent. Le cas reste ouvert jusqu'au succès du
  retraitement, qui le clôt en `AUTO_REPROCESSED`.

## Surfaces livrées

- Migration `0028_fid_57_pos_mapping_reconciliation.sql` : mappings, lien vente, cas de
  rapprochement, lifecycle/lease inbox et fonctions étroites.
- API Staff `/v1/business/pos/*` et écran B22 `/integrations/pos` sans secret ni payload brut.
- `PosInboxPoller` dans le worker existant, avec pools worker/runtime distincts.

## Validation et limites

Les tests PostgreSQL couvrent le mapping tenant-safe, l'attente/requeue, POS Visit/Purchase, les
références métier, le retour désordonné avec solde net nul, le retour complet, les cas non
automatiques, le crash/replay et 20 claims concurrents. L'upgrade 0027→0028 est également testé
avec des inbox FID-56 `RECEIVED` et `QUARANTINED` réelles : le statut et la preuve de conflit sont
conservés, `available_at` est backfillé, et la quarantaine reste non claimable. Les migrations
fraîche 0001→0028, upgrade 0027→0028 et rerun/status sans pending sont vérifiées.

Les retours partiels restent en rapprochement manuel jusqu'à une règle métier acceptée. B22 accepte
un `membershipId` contrôlé plutôt que d'introduire une recherche Customer/CRM par email. FID-58
reste responsable du premier fournisseur réel.
