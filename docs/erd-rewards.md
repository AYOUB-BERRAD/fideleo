# ERD — Rewards

## ERD du domaine
```mermaid
erDiagram
  direction TB
  reward {
    uuid id PK
    uuid tenant_id FK
    uuid program_id FK
    text name
    text status
    bigint revision
    timestamptz created_at
    timestamptz updated_at
    timestamptz archived_at "nullable"
  }
  reward_version {
    uuid id PK
    uuid tenant_id FK
    uuid reward_id FK
    int version
    text unit
    text description
    bigint cost_units
    text status
    jsonb conditions
    bigint revision
    timestamptz valid_from
    timestamptz valid_to "nullable"
    timestamptz created_at
    timestamptz updated_at
    timestamptz published_at "nullable"
    timestamptz retired_at "nullable"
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
    timestamptz created_at
  }
  redemption {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    uuid account_id FK
    uuid reward_id FK
    uuid reward_version_id FK
    uuid stock_id FK
    uuid store_id FK
    uuid grant_id FK "nullable"
    uuid hold_id FK "nullable when cost is zero"
    uuid intent_key
    text unit
    bigint cost_units
    text status
    timestamptz reserved_at
    timestamptz expires_at
    timestamptz cancelled_at "nullable"
    timestamptz expired_at "nullable"
    text fulfillment_nonce "unique opaque code"
    timestamptz fulfilled_at "nullable"
    uuid fulfilled_by_staff_membership_id FK "nullable"
    uuid fulfillment_ledger_entry_id FK "nullable when cost is zero"
    bigint revision
  }
  tenant ||--o{ reward : "tenant_id"
  loyalty_program ||--o{ reward : "program_id"
  tenant ||--o{ reward_version : "tenant_id"
  reward ||--o{ reward_version : "reward_id"
  tenant ||--o{ reward_store_stock : "tenant_id"
  reward ||--o{ reward_store_stock : "reward_id"
  store ||--o{ reward_store_stock : "store_id"
  tenant ||--o{ reward_grant : "tenant_id"
  membership ||--o{ reward_grant : "membership_id"
  reward_version ||--o{ reward_grant : "reward_version_id"
  tenant ||--o{ redemption : "tenant_id"
  membership ||--o{ redemption : "membership_id"
  loyalty_account ||--o{ redemption : "account_id"
  reward ||--o{ redemption : "reward_id"
  reward_version ||--o{ redemption : "reward_version_id"
  reward_store_stock ||--o{ redemption : "stock_id"
  store ||--o{ redemption : "store_id"
  reward_grant o|--o{ redemption : "grant_id"
  loyalty_hold o|--o| redemption : "hold_id"
```

Ce diagramme décrit les tables effectivement livrées jusqu'à FID-37. Les allocations d'unités
restent celles de `loyalty_hold`; le fulfillment transforme atomiquement ces allocations en
`ledger_allocation` sans seconde projection FIFO.

## Dictionnaire

### reward

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| program_id | uuid | Non | loyalty_program |
| name | text | Non | — |
| status | text | Non | — |
| revision | bigint | Non | — |
| created_at | timestamptz | Non | — |
| updated_at | timestamptz | Non | — |
| archived_at | timestamptz | Oui | — |

Unicité : PK ; autres index dans migration détaillée. 

### reward_version

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| reward_id | uuid | Non | reward |
| version | int | Non | — |
| unit | text | Non | — |
| description | text | Non | — |
| cost_units | bigint | Non | — |
| status | text | Non | — |
| conditions | jsonb | Non | — |
| revision | bigint | Non | — |
| valid_from | timestamptz | Non | — |
| valid_to | timestamptz | Oui | — |
| created_at | timestamptz | Non | — |
| updated_at | timestamptz | Non | — |
| published_at | timestamptz | Oui | — |
| retired_at | timestamptz | Oui | — |

Unicité : tenant_id,reward_id,version. Conditions typées ; version publiée immuable ; coût >=0.

### reward_store_stock

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| reward_id | uuid | Non | reward |
| store_id | uuid | Non | store |
| mode | text | Non | — |
| remaining_quantity | bigint | Oui | — |
| reserved_quantity | bigint | Non | — |
| revision | bigint | Non | — |

Unicité : tenant_id,reward_id,store_id. `UNLIMITED` impose `remaining_quantity=NULL` ; `BOUNDED`
impose `0<=reserved_quantity<=remaining_quantity`. Le stock physique est stable entre versions.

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
| created_at | timestamptz | Non | — |

Unicité : tenant_id,membership_id,source_type,source_ref. Le grant est immutable et fixé à une
version. L'état V1 est `ACTIVE`; l'expiration est dérivée à la lecture sans worker.

### redemption

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| account_id | uuid | Non | loyalty_account |
| reward_id | uuid | Non | reward |
| reward_version_id | uuid | Non | reward_version |
| stock_id | uuid | Non | reward_store_stock |
| store_id | uuid | Non | store |
| grant_id | uuid | Oui | reward_grant |
| hold_id | uuid | Oui | loyalty_hold |
| intent_key | uuid | Non | — |
| unit | text | Non | — |
| cost_units | bigint | Non | — |
| status | text | Non | — |
| reserved_at | timestamptz | Non | — |
| expires_at | timestamptz | Non | — |
| cancelled_at | timestamptz | Oui | — |
| expired_at | timestamptz | Oui | — |
| fulfillment_nonce | text | Non | unique |
| fulfilled_at | timestamptz | Oui | — |
| fulfilled_by_staff_membership_id | uuid | Oui | staff_membership |
| fulfillment_ledger_entry_id | uuid | Oui | ledger_entry |
| revision | bigint | Non | — |

Unicité : `(tenant_id,membership_id,intent_key)`, `(tenant_id,hold_id)` et index partiel unique sur
`(tenant_id,grant_id)` lorsque l'état est `RESERVED` ou `FULFILLED`. `CANCELLED` et `EXPIRED`
libèrent le droit pour une nouvelle réservation valide; `FULFILLED` le consomme définitivement.
Le coût zéro impose `hold_id IS NULL`; sinon la
hold appartient au même compte, porte exactement le coût et partage l'échéance. Le TTL SQL est
exactement dix minutes. Les rattachements sont immuables et la machine d'état actuelle est
`RESERVED -> CANCELLED|EXPIRED|FULFILLED`. Le nonce est distinct de l'identifiant et de l'intention;
la référence ledger est obligatoire pour un fulfillment payant et absente pour un coût nul.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3342372
