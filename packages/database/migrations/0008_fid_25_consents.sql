CREATE TABLE consent_decision (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('EMAIL')),
  decision text NOT NULL CHECK (decision IN ('GRANTED', 'DENIED')),
  policy_version text NOT NULL CHECK (
    char_length(policy_version) BETWEEN 1 AND 100
    AND policy_version = btrim(policy_version)
  ),
  policy_text text NOT NULL CHECK (
    char_length(policy_text) BETWEEN 1 AND 10000
    AND policy_text = btrim(policy_text)
  ),
  collection_source text NOT NULL CHECK (collection_source IN ('CUSTOMER_APP')),
  decision_sequence bigint NOT NULL CHECK (decision_sequence > 0),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT consent_decision_membership_fk
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES membership(tenant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT consent_decision_sequence_key
    UNIQUE (tenant_id, membership_id, channel, decision_sequence)
);

CREATE INDEX consent_decision_current_idx
  ON consent_decision (tenant_id, membership_id, channel, decision_sequence DESC);

ALTER TABLE consent_decision ENABLE ROW LEVEL SECURITY;
ALTER TABLE consent_decision FORCE ROW LEVEL SECURITY;

CREATE POLICY consent_decision_customer_select_policy ON consent_decision
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM membership
      WHERE membership.tenant_id = consent_decision.tenant_id
        AND membership.id = consent_decision.membership_id
        AND membership.customer_id = fideleo_current_customer_id()
    )
  );

CREATE POLICY consent_decision_tenant_select_policy ON consent_decision
  FOR SELECT
  USING (
    fideleo_current_customer_id() IS NULL
    AND tenant_id = fideleo_current_tenant_id()
  );

CREATE POLICY consent_decision_customer_insert_policy ON consent_decision
  FOR INSERT
  WITH CHECK (
    collection_source = 'CUSTOMER_APP'
    AND EXISTS (
      SELECT 1
      FROM membership
      WHERE membership.tenant_id = consent_decision.tenant_id
        AND membership.id = consent_decision.membership_id
        AND membership.customer_id = fideleo_current_customer_id()
        AND membership.status <> 'CLOSED'
    )
  );

GRANT SELECT, INSERT ON consent_decision TO fideleo_app;
REVOKE UPDATE, DELETE, TRUNCATE ON consent_decision FROM fideleo_app;

ALTER ROLE fideleo_app NOSUPERUSER NOBYPASSRLS;
