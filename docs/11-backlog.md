# 11 — Backlog V1 prêt pour Jira

## État de publication
Backlog complet préparé : 13 Epics et 56 Stories/Tasks, avec dépendances sans cycle et critères d’acceptation spécifiques. Aucun de ces IDs n’est une clé Jira. Le seul projet Jira visible est QLIK ; le projet Fideleo dédié n’existe pas encore et sa création n’est pas exposée par l’intégration. Aucun ticket QLIK n’a été créé/modifié pour contourner ce point.

## Epics
| ID | Epic | Lot | Résultat |
|---|---|---|---|
| EP-01 | Fondations, monorepo et delivery | L0 | Un socle reproductible et gouverné permet les lots sans divergence technique. |
| EP-02 | Tenants, magasins et accès Business | L1 | L’enseigne et ses magasins sont administrables avec une isolation démontrée. |
| EP-03 | Customer global, memberships et QR | L1 | Un client utilise un compte global et consent séparément à chaque fidélité. |
| EP-04 | Moteur de fidélité et ledger | L2 | Les points/visites sont exacts, auditables et robustes aux retries. |
| EP-05 | Rewards, stocks et remises | L2 | Les récompenses sont compréhensibles et utilisables une seule fois. |
| EP-06 | Parcours premium Client et Business | L3 | Les parcours de fidélité complets sont utilisables et accessibles. |
| EP-07 | Tiers, challenges et streaks | L4 | Les mécanismes d’engagement récompensent des activités validées sans Missions. |
| EP-08 | Customer 360 et segmentation | L5 | Le commerçant comprend ses clients dans son périmètre autorisé. |
| EP-09 | Campagnes, automations et avis Google | L5 | Les communications sont utiles, consenties, contrôlées et mesurables. |
| EP-10 | Intégrations POS et rapprochement | L6 | Les événements d’un premier POS réel alimentent la fidélité sans paiement Fideleo. |
| EP-11 | Analytics et churn explicable | L6 | Les indicateurs sont définis, datés et reproductibles à partir des données du tenant. |
| EP-12 | AI Copilot et actions validées | L6 | Le Copilot aide le commerçant à analyser et rédiger, avec accès borné et validation. |
| EP-13 | Qualification, exploitation et release V1 | L7 | La V1 complète peut être exploitée avec preuves de qualité et procédure de reprise. |

## Index des items
| ID | Type | Titre | Epic | Dépendances |
|---|---|---|---|---|
| US-001 | Task | Initialiser le workspace TypeScript et verrouiller les versions | EP-01 | — |
| US-002 | Task | Installer PostgreSQL et Redis locaux avec rôles séparés | EP-01 | US-001 |
| US-003 | Task | Configurer les gates GitHub et la qualité des PR | EP-01 | US-001 |
| US-004 | Task | Formaliser OpenAPI et les enveloppes d’événements | EP-01 | US-001 |
| US-005 | Task | Construire le design system web et mobile | EP-01 | US-001 |
| US-006 | Story | Créer les tenants et leur onboarding | EP-02 | US-002, US-004 |
| US-007 | Story | Gérer les magasins et leur configuration | EP-02 | US-006 |
| US-008 | Story | Authentifier le staff et appliquer rôles et scopes | EP-02 | US-006, US-007 |
| US-009 | Task | Appliquer RLS et tester les accès croisés | EP-02 | US-002, US-006, US-008 |
| US-010 | Story | Créer l’identité Customer et ses sessions | EP-03 | US-004, US-006 |
| US-011 | Story | Créer et administrer les memberships consenties | EP-03 | US-009, US-010 |
| US-012 | Story | Gérer les consentements et préférences par canal | EP-03 | US-011 |
| US-013 | Story | Émettre et résoudre le QR sécurisé | EP-03 | US-008, US-011 |
| US-014 | Story | Gérer export, fermeture et effacement client | EP-03 | US-010, US-011, US-012 |
| US-015 | Story | Versionner et publier les programmes | EP-04 | US-009, US-011 |
| US-016 | Story | Enregistrer une activité et calculer les gains | EP-04 | US-013, US-015, US-017, US-018 |
| US-017 | Task | Implémenter le ledger append-only et les soldes | EP-04 | US-002, US-009, US-015 |
| US-018 | Task | Garantir idempotence, outbox et reprise des jobs | EP-04 | US-004, US-017 |
| US-019 | Story | Traiter retours, corrections et dettes de points | EP-04 | US-016, US-017, US-018 |
| US-020 | Task | Appliquer expiration FIFO et reconstruire les comptes | EP-04 | US-017, US-018, US-019 |
| US-021 | Story | Gérer catalogue, versions et stocks par magasin | EP-05 | US-007, US-015 |
| US-022 | Story | Attribuer des droits à récompense idempotents | EP-05 | US-018, US-021 |
| US-023 | Story | Réserver et libérer unités et stock atomiquement | EP-05 | US-017, US-020, US-021, US-022 |
| US-024 | Story | Confirmer la remise en magasin | EP-05 | US-008, US-013, US-023 |
| US-025 | Story | Intégrer l’accueil client et les fidélités | EP-06 | US-005, US-010, US-011, US-013 |
| US-026 | Story | Intégrer progression, historique et rewards client | EP-06 | US-005, US-017, US-021, US-023, US-024 |
| US-027 | Story | Intégrer le poste d’opérations Business | EP-06 | US-005, US-008, US-013, US-016, US-024 |
| US-028 | Story | Intégrer profil, consentements et états transverses | EP-06 | US-005, US-012, US-014, US-025 |
| US-029 | Story | Calculer et afficher les tiers historisés | EP-07 | US-015, US-018, US-019, US-022 |
| US-030 | Story | Configurer et calculer les challenges datés | EP-07 | US-015, US-018, US-019, US-022 |
| US-031 | Story | Calculer les streaks en calendrier local | EP-07 | US-015, US-018, US-019, US-022 |
| US-032 | Story | Intégrer les vues d’engagement et simulations | EP-07 | US-005, US-029, US-030, US-031 |
| US-033 | Story | Construire Customer 360 avec projection tenant | EP-08 | US-009, US-012, US-018, US-026 |
| US-034 | Story | Créer les segments et leurs prévisualisations | EP-08 | US-033 |
| US-035 | Story | Sécuriser notes, exports et historique CRM | EP-08 | US-014, US-033, US-034 |
| US-036 | Story | Composer, approuver et planifier les campagnes | EP-09 | US-005, US-012, US-034 |
| US-037 | Story | Livrer les communications avec quotas et consentements | EP-09 | US-018, US-028, US-036 |
| US-038 | Story | Configurer des automations bornées et simulables | EP-09 | US-018, US-030, US-031, US-034, US-037 |
| US-039 | Story | Exécuter et superviser les runs d’automation | EP-09 | US-038 |
| US-040 | Story | Configurer les demandes neutres d’avis Google | EP-09 | US-007, US-012, US-016, US-037 |
| US-041 | Story | Mesurer et afficher les résultats de campagne | EP-09 | US-018, US-036, US-037, US-040 |
| US-042 | Task | Définir le port POS et le simulateur contractuel | EP-10 | US-004, US-015 |
| US-043 | Task | Recevoir les webhooks POS signés et dédupliqués | EP-10 | US-009, US-018, US-042 |
| US-044 | Story | Mapper magasins et membres puis traiter les retours | EP-10 | US-007, US-011, US-019, US-043 |
| US-045 | Story | Qualifier le premier adaptateur POS réel | EP-10 | US-042, US-043, US-044 |
| US-046 | Task | Construire les agrégats et définitions KPI | EP-11 | US-018, US-019, US-033, US-041 |
| US-047 | Story | Calculer le score churn et expliquer ses facteurs | EP-11 | US-046 |
| US-048 | Story | Livrer dashboards Business et analytics multi-store | EP-11 | US-005, US-046, US-047 |
| US-049 | Task | Installer les outils IA autorisés et la minimisation | EP-12 | US-009, US-034, US-046, US-047 |
| US-050 | Story | Fournir des réponses Copilot sourcées et datées | EP-12 | US-049 |
| US-051 | Story | Transformer un brouillon IA en action approuvée | EP-12 | US-036, US-050 |
| US-052 | Task | Instrumenter logs, métriques et alertes utiles | EP-13 | US-018, US-024, US-039, US-043 |
| US-053 | Task | Qualifier sécurité, isolation et concurrence | EP-13 | US-009, US-014, US-020, US-024, US-037, US-049 |
| US-054 | Task | Qualifier les parcours complets Client et Business | EP-13 | US-026, US-027, US-028, US-032, US-035, US-040, US-045, US-048, US-051 |
| US-055 | Task | Tester sauvegarde, restore, performance et rollback | EP-13 | US-020, US-045, US-052, US-053 |
| US-056 | Task | Préparer le dossier de release et handoff exploitation | EP-13 | US-003, US-054, US-055 |

## Procédure d’import idempotent
Résoudre projet dédié et types Epic/Story/Task ; chercher label fideleo et IDs préparatoires ; réutiliser les correspondances existantes. Créer EP d’abord, puis enfants avec le parent retourné. Ajouter labels fideleo, v1, lot-lN et l’ID stable. Chaque succès est persisté avant le suivant. Remplacer les références US/EP par les clés Jira réelles dans les descriptions puis créer les liens Blocks avec leur direction vérifiée. Après résultat ambigu, rechercher avant retry. Ne jamais recréer un lot entier sans comparaison.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3506177
