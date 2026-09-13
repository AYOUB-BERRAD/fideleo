# ERD — Memberships

## ERD du domaine
```mermaid
erDiagram
  direction TB
  membership {
    uuid id PK
    uuid tenant_id FK
    uuid customer_id FK
    text status
    timestamptz joined_at
    timestamptz closed_at "nullable"
  }
  member_profile {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    text display_name "nullable"
    jsonb preferences
  }
  consent_event {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    text channel
    text purpose
    text action
    text policy_version
    timestamptz occurred_at
    text source
  }
  customer_note {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    uuid author_id FK
    text body
    timestamptz created_at
    timestamptz updated_at "nullable"
  }
  tenant ||--o{ membership : "tenant_id"
  customer ||--o{ membership : "customer_id"
  tenant ||--o{ member_profile : "tenant_id"
  membership ||--o{ member_profile : "membership_id"
  tenant ||--o{ consent_event : "tenant_id"
  membership ||--o{ consent_event : "membership_id"
  tenant ||--o{ customer_note : "tenant_id"
  membership ||--o{ customer_note : "membership_id"
  staff_membership ||--o{ customer_note : "author_id"
```

## Dictionnaire

### membership

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| customer_id | uuid | Non | customer |
| status | text | Non | — |
| joined_at | timestamptz | Non | — |
| closed_at | timestamptz | Oui | — |

Unicité : tenant_id,customer_id. 

### member_profile

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| display_name | text | Oui | — |
| preferences | jsonb | Non | — |

Unicité : tenant_id,membership_id. Champs autorisés au commerçant uniquement ; aucun historique inter-tenant.

### consent_event

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| channel | text | Non | — |
| purpose | text | Non | — |
| action | text | Non | — |
| policy_version | text | Non | — |
| occurred_at | timestamptz | Non | — |
| source | text | Non | — |

Unicité : PK ; autres index dans migration détaillée. Append-only ; dernier événement applicable détermine le consentement courant.

### customer_note

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| author_id | uuid | Non | staff_membership |
| body | text | Non | — |
| created_at | timestamptz | Non | — |
| updated_at | timestamptz | Oui | — |

Unicité : PK ; autres index dans migration détaillée. Notes tenant-scoped, PII minimisée.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407929
