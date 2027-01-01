# 12 — Handoff Codex et monorepo

> **Document d'origine (septembre 2026).** Il décrit le point de départ du projet. L'état réel est dans
> [README.md](../README.md), les décisions dans [08-adrs.md](08-adrs.md) et la livraison par ticket dans
> `docs/codex/tasks`. Les contrôles obligatoires ci-dessous restent valables.

## Mission d’implémentation
Construire Fideleo en lots à partir de cette baseline. Lire d’abord Vision, Scope, Architecture, Domain/Data Model, Security, API, Écrans et ADR. Confluence FID est la gouvernance ; Jira dédié porte les tickets ; GitHub porte le code. Les fichiers docs sont un snapshot de démarrage, pas un wiki concurrent.

## État livré
Structure du monorepo, frontières, configuration de workspace, exemples d’entrée API/worker, emplacements web/mobile, contrats de base, modèle logique, catalogue d’écrans et backlog préparés. Ce n’est pas l’application V1 implémentée. Aucun tenant réel, fournisseur d’authentification, POS ou canal de messages n’est connecté.
Les versions directes ont été vérifiées dans le registre npm. Le couple React 19.2.3 / React Native 0.86.3 provient de bundledNativeModules.json de Expo 57.0.22. Node 24.19.0, pnpm 10.34.5, NestJS 11.2.3, Next.js 16.3.5, TypeScript 5.9.3 et BullMQ 5.81.5 constituent la baseline technique proposée. L’installation et les vérifications sont consignées dans VERIFICATION.md ; ne pas attribuer au squelette les tests métier du futur produit.

## Ordre d’exécution Codex
1. Obtenir le dépôt GitHub dédié accessible ; lire AGENTS.md éventuel, vérifier git status et les branches. Ne jamais utiliser TableFlow pour ce produit sans décision explicite.
2. Relire les ADR proposés. Faire trancher les choix bloquants avant leur implémentation, en présentant les options concrètes ; maintenir la distinction décision utilisateur / proposition.
3. Réaliser US-001 à US-005 : manifests compatibles, lockfile pnpm, scripts réels, CI, frontière packages, environnement local. Vérifier les docs officielles Next/Expo/Nest/pnpm/Turbo. Ne pas utiliser latest en CI ni dans la livraison.
4. Sélectionner le prochain item Ready dont les dépendances sont Done. Créer une branche feature/<jira-key>-<slug>, implémenter contrat puis tests de risques, code et doc.
5. Pour le socle données, transformer le modèle logique en migrations exécutables. Ajouter contraintes, politiques RLS, rôles séparés et tests sur un PostgreSQL réel. Ne pas traiter le JSON du modèle comme une migration.
6. Réaliser la tranche verticale L1/L2 puis les lots restants ; garder l’IA derrière des ports, les données de démonstration synthétiques et les effets externes désactivés en test.
7. Produire PR avec problème, comportement, références Jira/Confluence/ADR, vérifications et limites. Ne pas merger ou déployer sans l’autorisation applicable au moment de l’action.

## Contrôles obligatoires
Une identité dans deux tenants ; accès inter-tenant refusé sur API, worker, export et Copilot ; deux redemptions concurrentes avec stock 1 ; réémission POS identique ; retour partiel après consommation ; crash entre commit et enqueue ; expiration concurrente avec remise ; QR expiré/rejoué ; retrait consentement entre scheduling et envoi ; fuseaux/DST ; replay ne doublant pas les rewards.
Les tests ne doivent pas simplement reproduire l’implémentation : vérifier les invariants avec transactions concurrentes et redémarrages ciblés. Pour les écrans, tester le parcours utilisateur et l’accessibilité utile.

## Questions de déploiement encore ouvertes
Compte et dépôt GitHub ; projet Jira Software Fideleo ; fournisseur OIDC ; premier POS et environnement sandbox ; fournisseur email/push ; fournisseur LLM et politique de conservation ; hébergeur/région ; rétention validée selon les marchés. Ces points ont des ADR proposés et ne justifient pas d’introduire les technologies exclues.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407968


## Vérification du squelette terminée
Installation et réinstallation frozen-lockfile réussies ; 12/12 typechecks et 11/11 builds réussis ; liveness Nest/Fastify 200 ; worker initialisé puis fermé. Pas de build natif mobile ni de tests métier/DB. Détails dans VERIFICATION.md.
