# ERD — Platform

## ERD du domaine
```mermaid
erDiagram
  direction TB
  outbox_event {
    uuid id PK
    uuid tenant_id FK "nullable"
    text event_type
    int schema_version
    text aggregate_type
    uuid aggregate_id
    bigint aggregate_version
    jsonb payload
    timestamptz occurred_at
    uuid correlation_id
    uuid causation_id "nullable"
  }
  outbox_delivery {
    uuid id PK
    uuid event_id FK
    text consumer
    text status
    timestamptz lease_until "nullable"
    int attempts
    timestamptz next_attempt_at
  }
  consumer_receipt {
    uuid id PK
    uuid event_id FK
    text consumer
    timestamptz processed_at
  }
  idempotency_record {
    uuid id PK
    uuid tenant_id FK "nullable"
    text principal_ref
    text operation
    text key
    text request_hash
    text state
    jsonb response "nullable"
    timestamptz expires_at
  }
  audit_event {
    uuid id PK
    uuid tenant_id FK "nullable"
    text actor_ref
    text action
    text resource_type
    uuid resource_id
    text outcome
    uuid request_id
    timestamptz occurred_at
    jsonb details
  }
  export_job {
    uuid id PK
    uuid tenant_id FK "nullable"
    uuid customer_id FK "nullable"
    text requester_ref
    jsonb scope
    text status
    text object_ref "nullable"
    timestamptz expires_at "nullable"
  }
  erasure_request {
    uuid id PK
    uuid customer_id FK
    timestamptz requested_at
    timestamptz verified_at "nullable"
    text status
    timestamptz completed_at "nullable"
  }
  tenant |o--o{ outbox_event : "tenant_id"
  outbox_event ||--o{ outbox_delivery : "event_id"
  outbox_event ||--o{ consumer_receipt : "event_id"
  tenant |o--o{ idempotency_record : "tenant_id"
  tenant |o--o{ audit_event : "tenant_id"
  tenant |o--o{ export_job : "tenant_id"
  customer |o--o{ export_job : "customer_id"
  customer ||--o{ erasure_request : "customer_id"
```

## Dictionnaire

### outbox_event

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Oui | tenant |
| event_type | text | Non | — |
| schema_version | int | Non | — |
| aggregate_type | text | Non | — |
| aggregate_id | uuid | Non | — |
| aggregate_version | bigint | Non | — |
| payload | jsonb | Non | — |
| occurred_at | timestamptz | Non | — |
| correlation_id | uuid | Non | — |
| causation_id | uuid | Oui | — |

Unicité : aggregate_type,aggregate_id,aggregate_version,event_type. tenant NULL uniquement événements identité autorisés ; payload sans PII.

### outbox_delivery

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| event_id | uuid | Non | outbox_event |
| consumer | text | Non | — |
| status | text | Non | — |
| lease_until | timestamptz | Oui | — |
| attempts | int | Non | — |
| next_attempt_at | timestamptz | Non | — |

Unicité : event_id,consumer. Rôle dispatcher borné ; payload métier non modifié.

### consumer_receipt

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| event_id | uuid | Non | outbox_event |
| consumer | text | Non | — |
| processed_at | timestamptz | Non | — |

Unicité : event_id,consumer. Receipt et effet métier dans la même transaction.

### idempotency_record

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Oui | tenant |
| principal_ref | text | Non | — |
| operation | text | Non | — |
| key | text | Non | — |
| request_hash | text | Non | — |
| state | text | Non | — |
| response | jsonb | Oui | — |
| expires_at | timestamptz | Non | — |

Unicité : tenant_id,principal_ref,operation,key. Unicité NULLS NOT DISTINCT pour scope global ; références sources plus durables.

### audit_event

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Oui | tenant |
| actor_ref | text | Non | — |
| action | text | Non | — |
| resource_type | text | Non | — |
| resource_id | uuid | Non | — |
| outcome | text | Non | — |
| request_id | uuid | Non | — |
| occurred_at | timestamptz | Non | — |
| details | jsonb | Non | — |

Unicité : PK ; autres index dans migration détaillée. Append-only, valeurs masquées ; global seulement identité/administration plateforme.

### export_job

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Oui | tenant |
| customer_id | uuid | Oui | customer |
| requester_ref | text | Non | — |
| scope | jsonb | Non | — |
| status | text | Non | — |
| object_ref | text | Oui | — |
| expires_at | timestamptz | Oui | — |

Unicité : PK ; autres index dans migration détaillée. Exactly one scope tenant or self ; droits revérifiés au téléchargement.

### erasure_request

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| customer_id | uuid | Non | customer |
| requested_at | timestamptz | Non | — |
| verified_at | timestamptz | Oui | — |
| status | text | Non | — |
| completed_at | timestamptz | Oui | — |

Unicité : PK ; autres index dans migration détaillée. Identifiant opaque conservé selon politique validée, journal de purge pour restore.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407949
