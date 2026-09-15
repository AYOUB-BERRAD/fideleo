# Événements versionnés

Chaque événement utilise l’enveloppe stricte et le registre exportés par `@fideleo/contracts`.
`type` identifie sa sémantique et `schemaVersion` la forme exacte de son payload. Le registre initial
déclare `tenant.created` v1, `store.created` v1, `membership.joined` v1 et
`consent.decision-recorded` v1. Le payload de consentement ne porte que Membership, canal, décision
et version de politique; aucun email, téléphone ou identifiant fournisseur.

Une évolution additive ne change pas la signification d’un champ existant et reste dans la version
courante uniquement si les consommateurs déclarés la tolèrent. Toute suppression, réinterprétation ou
contrainte incompatible impose une nouvelle `schemaVersion`. Une ancienne version reste supportée tant
qu’elle figure dans le registre; un événement historique n’est jamais réinterprété silencieusement.

Les entiers pouvant dépasser `Number.MAX_SAFE_INTEGER` traversent JSON comme chaînes décimales sans
notation exponentielle ni conversion intermédiaire en `number`. Cette règle ne leur confère aucune
sémantique monétaire.

Ce registre ne publie ni ne persiste les événements. Outbox, inbox, broker et event sourcing restent
hors périmètre tant qu’une décision dédiée ne les accepte pas.
