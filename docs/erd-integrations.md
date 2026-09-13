# ERD — Integrations

## ERD du domaine
```mermaid
erDiagram
  direction TB
  pos_connection {
    uuid id PK
    uuid tenant_id FK
    text provider
    text name
    text secret_ref
    text status
  }
  pos_store_mapping {
    uuid id PK
    uuid tenant_id FK
    uuid connection_id FK
    text external_store_id
    uuid store_id FK
  }
  pos_member_mapping {
    uuid id PK
    uuid tenant_id FK
    uuid connection_id FK
    text external_customer_id
    uuid membership_id FK
  }
  pos_inbox {
    uuid id PK
    uuid tenant_id FK
    uuid connection_id FK
    text external_event_id
    text event_type
    text payload_hash
    text payload_ref "nullable"
    timestamptz received_at
    text status
    uuid activity_id FK "nullable"
  }
  reconciliation_case {
    uuid id PK
    uuid tenant_id FK
    uuid inbox_id FK "nullable"
    uuid redemption_id FK "nullable"
    text reason
    text status
    uuid resolved_by FK "nullable"
    text resolution "nullable"
  }
  tenant ||--o{ pos_connection : "tenant_id"
  tenant ||--o{ pos_store_mapping : "tenant_id"
  pos_connection ||--o{ pos_store_mapping : "connection_id"
  store ||--o{ pos_store_mapping : "store_id"
  tenant ||--o{ pos_member_mapping : "tenant_id"
  pos_connection ||--o{ pos_member_mapping : "connection_id"
  membership ||--o{ pos_member_mapping : "membership_id"
  tenant ||--o{ pos_inbox : "tenant_id"
  pos_connection ||--o{ pos_inbox : "connection_id"
  activity |o--o{ pos_inbox : "activity_id"
  tenant ||--o{ reconciliation_case : "tenant_id"
  pos_inbox |o--o{ reconciliation_case : "inbox_id"
  redemption |o--o{ reconciliation_case : "redemption_id"
  staff_membership |o--o{ reconciliation_case : "resolved_by"
```

## Dictionnaire

### pos_connection

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| provider | text | Non | — |
| name | text | Non | — |
| secret_ref | text | Non | — |
| status | text | Non | — |

Unicité : tenant_id,provider,name. Secrets en coffre ; aucune valeur secrète persistée ici.

### pos_store_mapping

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| connection_id | uuid | Non | pos_connection |
| external_store_id | text | Non | — |
| store_id | uuid | Non | store |

Unicité : tenant_id,connection_id,external_store_id. 

### pos_member_mapping

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| connection_id | uuid | Non | pos_connection |
| external_customer_id | text | Non | — |
| membership_id | uuid | Non | membership |

Unicité : tenant_id,connection_id,external_customer_id. Liaison validée, jamais via rapprochement email non consenti automatique.

### pos_inbox

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| connection_id | uuid | Non | pos_connection |
| external_event_id | text | Non | — |
| event_type | text | Non | — |
| payload_hash | text | Non | — |
| payload_ref | text | Oui | — |
| received_at | timestamptz | Non | — |
| status | text | Non | — |
| activity_id | uuid | Oui | activity |

Unicité : tenant_id,connection_id,external_event_id. Même ID/corps différent en quarantaine ; source reste unique après purge brute.

### reconciliation_case

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| inbox_id | uuid | Oui | pos_inbox |
| redemption_id | uuid | Oui | redemption |
| reason | text | Non | — |
| status | text | Non | — |
| resolved_by | uuid | Oui | staff_membership |
| resolution | text | Oui | — |

Unicité : PK ; autres index dans migration détaillée. Cas POS/stock/retour ambigus ; résolution auditée et idempotente.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407939
