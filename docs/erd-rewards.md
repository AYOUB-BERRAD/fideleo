# ERD — Rewards

## ERD du domaine
```mermaid
erDiagram
  direction TB
  reward {
    uuid id PK
    uuid tenant_id FK
    text name
    text status
  }
  reward_version {
    uuid id PK
    uuid tenant_id FK
    uuid reward_id FK
    int version
    text description
    bigint cost_units
    text status
    jsonb conditions
    timestamptz valid_from
    timestamptz valid_to "nullable"
  }
  reward_store_stock {
    uuid id PK
    uuid tenant_id FK
    uuid reward_version_id FK
    uuid store_id FK
    int capacity "nullable"
    int reserved
    int fulfilled
    bigint version
  }
  reward_grant {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    uuid reward_version_id FK
    text source_type
    text source_ref
    timestamptz granted_at
    timestamptz expires_at "nullable"
    text status
  }
  redemption {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    uuid account_id FK
    uuid reward_version_id FK
    uuid grant_id FK "nullable"
    uuid stock_id FK
    text status
    bigint units
    bytea token_hash
    timestamptz expires_at
    timestamptz fulfilled_at "nullable"
    uuid fulfilled_by FK "nullable"
    uuid debit_entry_id FK "nullable"
  }
  reservation_allocation {
    uuid id PK
    uuid tenant_id FK
    uuid redemption_id FK
    uuid point_lot_id FK
    bigint quantity
  }
  tenant ||--o{ reward : "tenant_id"
  tenant ||--o{ reward_version : "tenant_id"
  reward ||--o{ reward_version : "reward_id"
  tenant ||--o{ reward_store_stock : "tenant_id"
  reward_version ||--o{ reward_store_stock : "reward_version_id"
  store ||--o{ reward_store_stock : "store_id"
  tenant ||--o{ reward_grant : "tenant_id"
  membership ||--o{ reward_grant : "membership_id"
  reward_version ||--o{ reward_grant : "reward_version_id"
  tenant ||--o{ redemption : "tenant_id"
  membership ||--o{ redemption : "membership_id"
  loyalty_account ||--o{ redemption : "account_id"
  reward_version ||--o{ redemption : "reward_version_id"
  reward_grant |o--o{ redemption : "grant_id"
  reward_store_stock ||--o{ redemption : "stock_id"
  staff_membership |o--o{ redemption : "fulfilled_by"
  ledger_entry |o--o{ redemption : "debit_entry_id"
  tenant ||--o{ reservation_allocation : "tenant_id"
  redemption ||--o{ reservation_allocation : "redemption_id"
  point_lot ||--o{ reservation_allocation : "point_lot_id"
```

## Dictionnaire

### reward

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| name | text | Non | — |
| status | text | Non | — |

Unicité : PK ; autres index dans migration détaillée. 

### reward_version

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| reward_id | uuid | Non | reward |
| version | int | Non | — |
| description | text | Non | — |
| cost_units | bigint | Non | — |
| status | text | Non | — |
| conditions | jsonb | Non | — |
| valid_from | timestamptz | Non | — |
| valid_to | timestamptz | Oui | — |

Unicité : tenant_id,reward_id,version. Conditions typées ; version publiée immuable ; coût >=0.

### reward_store_stock

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| reward_version_id | uuid | Non | reward_version |
| store_id | uuid | Non | store |
| capacity | int | Oui | — |
| reserved | int | Non | — |
| fulfilled | int | Non | — |
| version | bigint | Non | — |

Unicité : tenant_id,reward_version_id,store_id. capacity NULL = illimité ; reserved+fulfilled<=capacity sinon ; scope autorise magasin.

### reward_grant

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| reward_version_id | uuid | Non | reward_version |
| source_type | text | Non | — |
| source_ref | text | Non | — |
| granted_at | timestamptz | Non | — |
| expires_at | timestamptz | Oui | — |
| status | text | Non | — |

Unicité : tenant_id,membership_id,source_type,source_ref. Droit individuel ; même challenge/tier ne réattribue pas en replay.

### redemption

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| account_id | uuid | Non | loyalty_account |
| reward_version_id | uuid | Non | reward_version |
| grant_id | uuid | Oui | reward_grant |
| stock_id | uuid | Non | reward_store_stock |
| status | text | Non | — |
| units | bigint | Non | — |
| token_hash | bytea | Non | — |
| expires_at | timestamptz | Non | — |
| fulfilled_at | timestamptz | Oui | — |
| fulfilled_by | uuid | Oui | staff_membership |
| debit_entry_id | uuid | Oui | ledger_entry |

Unicité : token_hash. Index partiel empêche deux utilisations actives du même grant ; compte/grant du même membre.

### reservation_allocation

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| redemption_id | uuid | Non | redemption |
| point_lot_id | uuid | Non | point_lot |
| quantity | bigint | Non | — |

Unicité : tenant_id,redemption_id,point_lot_id. Hold durable ; libération dérivée état redemption ; FIFO sous lock compte.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3342372
