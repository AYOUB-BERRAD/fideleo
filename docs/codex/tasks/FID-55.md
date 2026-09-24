# FID-55 — Port POS et simulateur contractuel

## Objectif et périmètre

FID-55 livre la frontière entrante provider-neutral POS V1 et un simulateur déterministe. Le contrat
reconnaît uniquement `SaleObserved`, `VisitObserved` et `SaleReversed`. Il ne livre ni endpoint,
signature, inbox, déduplication durable, mapping, Activity, ledger, fournisseur réel ou paiement.

## API publique et invariants

- `@fideleo/domain` expose l'union pure `PosEventV1` et les trois observations.
- `@fideleo/contracts` expose les schémas Zod stricts et `parsePosEventV1`.
- `@fideleo/application` expose `PosEventPort`, `ContractPosSimulator` et le validateur de scénario.
- L'enveloppe fixe `schemaVersion=1`; références opaques 1–200 caractères, sans espaces externes ni
  contrôles; timestamps ISO-8601 avec offset.
- `amountMinor` et `reversedMinor` sont des chaînes entières dans `[1, 9223372036854775807]`;
  currency est ISO-4217 normalisée en majuscules. `externalMemberRef` reste facultative et ne prouve
  aucune Membership.
- `SaleReversed` observe un retour complet ou partiel et ne déclenche aucun remboursement financier.

## Simulateur et fixtures

Le simulateur porte explicitement `kind=SIMULATOR` et `source=CONTRACT_SIMULATOR`, sans nom de
fournisseur. Il émet des données fixes et ne déduplique pas. Scénarios : `sale`, `visit`,
`sale-reversed`, `duplicate-sale`, `partial-reversal`, `out-of-order`. Un même `eventId` avec contenu
différent ou une devise incohérente dans un scénario lié est refusé localement, sans quarantaine.

Fixtures JSON :

- `packages/contracts/fixtures/pos/v1/sale.json`
- `visit.json`, `sale-reversed.json`, `bigint-sale.json`
- `duplicate-sale.json`, `partial-reversal.json`, `out-of-order.json`

Exemples de payloads :

```json
{"saleRef":"sim-sale-001","externalMemberRef":"sim-member-001","amountMinor":"12500","currency":"MAD"}
{"visitRef":"sim-visit-001","externalMemberRef":"sim-member-001"}
{"reversalRef":"sim-return-001","originalSaleRef":"sim-sale-001","reversedMinor":"12500","currency":"MAD"}
```

## Validation

- Tests ciblés POS : 3 fichiers, 27 tests verts.
- `pnpm install --frozen-lockfile` : vert avec pnpm 10.34.5.
- `pnpm check` : vert sur PostgreSQL dédié migré 0001→0025, 111 fichiers / 721 tests; secrets,
  frontières, OpenAPI, client reproductible, lint, types et format inclus.
- `pnpm build` : vert, 12/12 tâches.
- Aucune migration, route OpenAPI ou modification du client généré.

## Handoff

FID-56 ajoutera webhook signé, raw bytes, limites, inbox et déduplication durable. FID-57 réalisera
le mapping des références, les retours orphelins/désordonnés et l'orchestration interne. FID-58
qualifiera explicitement un premier fournisseur réel; le simulateur FID-55 n'en annonce aucun.
