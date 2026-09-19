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
```

Ce diagramme décrit les tables effectivement livrées jusqu'à FID-35. `redemption` et ses
allocations restent des modèles FID-36/FID-37 non implémentés.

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


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3342372
