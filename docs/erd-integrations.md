# ERD — Integrations

## ERD du domaine
```mermaid
erDiagram
  direction TB
  pos_connection {
    uuid id PK
    uuid tenant_id FK
    text provider_key
    text name
    text primary_secret_ref
    text secondary_secret_ref "nullable"
    timestamptz secondary_secret_valid_until "nullable"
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
    jsonb event_payload
    timestamptz received_at
    text status
    timestamptz quarantined_at "nullable"
    text quarantine_reason "nullable"
  }
  pos_inbox_conflict {
    uuid id PK
    uuid tenant_id FK
    uuid inbox_id FK
    text conflicting_payload_hash
    timestamptz observed_at
    text reason
  }
  pos_ingress_rate_bucket {
    uuid tenant_id PK,FK
    uuid connection_id PK,FK
    timestamptz window_start PK
    int window_seconds PK
    int request_count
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
  pos_inbox ||--o{ pos_inbox_conflict : "inbox_id"
  pos_connection ||--o{ pos_ingress_rate_bucket : "connection_id"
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
| provider_key | text | Non | — |
| name | text | Non | — |
| primary_secret_ref | text | Non | — |
| secondary_secret_ref | text | Oui | — |
| secondary_secret_valid_until | timestamptz | Oui | — |
| status | text | Non | — |

Unicité : tenant_id,provider_key,name. Secrets en coffre ; aucune valeur secrète persistée ici.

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
| event_payload | jsonb | Non | — |
| received_at | timestamptz | Non | — |
| status | text | Non | — |
| quarantined_at | timestamptz | Oui | — |
| quarantine_reason | text | Oui | — |

Unicité : tenant_id,connection_id,external_event_id. Même ID/corps différent en quarantaine ; source reste unique après purge brute.

`event_payload` est le contrat FID-55 validé et normalisé. Le hash porte sur les octets bruts; le
raw body, les headers et le HMAC ne sont pas stockés. `pos_inbox_conflict` conserve chaque hash
conflictuel distinct sans écraser la preuve canonique. `pos_ingress_rate_bucket` protège le débit
technique multi-instance; ses fenêtres terminées sont supprimées opportunément pour la connexion
courante lors de la consommation suivante. Aucun de ces objets ne crée une Activity avant FID-57.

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

FID-57 implémente la structure suivante :

```text
pos_connection 1──* pos_store_mapping *──1 store
       │         └─* pos_member_mapping *──1 membership
       └──* pos_inbox 1──* pos_reconciliation_case
                    └──0..1 pos_sale_activity_link *──1 activity 1──* activity_reversal
```

`pos_inbox` est réclamée par lease et conserve les résultats Activity/Adjustment. Un remap ne
réécrit jamais ces liens historiques.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407939
