# tenancy

Domaine pur. Implémentation selon backlog et ADR acceptés. Aucun import NestJS, PostgreSQL, Redis ou SDK fournisseur.
Les cas d’usage sont dans application ; les adaptateurs appartiennent à leurs modules côté API/worker.

## FID-19

Le tenant porte un statut `ACTIVE` ou `SUSPENDED`. `assertTenantOperational` est la politique pure à
réutiliser avant toute nouvelle opération exigeant un tenant actif. La marque est volontairement
bornée à `primaryColor`, `secondaryColor` optionnelle et `logoUrl` HTTPS optionnelle ; aucun contenu
libre n'est accepté dans ce JSONB.

FID-21 devra protéger les routes d'onboarding avec l'authentification et les permissions Staff,
remplacer l'acteur technique `system:tenant-onboarding-api` par la référence du Staff authentifié et
brancher `assertTenantOperational` dans les commandes Staff. Aucun faux utilisateur n'est créé par
FID-19. FID-22 ajoutera séparément le contexte transactionnel et les politiques RLS après acceptation
de l'ADR applicable.
