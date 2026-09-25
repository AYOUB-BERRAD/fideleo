# ERD — Tenancy

## ERD du domaine
```mermaid
erDiagram
  direction TB
  tenant {
    uuid id PK
    text name
    text slug
    text status
    text locale
    timestamptz created_at
  }
  store {
    uuid id PK
    uuid tenant_id FK
    text name
    text code
    text timezone
    text status
    text google_review_url "nullable"
    jsonb hours
  }
  staff_user {
    uuid id PK
    text provider
    text subject
    text display_name
    text status
  }
  staff_membership {
    uuid id PK
    uuid tenant_id FK
    uuid staff_user_id FK
    text role
    text status
    boolean all_stores
  }
  staff_store_scope {
    uuid id PK
    uuid tenant_id FK
    uuid staff_membership_id FK
    uuid store_id FK
  }
  merchant_onboarding {
    uuid id PK
    uuid tenant_id FK
    text status
    text current_step
    text publication_step
    bigint version
    jsonb draft_payload
    uuid store_id "nullable orchestration link"
    uuid program_id "nullable orchestration link"
    uuid program_version_id "nullable orchestration link"
    uuid reward_id "nullable orchestration link"
    uuid reward_version_id "nullable orchestration link"
    timestamptz started_at
    timestamptz updated_at
    timestamptz completed_at "nullable"
  }
  tenant ||--o{ store : "tenant_id"
  tenant ||--o{ staff_membership : "tenant_id"
  staff_user ||--o{ staff_membership : "staff_user_id"
  tenant ||--o{ staff_store_scope : "tenant_id"
  staff_membership ||--o{ staff_store_scope : "staff_membership_id"
  store ||--o{ staff_store_scope : "store_id"
  tenant ||--o{ merchant_onboarding : "tenant_id"
```

## Dictionnaire

### tenant

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| name | text | Non | — |
| slug | text | Non | — |
| status | text | Non | — |
| locale | text | Non | — |
| created_at | timestamptz | Non | — |

Unicité : slug. 

### store

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| name | text | Non | — |
| code | text | Non | — |
| timezone | text | Non | — |
| status | text | Non | — |
| google_review_url | text | Oui | — |
| hours | jsonb | Non | — |

Unicité : tenant_id,code. URL Google validée ; horaires schéma typé.

### staff_user

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| provider | text | Non | — |
| subject | text | Non | — |
| display_name | text | Non | — |
| status | text | Non | — |

Unicité : provider,subject. Identité personnel distincte du Customer.

### staff_membership

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| staff_user_id | uuid | Non | staff_user |
| role | text | Non | — |
| status | text | Non | — |
| all_stores | boolean | Non | — |

Unicité : tenant_id,staff_user_id. 

### staff_store_scope

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| staff_membership_id | uuid | Non | staff_membership |
| store_id | uuid | Non | store |

Unicité : tenant_id,staff_membership_id,store_id.

### merchant_onboarding

Un seul enregistrement non `COMPLETED` existe par tenant. Le brouillon strict est protégé par
version; les identifiants de ressources et checkpoints de publication permettent de reprendre sans
recréer Store, Program ou Reward. Les timestamps serveur portent l'instrumentation d'activation.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3538978
