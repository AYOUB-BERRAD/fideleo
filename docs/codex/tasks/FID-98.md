# FID-98 — Défauts trouvés par le test complet du 24/12

## Goal

Un commerçant s'inscrit, met sa carte en ligne, et un client la reçoit et l'utilise en caisse, sans
étape cachée ni page bloquée.

## Scope

- Adhésion client : `referrer` en `same-origin` (avec `no-referrer`, le navigateur envoyait
  `Origin: null` et la connexion répondait 403) ; lecture de `membershipId`, le nom du contrat ;
  cookie de la carte découpé, car un navigateur refuse plus de 4 096 octets ; QR affiché sur la page.
- Inscription, écran 4 : ville, adresse, catégorie et accord explicite, puis publication du magasin
  et de l'enseigne par les routes existantes. L'affiche n'apparaît qu'une fois la carte en ligne.
- Google Wallet : `programLogo`, obligatoire, toujours envoyé (`GOOGLE_WALLET_LOGO_URL`, par défaut
  `/logo-carte.png`) ; carte créée chez Google avant le lien, pour rester sous 1 800 caractères. Si
  Google ne répond pas, l'ancien lien complet est utilisé.
- Caisse : message clair quand elle est coupée, bandeau hors ligne effacé au retour du réseau,
  résultat du client précédent effacé, textes sans vocabulaire technique.
- Affichage : annuaire public aux couleurs Essaouira, titres de page, tableaux et étapes sur téléphone.

## Hors périmètre (constaté, non corrigé)

- Rescanner l'affiche crée une nouvelle carte et annule l'ancienne.
- Une carte annulée est de nouveau annulée chez Passinstance à chaque passage.
- La caisse n'annonce pas la récompense au dernier tampon.
- Pas d'écran pour les horaires ; mots techniques sur Rewards, Engagement et Intégrations POS.

## Dependencies

- Jira : FID-98. ADR-014 (précision du §4). Aucune route d'API ni migration.

## Verification

- Tests unitaires et tests navigateur pour chaque défaut bloquant.
- Parcours complet dans Chromium, avec API, worker, PostgreSQL 18 et Redis réels, et des doubles
  locaux de WorkOS, Google Wallet et Passinstance. À confirmer avec les vrais services.
