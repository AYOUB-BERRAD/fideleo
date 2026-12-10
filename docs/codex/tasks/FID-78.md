# FID-78 — Carte de fidélité Apple Wallet et Google Wallet

## Sources et autorisation

- Jira FID-78 (créé le 10/12/2026). ADR-014 proposé. Décision fournisseurs d'ayoub du 04/12/2026.
- ADR-003 : aucune valeur monétaire ; « wallet » = porte-cartes.

## État

- **Étape 1 (cette branche)** : socle hors ligne. `packages/domain/src/wallet/loyalty-card.ts`
  (contenu neutre, code de carte, port, fournisseur désactivé, simulateur) et
  `apps/worker/src/google-wallet-card-provider.ts` (classe/objet Loyalty, JWT savetowallet signé
  localement, upsert via transport injecté). Aucun endpoint, aucune table, aucun appel réseau,
  rien de branché dans `main.ts`.
- Étape 2 : tables code de carte (haché, révocable) et état de synchronisation ; événements outbox.
- Étape 3 : résolution du code de carte en caisse selon la règle QR retenue (ADR-014 §5).
- Étape 4 : adaptateur Passinstance (Apple), transport OAuth Google, qualification sandbox.

## Risques

- Formats Google `loyaltyClass`/`loyaltyObject` à qualifier en sandbox avant activation.
- Règle QR (§5) en attente de confirmation d'ayoub ; ADR-014 en attente de Mahir.
