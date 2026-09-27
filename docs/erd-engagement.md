# ERD — Engagement

## ERD du domaine
```mermaid
erDiagram
  direction TB
  tier_definition {
    uuid id PK
    uuid tenant_id FK
    uuid program_version_id FK
    int rank
    text name
    bigint threshold
    int window_days
    jsonb benefits
    timestamptz created_at
    timestamptz updated_at
  }
  tier_assignment {
    uuid id PK
    uuid tenant_id FK
    uuid membership_id FK
    uuid program_id FK
    uuid program_version_id FK
    uuid tier_definition_id FK
    timestamptz starts_at
    timestamptz ends_at "nullable"
    bigint qualifying_units
    timestamptz created_at
  }
  tier_reevaluation_state {
    uuid tenant_id PK,FK
    uuid membership_id PK,FK
    uuid program_id FK
    uuid program_version_id FK
    timestamptz next_reevaluation_at "nullable"
    timestamptz updated_at
  }
  tier_reevaluation_backfill {
    boolean singleton PK
    uuid after_tenant_id "nullable"
    uuid after_membership_id "nullable"
    boolean completed
    timestamptz updated_at
  }
  challenge {
    uuid id PK
    uuid tenant_id FK
    uuid program_version_id FK
    int version
    text name
    text metric
    bigint target
    timestamptz starts_at
    timestamptz ends_at
    uuid reward_version_id FK "nullable"
    bigint bonus_units
    text status
  }
  challenge_progress {
    uuid id PK
    uuid tenant_id FK
    uuid challenge_id FK
    uuid membership_id FK
    bigint progress
    timestamptz completed_at "nullable"
    bigint version
  }
  challenge_contribution {
    uuid id PK
    uuid tenant_id FK
    uuid progress_id FK
    uuid activity_id FK
    bigint quantity
    uuid reversal_id FK "nullable"
  }
  streak_rule {
    uuid id PK
    uuid tenant_id FK
    uuid program_version_id FK
    int version
    text period
    text timezone
    int target_periods
    bigint bonus_units
    text status
  }
  streak_period {
    uuid id PK
    uuid tenant_id FK
    uuid streak_rule_id FK
    uuid membership_id FK
    date period_start
    text status
  }
  streak_contribution {
    uuid id PK
    uuid tenant_id FK
    uuid streak_period_id FK
    uuid activity_id FK
    uuid reversal_id FK "nullable"
  }
  tenant ||--o{ tier_definition : "tenant_id"
  program_version ||--o{ tier_definition : "program_version_id"
  tenant ||--o{ tier_assignment : "tenant_id"
  membership ||--o{ tier_assignment : "membership_id"
  loyalty_program ||--o{ tier_assignment : "program_id"
  program_version ||--o{ tier_assignment : "program_version_id"
  tier_definition ||--o{ tier_assignment : "tier_definition_id"
  tenant ||--o{ tier_reevaluation_state : "tenant_id"
  membership ||--o| tier_reevaluation_state : "membership_id"
  loyalty_program ||--o{ tier_reevaluation_state : "program_id"
  program_version ||--o{ tier_reevaluation_state : "program_version_id"
  tenant ||--o{ challenge : "tenant_id"
  program_version ||--o{ challenge : "program_version_id"
  reward_version |o--o{ challenge : "reward_version_id"
  tenant ||--o{ challenge_progress : "tenant_id"
  challenge ||--o{ challenge_progress : "challenge_id"
  membership ||--o{ challenge_progress : "membership_id"
  tenant ||--o{ challenge_contribution : "tenant_id"
  challenge_progress ||--o{ challenge_contribution : "progress_id"
  activity ||--o{ challenge_contribution : "activity_id"
  activity_reversal |o--o{ challenge_contribution : "reversal_id"
  tenant ||--o{ streak_rule : "tenant_id"
  program_version ||--o{ streak_rule : "program_version_id"
  tenant ||--o{ streak_period : "tenant_id"
  streak_rule ||--o{ streak_period : "streak_rule_id"
  membership ||--o{ streak_period : "membership_id"
  tenant ||--o{ streak_contribution : "tenant_id"
  streak_period ||--o{ streak_contribution : "streak_period_id"
  activity ||--o{ streak_contribution : "activity_id"
  activity_reversal |o--o{ streak_contribution : "reversal_id"
```

## Dictionnaire

### tier_definition

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| program_version_id | uuid | Non | program_version |
| rank | int | Non | — |
| name | text | Non | — |
| threshold | bigint | Non | — |
| window_days | int | Non | — |
| benefits | jsonb | Non | — |
| created_at | timestamptz | Non | — |
| updated_at | timestamptz | Non | — |

Unicité : tenant_id,program_version_id,rank. Seuils strictement croissants à publication. Le JSONB
V1 accepte uniquement `rewardGrants[]` avec RewardVersion et échéance optionnelle.

### tier_assignment

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| membership_id | uuid | Non | membership |
| program_id | uuid | Non | loyalty_program |
| program_version_id | uuid | Non | program_version |
| tier_definition_id | uuid | Non | tier_definition |
| starts_at | timestamptz | Non | — |
| ends_at | timestamptz | Oui | — |
| qualifying_units | bigint | Non | — |
| created_at | timestamptz | Non | — |

Unicité active : un seul `ends_at IS NULL` par tenant, Membership et programme. Les colonnes
`program_id` et `program_version_id` sont l'écart technique minimal au modèle préparatoire : elles
rendent la contrainte active et l'explication historique directes. L'historique fermé est conservé.

### tier_reevaluation_state

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| tenant_id | uuid | Non | tenant, PK |
| membership_id | uuid | Non | membership, PK |
| program_id | uuid | Non | loyalty_program |
| program_version_id | uuid | Non | program_version |
| next_reevaluation_at | timestamptz | Oui | — |
| updated_at | timestamptz | Non | — |

Projection technique sans PII. L'index partiel sur `next_reevaluation_at` alimente le poller borné.
`NULL` signifie que la Membership a été rapprochée et qu'aucune sortie de fenêtre future n'est due.

### tier_reevaluation_backfill

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| singleton | boolean | Non | PK |
| after_tenant_id | uuid | Oui | curseur opaque |
| after_membership_id | uuid | Oui | curseur opaque |
| completed | boolean | Non | — |
| updated_at | timestamptz | Non | — |

Curseur interne global sans donnée métier, utilisé par un seul worker à la fois pour amorcer les
Memberships historiques par lots. Toute nouvelle publication de ProgramVersion le réinitialise,
même sans définition de tier ; les Memberships avec assignment actif restent candidates afin de
fermer une projection devenue obsolète.

### challenge

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| program_version_id | uuid | Non | program_version |
| version | int | Non | — |
| name | text | Non | — |
| metric | text | Non | — |
| target | bigint | Non | — |
| starts_at | timestamptz | Non | — |
| ends_at | timestamptz | Non | — |
| reward_version_id | uuid | Oui | reward_version |
| bonus_units | bigint | Non | — |
| status | text | Non | — |

Unicité : PK ; autres index dans migration détaillée. Objectif daté sur visites/activité seulement ; version publiée immuable.

### challenge_progress

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| challenge_id | uuid | Non | challenge |
| membership_id | uuid | Non | membership |
| progress | bigint | Non | — |
| completed_at | timestamptz | Oui | — |
| version | bigint | Non | — |

Unicité : tenant_id,challenge_id,membership_id. Projection reconstruisible ; complétion compensable selon droits consommés.

### challenge_contribution

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| progress_id | uuid | Non | challenge_progress |
| activity_id | uuid | Non | activity |
| quantity | bigint | Non | — |
| reversal_id | uuid | Oui | activity_reversal |

Unicité : tenant_id,progress_id,activity_id,reversal_id. Deux indexes partiels distinguent contribution initiale et annulations ; bonus exclus.

### streak_rule

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| program_version_id | uuid | Non | program_version |
| version | int | Non | — |
| period | text | Non | — |
| timezone | text | Non | — |
| target_periods | int | Non | — |
| bonus_units | bigint | Non | — |
| status | text | Non | — |

Unicité : PK ; autres index dans migration détaillée. 

### streak_period

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| streak_rule_id | uuid | Non | streak_rule |
| membership_id | uuid | Non | membership |
| period_start | date | Non | — |
| status | text | Non | — |

Unicité : tenant_id,streak_rule_id,membership_id,period_start. 

### streak_contribution

| Champ | Type | Nullable | Référence |
|---|---|---|---|
| id | uuid | Non | PK |
| tenant_id | uuid | Non | tenant |
| streak_period_id | uuid | Non | streak_period |
| activity_id | uuid | Non | activity |
| reversal_id | uuid | Oui | activity_reversal |

Unicité : tenant_id,streak_period_id,activity_id,reversal_id. Indexes partiels avec NULL explicites comme challenge_contribution.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3277042
