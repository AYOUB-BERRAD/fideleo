# ERD — Insights

## ERD du domaine
```mermaid
erDiagram
  direction TB
  member_metric_snapshot {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    timestamptz as_of
    int visits_30d
    int visits_prev_30d
    timestamptz last_activity_at "nullable"
    bigint qualifying_units
    timestamptz source_watermark
  }
  daily_store_metric {
    uuid id PK
    uuid tenant_id FK
    uuid store_id FK
    date local_date
    text metric
    numeric value
    timestamptz as_of
  }
  churn_score {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    text model_version
    int score "nullable"
    text band
    jsonb reasons
    timestamptz as_of
  }
  copilot_conversation {
    uuid id PK
    uuid tenant_id FK
    uuid staff_membership_id FK
    timestamptz created_at
    text status
  }
  copilot_message {
    uuid id PK
    uuid tenant_id FK
    uuid conversation_id FK
    text role
    text content
    jsonb evidence
    timestamptz created_at
  }
  copilot_action {
    uuid id PK
    uuid tenant_id FK
    uuid conversation_id FK
    text action_type
    jsonb draft
    text status
    uuid approved_by FK "nullable"
    timestamptz approved_at "nullable"
    text result_ref "nullable"
  }
  tenant ||--o{ member_metric_snapshot : "tenant_id"
  membership ||--o{ member_metric_snapshot : "membership_id"
  tenant ||--o{ daily_store_metric : "tenant_id"
  store ||--o{ daily_store_metric : "store_id"
  tenant ||--o{ churn_score : "tenant_id"
  membership ||--o{ churn_score : "membership_id"
  tenant ||--o{ copilot_conversation : "tenant_id"
  staff_membership ||--o{ copilot_conversation : "staff_membership_id"
  tenant ||--o{ copilot_message : "tenant_id"
  copilot_conversation ||--o{ copilot_message : "conversation_id"
  tenant ||--o{ copilot_action : "tenant_id"
  copilot_conversation ||--o{ copilot_action : "conversation_id"
  staff_membership |o--o{ copilot_action : "approved_by"
```

## Dictionnaire

### member_metric_snapshot

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| as_of | timestamptz | Non | — |
| visits_30d | int | Non | — |
| visits_prev_30d | int | Non | — |
| last_activity_at | timestamptz | Oui | — |
| qualifying_units | bigint | Non | — |
| source_watermark | timestamptz | Non | — |

Unicité : tenant_id,membership_id,as_of. 

### daily_store_metric

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| store_id | uuid | Non | store |
| local_date | date | Non | — |
| metric | text | Non | — |
| value | numeric | Non | — |
| as_of | timestamptz | Non | — |

Unicité : tenant_id,store_id,local_date,metric. Définitions et retard visibles ; pas de double comptage des membres uniques.

### churn_score

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| model_version | text | Non | — |
| score | int | Oui | — |
| band | text | Non | — |
| reasons | jsonb | Non | — |
| as_of | timestamptz | Non | — |

Unicité : tenant_id,membership_id,model_version,as_of. score 0..100 ; NULL/UNKNOWN à froid ; pas probabilité.

### copilot_conversation

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| staff_membership_id | uuid | Non | staff_membership |
| created_at | timestamptz | Non | — |
| status | text | Non | — |

Unicité : PK ; autres index dans migration détaillée. 

### copilot_message

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| conversation_id | uuid | Non | copilot_conversation |
| role | text | Non | — |
| content | text | Non | — |
| evidence | jsonb | Non | — |
| created_at | timestamptz | Non | — |

Unicité : PK ; autres index dans migration détaillée. Pas de PII envoyée au modèle par défaut ; rétention limitée.

### copilot_action

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| conversation_id | uuid | Non | copilot_conversation |
| action_type | text | Non | — |
| draft | jsonb | Non | — |
| status | text | Non | — |
| approved_by | uuid | Oui | staff_membership |
| approved_at | timestamptz | Oui | — |
| result_ref | text | Oui | — |

Unicité : PK ; autres index dans migration détaillée. Proposé → approuvé → exécuté ; droits revalidés ; aucun envoi automatique.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3538995
