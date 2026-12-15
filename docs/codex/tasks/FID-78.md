# FID-78 — Carte de fidélité Apple Wallet et Google Wallet

## Sources et autorisation

- Jira FID-78 (créé le 10/12/2026). ADR-014 accepté par ayoub le 15/12/2026. Décision fournisseurs d'ayoub du 04/12/2026.
- ADR-003 : aucune valeur monétaire ; « wallet » = porte-cartes.

## État

- **Étape 1 (PR #54)** : socle hors ligne. `packages/domain/src/wallet/loyalty-card.ts`
  (contenu neutre, code de carte, port, fournisseur désactivé, simulateur) et
  `apps/worker/src/google-wallet-card-provider.ts` (classe/objet Loyalty, JWT savetowallet signé
  localement, upsert via transport injecté). Aucun endpoint, aucune table, aucun appel réseau,
  rien de branché dans `main.ts`.
- **Étape 2 (PR #55)** : migration `0050` (`wallet_card` haché et révocable,
  `wallet_card_revision`, journal `wallet_card_resolution`, RLS forcée, fonctions
  `fideleo_issue_wallet_card` / `fideleo_revoke_wallet_cards` réservées au Customer propriétaire) ;
  routes `POST /me/memberships/{id}/wallet-card`, `.../wallet-card/revocation` et
  `POST /business/wallet-card-resolutions` (permission `qr.resolve`). Contrôle de périmètre caisse
  factorisé avec le QR (`store-operation-scope.ts`).
- **Étape 3a (PR #56)** : migration `0051` (`wallet_card_sync`, déclencheurs sur
  `ledger_entry`, `loyalty_hold`, `membership.status` et `wallet_card.revoked_at`, fonctions
  `fideleo_register_wallet_card_sync` pour le Customer, `fideleo_claim_wallet_card_syncs` et
  `fideleo_complete_wallet_card_sync` pour le worker) ; lecture de l'état affichable
  (`wallet-card-sync.ts`) ; `WalletCardSyncPoller` branché dans le worker avec les fournisseurs
  désactivés (métrique partagée avec `outbox`, la liste des composants étant figée en base).
  Contenu de carte : objet par carte émise (`card-<uuid>`), QR seulement à l'émission.
- **Étape 3b (cette branche)** : adaptateur Google déplacé dans `packages/application`
  (`google-wallet/`) pour l'API et le worker ; jeton OAuth du compte de service (JWT bearer,
  RFC 7523) et transport `fetch` vers `walletobjects` ; configuration facultative
  `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT_KEY_BASE64`, `GOOGLE_WALLET_ORIGINS`
  (tout ou rien, vide = désactivé). L'émission renvoie `googleWalletSaveUrl` (null sans
  configuration) et inscrit la carte dans la file comme déjà synchronisée.
- Étape 3c : adaptateur Passinstance (Apple Wallet), sur le même port.
- Étape 4 : remise de récompense en caisse pour un client sans application (code à 4 chiffres),
  qualification sandbox puis activation.

## Risques

- Formats Google `loyaltyClass`/`loyaltyObject` à qualifier en sandbox avant activation.
- Règle QR (§5) confirmée par ayoub le 14/12/2026 ; ADR-014 accepté par ayoub le 15/12/2026.
- Fermeture ou effacement Customer (FID-27) : les cartes ne sont pas encore révoquées
  automatiquement ; la lecture renvoie l'état CLOSED de la Membership et l'activité est refusée.
  Révocation automatique à ajouter avec l'étape 3b ou 4.
- Lire la position appelle `fideleo_loyalty_position`, qui fait expirer les lots échus : une
  expiration provoque un passage de plus, sans boucle (l'empreinte est alors inchangée).
