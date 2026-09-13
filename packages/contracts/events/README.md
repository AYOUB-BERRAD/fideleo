# Événements versionnés

Chaque événement utilise l’enveloppe validée exportée par `@fideleo/contracts`. Un schéma métier
sera ajouté dans un sous-dossier portant sa version (`v1`, `v2`, etc.) uniquement avec le lot qui
introduit l’événement. Une rupture de payload impose une nouvelle version et une période de
coexistence documentée.

L’enveloppe L0 n’énumère aucun événement métier et les quantités entières traversent JSON sous
forme de chaînes décimales.
