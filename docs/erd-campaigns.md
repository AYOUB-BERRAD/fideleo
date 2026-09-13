# ERD — Campaigns

## ERD du domaine
```mermaid
erDiagram
  direction TB
  segment {
    uuid id PK
    uuid tenant_id FK
    text name
    int version
    jsonb filter
    uuid created_by FK
  }
  campaign {
    uuid id PK
    uuid tenant_id FK
    text name
    text status
    uuid created_by FK
  }
  campaign_version {
    uuid id PK
    uuid tenant_id FK
    uuid campaign_id FK
    int version
    uuid segment_id FK
    text channel
    jsonb content
    timestamptz scheduled_at "nullable"
    uuid approved_by FK "nullable"
    timestamptz approved_at "nullable"
  }
  campaign_recipient {
    uuid id PK
    uuid tenant_id FK
    uuid campaign_version_id FK
    uuid membership_id FK
    timestamptz selected_at
    text exclusion_reason "nullable"
  }
  automation {
    uuid id PK
    uuid tenant_id FK
    text name
    text status
  }
  automation_version {
    uuid id PK
    uuid tenant_id FK
    uuid automation_id FK
    int version
    text trigger
    jsonb filter
    text status
  }
  automation_step {
    uuid id PK
    uuid tenant_id FK
    uuid automation_version_id FK
    int position
    int delay_seconds
    text action
    jsonb config
  }
  automation_run {
    uuid id PK
    uuid tenant_id FK
    uuid automation_version_id FK
    uuid membership_id FK
    uuid event_id
    text status
    int depth
  }
  automation_step_run {
    uuid id PK
    uuid tenant_id FK
    uuid automation_run_id FK
    uuid automation_step_id FK
    timestamptz due_at
    text status
    int attempts
  }
  communication_delivery {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    uuid campaign_recipient_id FK "nullable"
    uuid step_run_id FK "nullable"
    uuid review_request_id FK "nullable"
    text channel
    text status
    text dedup_key
    text provider_ref "nullable"
    timestamptz scheduled_at
    timestamptz sent_at "nullable"
    text last_error_code "nullable"
  }
  communication_event {
    uuid id PK
    uuid tenant_id FK
    uuid delivery_id FK
    text provider_event_id
    text event_type
    timestamptz occurred_at
  }
  review_request {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    uuid store_id FK
    uuid activity_id FK
    timestamptz requested_at
    timestamptz clicked_at "nullable"
  }
  tenant ||--o{ segment : "tenant_id"
  staff_membership ||--o{ segment : "created_by"
  tenant ||--o{ campaign : "tenant_id"
  staff_membership ||--o{ campaign : "created_by"
  tenant ||--o{ campaign_version : "tenant_id"
  campaign ||--o{ campaign_version : "campaign_id"
  segment ||--o{ campaign_version : "segment_id"
  staff_membership |o--o{ campaign_version : "approved_by"
  tenant ||--o{ campaign_recipient : "tenant_id"
  campaign_version ||--o{ campaign_recipient : "campaign_version_id"
  membership ||--o{ campaign_recipient : "membership_id"
  tenant ||--o{ automation : "tenant_id"
  tenant ||--o{ automation_version : "tenant_id"
  automation ||--o{ automation_version : "automation_id"
  tenant ||--o{ automation_step : "tenant_id"
  automation_version ||--o{ automation_step : "automation_version_id"
  tenant ||--o{ automation_run : "tenant_id"
  automation_version ||--o{ automation_run : "automation_version_id"
  membership ||--o{ automation_run : "membership_id"
  tenant ||--o{ automation_step_run : "tenant_id"
  automation_run ||--o{ automation_step_run : "automation_run_id"
  automation_step ||--o{ automation_step_run : "automation_step_id"
  tenant ||--o{ communication_delivery : "tenant_id"
  membership ||--o{ communication_delivery : "membership_id"
  campaign_recipient |o--o{ communication_delivery : "campaign_recipient_id"
  automation_step_run |o--o{ communication_delivery : "step_run_id"
  review_request |o--o{ communication_delivery : "review_request_id"
  tenant ||--o{ communication_event : "tenant_id"
  communication_delivery ||--o{ communication_event : "delivery_id"
  tenant ||--o{ review_request : "tenant_id"
  membership ||--o{ review_request : "membership_id"
  store ||--o{ review_request : "store_id"
  activity ||--o{ review_request : "activity_id"
```

## Dictionnaire

### segment

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| name | text | Non | — |
| version | int | Non | — |
| filter | jsonb | Non | — |
| created_by | uuid | Non | staff_membership |

Unicité : tenant_id,name,version. DSL typée et scope magasin ; pas de SQL libre.

### campaign

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| name | text | Non | — |
| status | text | Non | — |
| created_by | uuid | Non | staff_membership |

Unicité : PK ; autres index dans migration détaillée. 

### campaign_version

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| campaign_id | uuid | Non | campaign |
| version | int | Non | — |
| segment_id | uuid | Non | segment |
| channel | text | Non | — |
| content | jsonb | Non | — |
| scheduled_at | timestamptz | Oui | — |
| approved_by | uuid | Oui | staff_membership |
| approved_at | timestamptz | Oui | — |

Unicité : tenant_id,campaign_id,version. Contenu et segment figés après approbation ; modification annule approbation.

### campaign_recipient

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| campaign_version_id | uuid | Non | campaign_version |
| membership_id | uuid | Non | membership |
| selected_at | timestamptz | Non | — |
| exclusion_reason | text | Oui | — |

Unicité : tenant_id,campaign_version_id,membership_id. Audience figée mais consentement revérifié à envoi.

### automation

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| name | text | Non | — |
| status | text | Non | — |

Unicité : PK ; autres index dans migration détaillée. 

### automation_version

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| automation_id | uuid | Non | automation |
| version | int | Non | — |
| trigger | text | Non | — |
| filter | jsonb | Non | — |
| status | text | Non | — |

Unicité : tenant_id,automation_id,version. 

### automation_step

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| automation_version_id | uuid | Non | automation_version |
| position | int | Non | — |
| delay_seconds | int | Non | — |
| action | text | Non | — |
| config | jsonb | Non | — |

Unicité : tenant_id,automation_version_id,position. Séquence bornée V1 ; pas de graphe cyclique ou script utilisateur.

### automation_run

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| automation_version_id | uuid | Non | automation_version |
| membership_id | uuid | Non | membership |
| event_id | uuid | Non | — |
| status | text | Non | — |
| depth | int | Non | — |

Unicité : tenant_id,automation_version_id,event_id,membership_id. Profondeur et cap anti-boucle ; run lié à événement durable.

### automation_step_run

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| automation_run_id | uuid | Non | automation_run |
| automation_step_id | uuid | Non | automation_step |
| due_at | timestamptz | Non | — |
| status | text | Non | — |
| attempts | int | Non | — |

Unicité : tenant_id,automation_run_id,automation_step_id. 

### communication_delivery

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| campaign_recipient_id | uuid | Oui | campaign_recipient |
| step_run_id | uuid | Oui | automation_step_run |
| review_request_id | uuid | Oui | review_request |
| channel | text | Non | — |
| status | text | Non | — |
| dedup_key | text | Non | — |
| provider_ref | text | Oui | — |
| scheduled_at | timestamptz | Non | — |
| sent_at | timestamptz | Oui | — |
| last_error_code | text | Oui | — |

Unicité : tenant_id,dedup_key. Au plus une origine ; états unknown/failed/suppressed ; minimiser données fournisseur.

### communication_event

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| delivery_id | uuid | Non | communication_delivery |
| provider_event_id | text | Non | — |
| event_type | text | Non | — |
| occurred_at | timestamptz | Non | — |

Unicité : tenant_id,provider_event_id. Callbacks append-only ; pas de clic inventé.

### review_request

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| store_id | uuid | Non | store |
| activity_id | uuid | Non | activity |
| requested_at | timestamptz | Non | — |
| clicked_at | timestamptz | Oui | — |

Unicité : tenant_id,activity_id. Aucune récompense, note ou preuve de publication déduite du clic.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3375153
