# ERD — Identity

## ERD du domaine
```mermaid
erDiagram
  direction TB
  customer {
    uuid id PK
    text display_name "nullable"
    text locale
    text status
    timestamptz created_at
    timestamptz anonymized_at "nullable"
  }
  customer_identity {
    uuid id PK
    uuid customer_id FK
    text provider
    text subject
    timestamptz verified_at "nullable"
  }
  customer_contact {
    uuid id PK
    uuid customer_id FK
    text kind
    bytea encrypted_value
    bytea lookup_hmac
    timestamptz verified_at "nullable"
  }
  customer_session {
    uuid id PK
    uuid customer_id FK
    bytea refresh_hash
    timestamptz expires_at
    timestamptz revoked_at "nullable"
  }
  qr_token {
    uuid id PK
    uuid customer_id FK
    bytea token_hash
    timestamptz expires_at
    timestamptz revoked_at "nullable"
  }
  customer ||--o{ customer_identity : "customer_id"
  customer ||--o{ customer_contact : "customer_id"
  customer ||--o{ customer_session : "customer_id"
  customer ||--o{ qr_token : "customer_id"
```

## Dictionnaire

### customer

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| display_name | text | Oui | — |
| locale | text | Non | — |
| status | text | Non | — |
| created_at | timestamptz | Non | — |
| anonymized_at | timestamptz | Oui | — |

Unicité : PK ; autres index dans migration détaillée. 

### customer_identity

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| customer_id | uuid | Non | customer |
| provider | text | Non | — |
| subject | text | Non | — |
| verified_at | timestamptz | Oui | — |

Unicité : provider,subject. Identifiant fournisseur ; aucune gestion de mot de passe maison.

### customer_contact

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| customer_id | uuid | Non | customer |
| kind | text | Non | — |
| encrypted_value | bytea | Non | — |
| lookup_hmac | bytea | Non | — |
| verified_at | timestamptz | Oui | — |

Unicité : kind,lookup_hmac. Unicité des contacts actifs vérifiés via index partiel ; suppression cryptographique possible.

### customer_session

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| customer_id | uuid | Non | customer |
| refresh_hash | bytea | Non | — |
| expires_at | timestamptz | Non | — |
| revoked_at | timestamptz | Oui | — |

Unicité : PK ; autres index dans migration détaillée. 

### qr_token

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| customer_id | uuid | Non | customer |
| token_hash | bytea | Non | — |
| expires_at | timestamptz | Non | — |
| revoked_at | timestamptz | Oui | — |

Unicité : token_hash. TTL court ; résolution et commande séparées.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3538961
