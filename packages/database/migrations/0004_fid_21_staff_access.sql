CREATE TABLE staff_user (
  id uuid PRIMARY KEY,
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 80),
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 160),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'REVOKED')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CONSTRAINT staff_user_provider_subject_key UNIQUE (provider, subject),
  CONSTRAINT staff_user_timestamps_check CHECK (updated_at >= created_at)
);

CREATE TABLE staff_membership (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE RESTRICT,
  staff_user_id uuid NOT NULL REFERENCES staff_user(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'CASHIER', 'MARKETING', 'ANALYST')),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED', 'REVOKED')),
  all_stores boolean NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT staff_membership_tenant_user_key UNIQUE (tenant_id, staff_user_id),
  CONSTRAINT staff_membership_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT staff_membership_role_scope_check CHECK (
    (role <> 'OWNER' OR all_stores)
    AND (role NOT IN ('CASHIER', 'ANALYST') OR NOT all_stores)
  ),
  CONSTRAINT staff_membership_status_timestamps_check CHECK (
    (status = 'REVOKED' AND revoked_at IS NOT NULL)
    OR (status IN ('ACTIVE', 'SUSPENDED') AND revoked_at IS NULL)
  ),
  CONSTRAINT staff_membership_timestamps_check CHECK (
    updated_at >= created_at AND (revoked_at IS NULL OR revoked_at >= created_at)
  )
);

CREATE TABLE staff_store_scope (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  store_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT staff_store_scope_membership_fkey
    FOREIGN KEY (tenant_id, staff_membership_id)
    REFERENCES staff_membership(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT staff_store_scope_store_fkey
    FOREIGN KEY (tenant_id, store_id)
    REFERENCES store(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT staff_store_scope_tenant_membership_store_key
    UNIQUE (tenant_id, staff_membership_id, store_id)
);

CREATE INDEX staff_membership_user_status_idx
  ON staff_membership (staff_user_id, status, tenant_id);
CREATE INDEX staff_store_scope_membership_idx
  ON staff_store_scope (tenant_id, staff_membership_id, store_id);

GRANT SELECT, INSERT ON staff_user TO fideleo_app;
GRANT UPDATE (display_name, status, updated_at) ON staff_user TO fideleo_app;
REVOKE DELETE, TRUNCATE ON staff_user FROM fideleo_app;

GRANT SELECT, INSERT ON staff_membership TO fideleo_app;
GRANT UPDATE (role, status, all_stores, updated_at, revoked_at) ON staff_membership TO fideleo_app;
REVOKE DELETE, TRUNCATE ON staff_membership FROM fideleo_app;

GRANT SELECT, INSERT, DELETE ON staff_store_scope TO fideleo_app;
REVOKE UPDATE, TRUNCATE ON staff_store_scope FROM fideleo_app;
