# FID-78 — Carte de fidélité Apple Wallet et Google Wallet

## Sources et autorisation

- Jira FID-78 (créé le 10/12/2026). ADR-014 proposé. Décision fournisseurs d'ayoub du 04/12/2026.
- ADR-003 : aucune valeur monétaire ; « wallet » = porte-cartes.

## État

- **Étape 1 (PR #54)** : socle hors ligne. `packages/domain/src/wallet/loyalty-card.ts`
  (contenu neutre, code de carte, port, fournisseur désactivé, simulateur) et
  `apps/worker/src/google-wallet-card-provider.ts` (classe/objet Loyalty, JWT savetowallet signé
  localement, upsert via transport injecté). Aucun endpoint, aucune table, aucun appel réseau,
  rien de branché dans `main.ts`.
- **Étape 2 (cette branche)** : migration `0050` (`wallet_card` haché et révocable,
  `wallet_card_revision`, journal `wallet_card_resolution`, RLS forcée, fonctions
  `fideleo_issue_wallet_card` / `fideleo_revoke_wallet_cards` réservées au Customer propriétaire) ;
  routes `POST /me/memberships/{id}/wallet-card`, `.../wallet-card/revocation` et
  `POST /business/wallet-card-resolutions` (permission `qr.resolve`). Contrôle de périmètre caisse
  factorisé avec le QR (`store-operation-scope.ts`).
- Étape 3 : synchronisation fournisseurs (outbox à chaque changement de solde ou d'état, révision),
  lien « Ajouter à Google Wallet » renvoyé après émission, adaptateur Passinstance (Apple).
- Étape 4 : remise de récompense en caisse pour un client sans application (code à 4 chiffres),
  qualification sandbox puis activation.

## Risques

- Formats Google `loyaltyClass`/`loyaltyObject` à qualifier en sandbox avant activation.
- Règle QR (§5) confirmée par ayoub le 14/12/2026 ; ADR-014 en attente de Mahir.
- Fermeture ou effacement Customer (FID-27) : les cartes ne sont pas encore révoquées
  automatiquement ; la lecture renvoie l'état CLOSED de la Membership et l'activité est refusée.
  Révocation automatique à ajouter avec l'étape 3.
