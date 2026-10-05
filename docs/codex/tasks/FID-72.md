# FID-72 — Site public et identité de marque

> L’état de la branche source ci-dessous est historique. Pour la pile locale réunie, voir
> [l’intégration FID-49/FID-72](INTEGRATION-FID-49-FID-72.md).

## Sources et périmètre

- [FID-72](https://qliktable.atlassian.net/browse/FID-72), relu le 5 octobre 2026 : site public premium
  pour les commerçants pilotes et futurs utilisateurs, adapté au marché marocain.
- Epic FID-71, vision `docs/01-vision.md`, périmètre `docs/02-scope.md`, ADR acceptés
  `docs/08-adrs.md`, socle visuel FID-18 et FID-77.
- Branche `feature/FID-72-public-website`, basée sur `main` à
  `957ae6654ec9295147a2f259436d33e29c47121a`. FID-46 et le correctif de deadlock FID-42
  restent dans leurs branches respectives.

## Décisions et livraison locale

- Page `/fideleo` dans l'application Next Business existante : aucune nouvelle application,
  topologie d'hébergement, API métier, migration, dépendance ou collecte de contacts.
- Identité dérivée des tokens existants : vert, fond crème, mot-symbole Fideleo, illustrations SVG
  locales et typographie système. Aucun chiffre commercial, témoignage ou logo partenaire inventé.
- Expériences Client et Business, QR, points/visites, récompenses, démonstration guidée, FAQ et limites
  métier. Les points n'ont aucune valeur monétaire ; aucune mutualisation des soldes ou historiques
  entre enseignes. Campagnes/avis Google, Customer 360 et analytics sont marqués « En préparation ».
- CTA vers une démonstration illustrative locale à trois étapes, sans compte, formulaire, analytics
  tiers, cookie, mutation ou QR utilisable. Une destination de rendez-vous et les informations légales
  requises pour une éventuelle collecte restent à fournir avant son activation.
- Accès public limité aux GET/HEAD de `/fideleo`, `/fideleo/`, `/robots.txt`, `/sitemap.xml` et
  `/favicon.svg`. Les autres méthodes publiques, dont POST Server Action, reçoivent 405 ; les autres
  routes gardent la politique WorkOS. Le provider AuthKit reste dans le shell des écrans Business.
- Métadonnées, Open Graph, canonique, robots et sitemap dépendent de `FIDELEO_PUBLIC_ORIGIN`, à
  fournir **avant le build**. Sans origine : noindex/nofollow, robots interdits et sitemap vide.
  HTTPS requis sauf recette loopback ; aucun domaine réel déduit d'un Host entrant ou inventé.
  Cette variable est transmise et incluse dans la clé de cache du build Business par Turbo ;
  les fichiers `.env*` de l'application sont aussi inclus pour éviter une origine prérendue périmée.

## Validation et handoff

- Node 24.19.0 et pnpm 10.34.5 vérifiés. Séquence `pnpm install --frozen-lockfile`, `pnpm check`
  et `pnpm build` réussie : 917 tests sur 142 fichiers ; 12 tâches de build réussies.
- Base PostgreSQL isolée : migrations 0001 à 0035 appliquées, rerun sans changement ni attente.
  Aucune migration ajoutée ou modifiée par FID-72.
- Tests ajoutés : frontières proxy public/protégé, indexation/configuration de l'origine, CTA avant
  défilement sur cinq formats, navigation clavier, démo sans collecte, écran étroit et reduced motion.
- 50 tests navigateur Business réussis, dont 8 nouveaux tests publics ; captures desktop/mobile
  inspectées. Le CTA est visible avant défilement à 1440×900, 1366×768, 768×1024, 390×844 et 360×640 ;
  pas de débordement horizontal à 320 px. Navigation clavier, FAQ et démo vérifiées.
- Recette sur build de production avec origine loopback explicite : page, favicon, robots et sitemap
  en GET/HEAD 200, POST Server Action 405 ; `/`, `/operations` et des chemins voisins restent en 307
  vers WorkOS avec ses placeholders documentés. Aucun cookie, appel externe, écriture de démo,
  erreur JavaScript/console ou réponse en erreur dans la page. Un premier build sans origine avait
  confirmé le noindex par défaut et l'accès public sans configuration WorkOS.
- Lighthouse 13.5.0 sur Chromium local : mobile **92/100/100/100**, desktop **100/100/100/100**
  (performance/accessibilité/bonnes pratiques/SEO). Mobile : LCP 1,5 s, TBT 340 ms, CLS 0 ; desktop :
  LCP 0,5 s, TBT 20 ms, CLS 0. Mesures de laboratoire locales, sans extrapolation à un hébergement réel.
- Revue ChatGPT indépendante : défaut de cache d'origine `.env.local` détecté puis corrigé avec
  les inputs Turbo explicites ; preuve avant/après et captures conservées dans la livraison locale.
- Aucune publication, PR, fusion, mise à jour Jira ou déploiement dans ce lot. Le domaine public et
  la recette AuthKit réelle restent hors validation locale ; les placeholders ne valident pas un
  parcours de connexion WorkOS réel.
