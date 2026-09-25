# 09 — Écrans Client et Business

## Navigation et direction visuelle
Client mobile : Accueil, Fidélités, QR central, Avantages, Profil. Challenges/streaks/niveaux sont contextualisés à une enseigne, jamais agrégés entre commerçants. Business web : Dashboard, Opérations, Clients, Programme, Engagement, Marketing, Insights, Paramètres ; magasin courant toujours visible.
Direction premium proposée : fond ivoire, texte graphite, accent émeraude, cartes sobres, typographie lisible, espaces généreux ; accent commerçant contrôlé pour conserver le contraste. Les points n’utilisent pas les signes d’une monnaie. Cibles tactiles confortables, navigation clavier, focus visible, contraste AA et alternatives au scan caméra.
Localisation proposée : FR initial avec architecture i18n, AR/RTL et EN à qualifier avant ouverture de chaque marché ; aucun pays n’est déduit du compte pour modifier les règles. Les textes et dates utilisent la locale utilisateur, les calculs la timezone de programme.
Ce catalogue définit les écrans et leurs comportements ; il ne prétend pas livrer des maquettes Figma ou des interfaces implémentées.

| ID | Surface | Écran | Contenu et actions | États à couvrir | Domaine |
|---|---|---|---|---|---|
| C01 | Client | Bienvenue / connexion | Compte, coordonnées vérifiées, récupération | Code expiré ; coordonnées déjà utilisées ; réseau indisponible | Identity |
| C02 | Client | Accueil | Fidélités, avantages proches, dernières activités ; ouvrir une enseigne | Zéro fidélité ; contenu en retard indiqué | Memberships |
| C03 | Client | Mon QR | QR plein écran, renouvellement, luminosité et alternative accessible | Expiration visible ; hors ligne bloquant pour l’usage | Identity |
| C04 | Client | Découvrir une enseigne | Recherche de commerces publiés et détails magasin ; rejoindre | Pas de résultat ; adhésion suspendue ; consentement refusé | Memberships |
| C05 | Client | Adhésion | Règles du programme, consentements marketing distincts ; accepter | Refus marketing compatible avec adhésion | Memberships |
| C06 | Client | Ma fidélité enseigne | Solde, disponible, dette, réservations d'unités et actions reward | Dette expliquée ; programme retiré ; solde serveur actualisé | Loyalty |
| C07 | Client | Historique | Crédits, consommations, compensations, expiration ; détail provenance | Liste vide ; pagination ; événement corrigé relié à source | Loyalty |
| C08 | Client | Catalogue rewards | Avantages, coût/conditions, magasins éligibles ; filtrer | Stock épuisé ; points insuffisants ; règle historique | Rewards |
| C09 | Client | Reward et réservation | Conditions, délai serveur, confirmer, relire et annuler | Conflit stock/unités ; expiration ; annulation | Rewards |
| C10 | Client | Mes avantages | Droits disponibles, réservés, honorés et expirés | Pas de droit ; statut serveur plus récent | Rewards |
| C11 | Client | Niveaux | Tier courant, avantages et prochain seuil ; période de calcul | Déclassement expliqué ; données insuffisantes | Engagement |
| C12 | Client | Challenges | Objectifs fidélité datés et progression, conditions | Pas de challenge ; terminé ; annulé par retour expliqué | Engagement |
| C13 | Client | Streak | Périodes réussies, prochaine échéance et calendrier | Rupture ; changement heure locale ; retard en évaluation | Engagement |
| C14 | Client | Notifications | Messages et deep links vers contenu autorisé | Permission OS refusée ; contenu expiré | Campaigns |
| C15 | Client | Profil et confidentialité | Préférences, canaux par enseigne, sessions, export et suppression | Réauth requise ; export en cours ; effacement planifié | Identity |
| C16 | Client | Donner un avis | Invitation neutre et ouverture de Google pour magasin concerné | Lien indisponible ; retour app sans prétendre avis publié | Reviews |
| B01 | Business | Connexion / tenant | Connexion staff, MFA selon rôle, choix tenant/store | Aucun accès ; rôle révoqué ; magasin suspendu | Tenancy |
| B02 | Business | Dashboard | KPI fidélité, alertes, tâches de validation et filtres magasin/date | Données absentes ; données retardées ; périmètre restreint | Insights |
| B03 | Business | Scanner un client | Caméra, saisie de code sécurisé, profil minimum, action visite/reward | Permission caméra refusée ; QR expiré ; client non adhérent | Loyalty |
| B04 | Business | Enregistrer une activité | Visite/points calculés, preview règle, confirmer | Doublon ; plafond ; dette ; permission absente | Loyalty |
| B05 | Business | Remettre une reward | Scanner le code réservé, vérifier magasin et confirmer remise | Expirée ; déjà utilisée ; confirmation concurrente | Rewards |

FID-40 relie B01, B03, B04 et B05 dans `/operations`. Le tenant et le magasin sélectionnés sont
affichés en permanence, persistés comme préférence puis revalidés côté serveur. B03/B05 proposent
une caméra déclenchée explicitement et une saisie de code toujours disponible ; B04 n'expose que la
visite Staff et affiche le gain/solde retourné par le serveur. Une révocation retire les actions à la
prochaine revalidation sans rechargement manuel.
| B06 | Business | Clients | Liste paginée, recherche bornée, segments et filtres | Aucun résultat ; recherche hors scope impossible | Memberships |
| B07 | Business | Customer 360 | Historique tenant, niveaux, consentements, risque, interactions et notes | Churn UNKNOWN ; champs masqués selon rôle | Insights |
| B08 | Business | Ajustement fidélité | Sélection écriture, motif, quantité compensatoire et preview | Montant supérieur source ; besoin rôle manager | Loyalty |
| B09 | Business | Programme | Points/visites, règles, expiration, preview et publication de version | Impact sur droits existants ; conflit If-Match | Loyalty |
| B10 | Business | Rewards et stocks | Catalogue, versions, conditions, stock par magasin et historique | Stock réservé non retirable ; reward utilisée non supprimable | Rewards |
| B11 | Business | Tiers | Seuils, période, avantages, simulation et publication | Seuils non croissants ; droits passés conservés | Engagement |
| B12 | Business | Challenges et streaks | Règles datées, objectif, fuseau, bonus, preview et pause | Boucle de bonus interdite ; période invalide | Engagement |
| B13 | Business | Segments | Filtres typés, taille estimée, preview et sauvegarde | Aucun membre ; attribut interdit ; scope magasin | Campaigns |
| B14 | Business | Campagnes | Liste, composer, audience, canaux, preview, approbation et planifier | Consentement manquant ; quota ; campagne en pause | Campaigns |
| B15 | Business | Résultats campagne | Demandé/envoyé/délivré/cliqué si mesuré ; attribution limitée | Fournisseur sans callback ; pas de ROI causal affiché | Insights |
| B16 | Business | Automations | Déclencheur, filtres, délais, actions, simulation, runs et pause | Cycle interdit ; nombre actions dépassé ; run échoué | Campaigns |
| B17 | Business | Avis Google | Lien par magasin, message neutre, invitations et clics | Configuration invalide ; pas de note client inventée | Reviews |
| B18 | Business | Analytics | Cohortes, retour 30j, récompenses, magasins, export agrégé | Fenêtre immature exclue ; watermark affiché | Insights |
| B19 | Business | AI Copilot | Question, sources KPI, réponse datée, brouillon et validation | Données insuffisantes ; quota ; provider indisponible | Copilot |
| B20 | Business | Magasins et marque | Profil tenant/store, horaires, fuseau et identité visuelle | Accès magasin restreint ; asset invalide | Tenancy |
| B21 | Business | Équipe et rôles | Staff, droits, scope et suspension ; invitation à activer explicitement | Dernier Owner protégé ; permission insuffisante | Tenancy |
| B22 | Business | Intégrations POS | Connexion, mapping, secrets masqués, diagnostics et rapprochement | Signature invalide ; retour orphelin ; duplicate | Integrations |
| B23 | Business | Audit et exports | Actions filtrées, états export et téléchargement limité | Export expiré ; rôle sans accès nominatif | Audit |
| B24 | Business | Paramètres et confidentialité | Canaux, caps, règles de données et informations du tenant | Modification sensible requiert rôle et audit | Tenancy |
| B25 | Business | Onboarding commerçant | Enseigne, magasin, programme, avantage, équipe différée, checklist et publication explicite | Reprise multi-appareil ; conflit de version ; publication partielle | Tenancy / Loyalty / Rewards |

## Parcours de recette
P1 : C01 → C04 → C05 → C06 → C03 ; B03 → B04 ; retour C07 montre le gain exact.
P2 : C08 → C09 ; B05 confirme ; C10 reflète la remise une seule fois. Une seconde tentative affiche déjà utilisé.
P3 : B13 → B14 → preview → approbation → planification ; C15 retire son consentement avant l’échéance ; aucun message marketing n’est envoyé à ce membre.
P4 : B19 prépare un brouillon ; l’action explicite de l’utilisateur ouvre B14 pour validation. Fermer Copilot ne publie rien.
P5 : le même Customer adhère à A puis B ; la fidélité de A reste totalement absente des écrans Business de B.
Tous les écrans de données ont chargement, vide, erreur, permissions et reprise réseau. Les erreurs conservent la saisie, les actions sensibles désactivent le double clic sans remplacer l’idempotence serveur.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407909

FID-34 branche B10 sur les endpoints réels : liste, historique, création/édition DRAFT et stock par
magasin, avec erreurs explicites et conservation des saisies. C08 devient une lecture réelle par
Membership avec chargement, vide, erreur/retry, coût, unité, conditions, disponibilité magasin et
insuffisance d'unités. FID-36 raccorde les cartes au choix magasin puis à C09; la référence affichée
devient avec FID-37 un nonce de remise opaque, visible seulement pendant `RESERVED`. C09 relit ensuite
PostgreSQL pour afficher `FULFILLED`. Le parcours Staff minimal accepte la saisie/copie du code; il
n'existe ni scanner caméra obligatoire ni validation offline.

FID-35 branche C10 sur `GET /me/memberships/{membershipId}/reward-grants`. Pour le commerçant
sélectionné, l'écran affiche le contenu historique, coût/unité, conditions, attribution, échéance et
validité serveur, avec états chargement, vide, erreur/retry et page suivante. Il précise qu'un droit
valide ne garantit ni le stock ni une réservation future et n'affiche aucun bouton de réservation.

FID-38 branche C01–C05 sur la session Customer existante, `GET /me/memberships`, le QR serveur,
la projection minimale `GET /me/merchants` et l'adhésion existante. L'accueil charge les fidélités,
gère l'état vide, la pagination et le changement d'enseigne sans réutiliser les réponses tardives.
C04 reste une recherche nominale bornée, sans carte, géolocalisation, ranking ni anticipation de
FID-73. C05 sépare explicitement l'adhésion de tout consentement marketing.

FID-39 branche C06/C07 sur la position et le ledger PostgreSQL autoritatifs. C06 ne calcule aucun
solde local après une remise. C07 pagine sans doublon et explique les crédits Activity, les
compensations reliées à leur Activity source, les expirations et les fulfillments. Les mentions
historiques de tier/progression restent hors périmètre tant qu'ADR-008 est proposé.

FID-41 branche C14 sur la permission notification locale uniquement, sans Campaign ni push token.
C15 lit la session existante, les consentements tenant-scoped à la demande et les droits de données
FID-27. Les deep links acceptés sont une liste fermée et toute ressource Loyalty est revalidée par
l'API Customer-scoped. B24 relit le contexte Business FID-40 et retire les données dès que l'accès
n'est plus autorisé.

B22 (`/integrations/pos`) liste les connexions, mappings explicites et diagnostics bornés accessibles
à un Owner. Elle permet de lier les références opaques Store/Membership et rend visibles les inbox
en attente sans afficher secret, HMAC, payload brut, email Customer ou fournisseur réel.

FID-74 livre B25 dans `/onboarding`. Le wizard responsive en six étapes sauvegarde son draft côté
serveur et utilise les vrais Store, Program, preview et Reward. L'étape Équipe est honnêtement
différée tant qu'aucune invitation Staff réelle n'existe. La checklist vient du serveur et le seul
CTA terminal est « Publier mon programme » après confirmation explicite.
