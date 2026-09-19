# ERD — Loyalty

## ERD du domaine
```mermaid
erDiagram
  direction TB
  loyalty_program {
    uuid id PK
    uuid tenant_id FK
    text name
    text status
  }
  program_version {
    uuid id PK
    uuid tenant_id FK
    uuid program_id FK
    int version
    text mode
    text status
    text timezone
    timestamptz effective_from
    int expires_after_days "nullable"
  }
  earning_rule {
    uuid id PK
    uuid tenant_id FK
    uuid program_version_id FK
    int priority
    text trigger
    jsonb config
  }
  reward {
    uuid id PK
    uuid tenant_id FK
    uuid program_id FK
    text name
    text status
    bigint revision
  }
  reward_version {
    uuid id PK
    uuid tenant_id FK
    uuid reward_id FK
    int version
    text unit
    text status
    bigint cost_units
    jsonb conditions
    bigint revision
  }
  reward_store_stock {
    uuid id PK
    uuid tenant_id FK
    uuid reward_id FK
    uuid store_id FK
    text mode
    bigint remaining_quantity "nullable"
    bigint reserved_quantity
    bigint revision
  }
  loyalty_account {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    uuid program_id FK
    text unit
    bigint balance
    bigint version
    timestamptz created_at
    timestamptz updated_at
  }
  activity {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    uuid store_id FK
    uuid program_version_id FK
    text kind
    text source
    text source_ref
    timestamptz occurred_at
    timestamptz received_at
    text status
    bigint observed_minor "nullable"
    text currency "nullable"
    text unit
    bigint earned_quantity
  }
  activity_reversal {
    uuid id PK
    uuid tenant_id FK
    uuid activity_id FK
    uuid account_id FK
    uuid ledger_entry_id FK
    text kind
    text source_ref
    bigint quantity
    text reason
    text actor_ref
    timestamptz occurred_at
    timestamptz recorded_at
  }
  ledger_entry {
    uuid id PK
    uuid tenant_id FK
    uuid account_id FK
    text entry_kind
    bigint quantity
    text source_key
    timestamptz occurred_at
    timestamptz recorded_at
  }
  point_lot {
    uuid id PK
    uuid tenant_id FK
    uuid account_id FK
    uuid credit_entry_id FK
    timestamptz expires_at "nullable"
    bigint granted_quantity
    timestamptz created_at
  }
  ledger_allocation {
    uuid id PK
    uuid tenant_id FK
    uuid account_id FK
    uuid debit_entry_id FK
    uuid point_lot_id FK
    bigint quantity
    timestamptz created_at
  }
  loyalty_hold {
    uuid id PK
    uuid tenant_id FK
    uuid account_id FK
    text source_key
    bigint quantity
    text status
    timestamptz expires_at
    timestamptz created_at
    timestamptz updated_at
  }
  loyalty_hold_allocation {
    uuid id PK
    uuid tenant_id FK
    uuid account_id FK
    uuid hold_id FK
    uuid point_lot_id FK
    bigint quantity
    timestamptz created_at
  }
  tenant ||--o{ loyalty_program : "tenant_id"
  tenant ||--o{ program_version : "tenant_id"
  loyalty_program ||--o{ program_version : "program_id"
  tenant ||--o{ earning_rule : "tenant_id"
  program_version ||--o{ earning_rule : "program_version_id"
  tenant ||--o{ reward : "tenant_id"
  loyalty_program ||--o{ reward : "program_id"
  tenant ||--o{ reward_version : "tenant_id"
  reward ||--o{ reward_version : "reward_id"
  tenant ||--o{ reward_store_stock : "tenant_id"
  reward ||--o{ reward_store_stock : "reward_id"
  store ||--o{ reward_store_stock : "store_id"
  tenant ||--o{ loyalty_account : "tenant_id"
  membership ||--o{ loyalty_account : "membership_id"
  loyalty_program ||--o{ loyalty_account : "program_id"
  tenant ||--o{ activity : "tenant_id"
  membership ||--o{ activity : "membership_id"
  store ||--o{ activity : "store_id"
  program_version ||--o{ activity : "program_version_id"
  tenant ||--o{ activity_reversal : "tenant_id"
  activity ||--o{ activity_reversal : "activity_id"
  loyalty_account ||--o{ activity_reversal : "account_id"
  ledger_entry ||--o| activity_reversal : "ledger_entry_id"
  tenant ||--o{ ledger_entry : "tenant_id"
  loyalty_account ||--o{ ledger_entry : "account_id"
  tenant ||--o{ point_lot : "tenant_id"
  loyalty_account ||--o{ point_lot : "account_id"
  ledger_entry ||--o{ point_lot : "credit_entry_id"
  tenant ||--o{ ledger_allocation : "tenant_id"
  loyalty_account ||--o{ ledger_allocation : "account_id"
  ledger_entry ||--o{ ledger_allocation : "debit_entry_id"
  point_lot ||--o{ ledger_allocation : "point_lot_id"
  tenant ||--o{ loyalty_hold : "tenant_id"
  loyalty_account ||--o{ loyalty_hold : "account_id"
  tenant ||--o{ loyalty_hold_allocation : "tenant_id"
  loyalty_account ||--o{ loyalty_hold_allocation : "account_id"
  loyalty_hold ||--o{ loyalty_hold_allocation : "hold_id"
  point_lot ||--o{ loyalty_hold_allocation : "point_lot_id"
```

## Dictionnaire

### loyalty_program

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| name | text | Non | — |
| status | text | Non | — |

Unicité : PK ; autres index dans migration détaillée. Index partiel unique par tenant sur programme actif V1.

### program_version

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| program_id | uuid | Non | loyalty_program |
| version | int | Non | — |
| mode | text | Non | — |
| status | text | Non | — |
| timezone | text | Non | — |
| effective_from | timestamptz | Non | — |
| expires_after_days | int | Oui | — |

Unicité : tenant_id,program_id,version. Une version publiée est immuable ; POINTS ou VISITS.

### earning_rule

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| program_version_id | uuid | Non | program_version |
| priority | int | Non | — |
| trigger | text | Non | — |
| config | jsonb | Non | — |

Unicité : tenant_id,program_version_id,priority. FID-28 accepte uniquement
`FIXED_POINTS { units }` en mode POINTS ou `FIXED_VISIT` en mode VISITS, avec le trigger
`QUALIFYING_ACTIVITY`. Aucun arrondi, cap ou critère commercial n'est décidé ici. FID-33 utilise
seulement `expires_after_days` (`NULL` ou 1..36500) pour la durée UTC d'un lot.

### loyalty_account

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| program_id | uuid | Non | loyalty_program |
| unit | text | Non | — |
| balance | bigint | Non | Projection reconstruisible |
| version | bigint | Non | — |
| created_at | timestamptz | Non | — |
| updated_at | timestamptz | Non | — |

Unicité : tenant_id,id et tenant_id,membership_id,program_id. Verrou d’agrégat ; `balance` égale la
somme du ledger ; mode stable. FKs composites vers Membership et LoyaltyProgram.

### activity

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| store_id | uuid | Non | store |
| program_version_id | uuid | Non | program_version |
| kind | text | Non | — |
| source | text | Non | — |
| source_ref | text | Non | — |
| occurred_at | timestamptz | Non | — |
| received_at | timestamptz | Non | — |
| status | text | Non | — |
| observed_minor | bigint | Oui | — |
| currency | text | Oui | — |
| unit | text | Non | — |
| earned_quantity | bigint | Non | — |

Unicité : tenant_id,source,source_ref. `STAFF` implique `VISIT` sans montant; `POS` implique
`PURCHASE`, un montant mineur positif et une devise ISO-4217. `unit` et `earned_quantity` figent le
résultat FID-28. Aucune donnée de carte ni opération de paiement.

### activity_reversal

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| activity_id | uuid | Non | activity |
| account_id | uuid | Non | loyalty_account |
| ledger_entry_id | uuid | Non | ledger_entry |
| kind | text | Non | RETURN ou CORRECTION |
| source_ref | text | Non | — |
| quantity | bigint | Non | — |
| reason | text | Non | — |
| actor_ref | text | Non | Référence Staff technique non-PII |
| occurred_at | timestamptz | Non | — |
| recorded_at | timestamptz | Non | — |

Unicité : tenant_id,id ; tenant_id,source_ref ; tenant_id,ledger_entry_id. Somme des retours bornée
à la source sous verrou compte → Activity; quantité strictement positive. Le DEBIT exact
`adjustment:<id>` et l’event `loyalty.adjusted` sont obligatoires au commit. Append-only et RLS forcée.

### ledger_entry

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| account_id | uuid | Non | loyalty_account |
| entry_kind | text | Non | — |
| quantity | bigint | Non | — |
| source_key | text | Non | — |
| occurred_at | timestamptz | Non | — |
| recorded_at | timestamptz | Non | — |

Unicité : tenant_id,id et tenant_id,account_id,source_key. Append-only ; `CREDIT` positif, `DEBIT`
négatif ; FK composite compte/scope. Depuis FID-33, chaque CREDIT possède un lot exact et chaque
DEBIT non-adjustment est entièrement alloué au commit.

### point_lot

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| account_id | uuid | Non | loyalty_account |
| credit_entry_id | uuid | Non | ledger_entry |
| expires_at | timestamptz | Oui | — |
| granted_quantity | bigint | Non | — |
| created_at | timestamptz | Non | — |

Unicité : tenant_id,credit_entry_id. Quantité initiale positive, inchangée ; restant reconstruit depuis allocations et holds.

### ledger_allocation

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| account_id | uuid | Non | loyalty_account |
| debit_entry_id | uuid | Non | ledger_entry |
| point_lot_id | uuid | Non | point_lot |
| quantity | bigint | Non | — |
| created_at | timestamptz | Non | — |

Unicité : tenant_id,debit_entry_id,point_lot_id. Allocation append-only positive ; annulation représentée par nouvelle compensation, pas update.

### loyalty_hold

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| account_id | uuid | Non | loyalty_account |
| source_key | text | Non | — |
| quantity | bigint | Non | — |
| status | text | Non | ACTIVE, RELEASED ou EXPIRED |
| expires_at | timestamptz | Non | — |
| created_at | timestamptz | Non | — |
| updated_at | timestamptz | Non | — |
| released_at | timestamptz | Oui | — |
| expired_at | timestamptz | Oui | — |

Unicité : tenant_id,id et tenant_id,account_id,source_key. Une hold protège exactement sur
`[created_at,expires_at)` et seul un passage ACTIVE vers RELEASED ou EXPIRED est autorisé.

### loyalty_hold_allocation

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| account_id | uuid | Non | loyalty_account |
| hold_id | uuid | Non | loyalty_hold |
| point_lot_id | uuid | Non | point_lot |
| quantity | bigint | Non | — |
| created_at | timestamptz | Non | — |

Unicité : tenant_id,hold_id,point_lot_id. Les allocations positives totalisent exactement la hold,
restent historiques après sa fin et ne protègent le lot que tant que la hold est active et non échue.

### reward / reward_version

`reward` est unique par `(tenant_id,id)` et référence `loyalty_program` par FK composite.
`reward_version` est unique par `(tenant_id,reward_id,version)`; au plus une version est DRAFT et
une PUBLISHED. `cost_units` est un bigint non négatif et `unit` vaut POINTS ou VISITS. Une version
PUBLISHED/RETIRED est historiquement immutable.

### reward_store_stock

Unicité : `(tenant_id,reward_id,store_id)`. Le stock physique est rattaché à l'identité stable de
la récompense. En mode BOUNDED, `0 <= reserved_quantity <= remaining_quantity` et le disponible est
leur différence. En mode UNLIMITED, `remaining_quantity` vaut NULL. L'absence de ligne reste
distincte des deux modes.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3277025
