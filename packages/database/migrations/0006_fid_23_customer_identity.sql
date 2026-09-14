CREATE TABLE customer (
  id uuid PRIMARY KEY,
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 80),
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  verified_email text NOT NULL CHECK (
    char_length(verified_email) BETWEEN 3 AND 320
    AND verified_email = lower(verified_email)
  ),
  email_verified_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'CLOSED')),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  closed_at timestamptz,
  CONSTRAINT customer_provider_subject_key UNIQUE (provider, subject),
  CONSTRAINT customer_status_timestamps_check CHECK (
    (status = 'CLOSED' AND closed_at IS NOT NULL)
    OR (status = 'ACTIVE' AND closed_at IS NULL)
  ),
  CONSTRAINT customer_timestamps_check CHECK (
    updated_at >= created_at
    AND email_verified_at <= updated_at
    AND (closed_at IS NULL OR closed_at >= created_at)
  )
);

CREATE INDEX customer_verified_email_idx ON customer (verified_email);

GRANT SELECT, INSERT ON customer TO fideleo_app;
GRANT UPDATE (verified_email, email_verified_at, updated_at) ON customer TO fideleo_app;
REVOKE DELETE, TRUNCATE ON customer FROM fideleo_app;
