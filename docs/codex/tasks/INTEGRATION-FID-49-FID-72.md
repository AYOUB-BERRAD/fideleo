# Intégration FID-49 / FID-72

## Mandat et sources

- Intégrer les livrables locaux sans déploiement ni nouvel engagement fournisseur.
- Demande ultérieure explicite : commit et push GitHub de la branche qualifiée. Ne pas pousser
  main ni forcer une référence ; ne pas retenter la création de PR précédemment refusée.
- Branche `feature/FID-72-integrated-platform`, worktree `/workspace/fideleo-integrated`.
- Base `ae2119aab3ebca999b80af4c6eff08cb775ff25a` : FID-49 sur FID-73/48/47 et correctifs
  FID-42/FID-46. Reprise du seul commit FID-72 `e55f991641fc28c9ea363b9f4b38c959c7672a4a`,
  initialement basé sur `957ae66`. Aucun remplacement d'arbre par cette ancienne branche.
- Jira FID-72 et FID-73 relus le 5 octobre 2026, toujours To Do. Les autres preuves locales
  restent conservées. Aucun statut Jira ni ADR changé.
- Distant au départ : main `527f5af446e0a0cab6fe8b4f1f7380f2461ab364`, aucun doublon des lots
  locaux. Relire les références distantes avant tout import ou livraison : une autre session
  peut livrer ces mêmes lots.

## Résolution

- Un seul AuthKitProvider, dans BusinessAppShell. Suppression du wrapper global AuthBoundary.
- Proxy unifié : documents FID-72 GET/HEAD exacts, mutations 405 ; exceptions FID-73 exactes
  conservées et aucun Next-Action exempté. CRM, audit, campagnes et configuration restent protégés.
- Navigation réciproque site/annuaire, sans compte ni adhésion automatique.
- `noindex, nofollow` par défaut ; `/fideleo` seul peut activer l'indexation avec une origine
  explicite au build. Pas de fiche annuaire au sitemap. Cache Turbo sensible à l'origine et `.env*`.
- Contrats OpenAPI/client et 45 migrations identiques à FID-49. Aucun SQL réécrit ni ajouté.
- Badges marketing conservateurs : une implémentation Git ne vaut pas disponibilité publique.

## Validation

- Node 24.19.0, pnpm 10.34.5, PostgreSQL 18.6, Chromium système.
- Frozen install offline puis `pnpm check` : **1 111 tests / 158 fichiers** ; secrets,
  architecture, contrats/client reproductibles, lint, types et format verts. Build complet :
  **12 tâches réussies**, 11 en cache, sans origine puis avec origine loopback explicite.
- Navigateur Business complet : **89 tests réussis**, dont 8 site public ; aucun ancien compteur
  ajouté au total. 64 tests ciblés proxy/métadonnées réussis avant le check complet.
- Migrations : fresh45 ; upgrade exact FID-72 35→45 et main38→45 ; FID-49 45→45.
  Données de contrôle et checksums antérieurs conservés ; rerun/statut sans pending à chaque fois.
  Les 45 fichiers SQL sont byte-for-byte identiques à la base FID-49.
- Recette Next production + API/PostgreSQL réels avec enseigne/magasin fictifs : site → annuaire →
  fiche → enseigne → site, démo sans mutation, absence de cookie/appel externe, CTA et absence
  de débordement à 1440/390/320 px. Annuaire toujours noindex ; page sans origine noindex,
  page avec origine indexable et canonique correcte ; sitemap sans identifiants de commerces.
- 12 chemins privés vérifiés en 307 vers WorkOS sans suivre la redirection ; Server Action POST
  sur search protégée en 303. Mutations des documents publics rejetées en 405.
- Retrait d'opt-in sur fixture : lecture fiche 404, recherche vide, ancienne carte retirée après
  actualisation. Aucune adhésion automatique ni session WorkOS réelle utilisée.
- Lighthouse local : mobile 97/100/100/100, desktop 100/100/100/100
  (performance/accessibilité/bonnes pratiques/SEO). La catégorie supplémentaire expérimentale
  « agentic-browsing » est à 67 sur les deux profils ; les rapports complets sont conservés.
  Ces mesures ne sont ni un benchmark backend ni une validation d'hébergement réel.
- Captures mobile site et annuaire inspectées. Revue indépendante du SHA exact consignée dans
  le handoff transférable ; ne pas remplacer une revue finale par les revues historiques.
- Journaux et scripts de recette : `/workspace/fideleo-integration-evidence-2026-10-05`.
  Deux erreurs de fixture (code magasin et requestId) et une assertion de redirection 307→303
  ont été corrigées dans les scripts de recette, sans modification produit supplémentaire.

## Reprise et limites

- Ne pas cherry-pick une deuxième fois FID-47/48/49/73 ou les correctifs déjà présents dans
  cette branche. Comparer les ancestry ET les patch-ids en cas de squash distant.
- Si la pile n'est pas encore distante, importer cette branche complète depuis le bundle.
  Si une autre session l'a déjà livrée, partir de son nouveau main et porter uniquement le delta
  d'intégration `ae2119a..HEAD`, avec revue des conflits. Ne pas réécrire son historique.
- WorkOS réel, fournisseur POS/canal/IA, hébergement, charge et restore PostgreSQL ne sont pas
  validés par ces checks locaux. Push uniquement après contrôles et vérification du distant ; aucun déploiement ni activation
  payante. La création de PR refusée n’est pas retentée ; aucun merge distant dans ce travail.
