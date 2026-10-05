CREATE TABLE worker_observation (
  instance_id uuid PRIMARY KEY,
  sequence bigint NOT NULL CHECK(sequence > 0),
  observed_at timestamptz NOT NULL,
  status text NOT NULL CHECK(status IN ('RUNNING','FAILED')),
  failed_component text,
  failure_code text,
  component_metrics jsonb NOT NULL,
  CHECK((status='RUNNING' AND failed_component IS NULL AND failure_code IS NULL)
    OR (status='FAILED' AND failed_component IS NOT NULL AND failure_code IS NOT NULL))
);
CREATE INDEX worker_observation_recency ON worker_observation(observed_at DESC);
REVOKE ALL ON worker_observation FROM PUBLIC,fideleo_app,fideleo_worker;

CREATE FUNCTION fideleo_record_worker_observation(
  input_instance uuid,
  input_sequence bigint,
  input_status text,
  input_failed_component text,
  input_failure_code text,
  input_metrics jsonb
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  changed integer;
  stamp timestamptz := statement_timestamp();
BEGIN
  IF input_instance IS NULL OR input_sequence IS NULL OR input_sequence < 1
    OR input_status NOT IN ('RUNNING','FAILED')
    OR jsonb_typeof(input_metrics) <> 'object'
    OR (SELECT count(*) FROM jsonb_object_keys(input_metrics)) <> 7
    OR NOT input_metrics ?& ARRAY[
      'outbox','loyalty_expiration','redemption_expiration','pos_inbox',
      'tier_reevaluation','crm_exports','campaign_preparation'
    ]
    OR EXISTS (
      SELECT 1 FROM jsonb_each(input_metrics) metric
      WHERE jsonb_typeof(metric.value) <> 'object'
        OR (SELECT count(*) FROM jsonb_object_keys(metric.value)) <> 2
        OR NOT metric.value ?& ARRAY['durationMs','processed']
        OR jsonb_typeof(metric.value->'durationMs') <> 'number'
        OR jsonb_typeof(metric.value->'processed') <> 'number'
        OR metric.value->>'durationMs' !~ '^[0-9]+$'
        OR metric.value->>'processed' !~ '^[0-9]+$'
        OR (metric.value->>'durationMs')::numeric > 86400000
        OR (metric.value->>'processed')::numeric > 1000000
    )
  THEN RAISE EXCEPTION 'Invalid worker observation.' USING ERRCODE='P6501'; END IF;

  IF (input_status='RUNNING' AND (input_failed_component IS NOT NULL OR input_failure_code IS NOT NULL))
    OR (input_status='FAILED' AND (
      input_failed_component IS NULL
      OR NOT input_metrics ? input_failed_component
      OR input_failure_code IS DISTINCT FROM upper(input_failed_component)||'_FAILED'
    ))
  THEN RAISE EXCEPTION 'Invalid worker failure.' USING ERRCODE='P6501'; END IF;

  INSERT INTO public.worker_observation(
    instance_id,sequence,observed_at,status,failed_component,failure_code,component_metrics
  ) VALUES(
    input_instance,input_sequence,stamp,input_status,
    input_failed_component,input_failure_code,input_metrics
  )
  ON CONFLICT(instance_id) DO UPDATE SET
    sequence=EXCLUDED.sequence,
    observed_at=EXCLUDED.observed_at,
    status=EXCLUDED.status,
    failed_component=EXCLUDED.failed_component,
    failure_code=EXCLUDED.failure_code,
    component_metrics=EXCLUDED.component_metrics
  WHERE worker_observation.sequence < EXCLUDED.sequence;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END $$;
REVOKE ALL ON FUNCTION fideleo_record_worker_observation(uuid,bigint,text,text,text,jsonb)
  FROM PUBLIC,fideleo_app;
GRANT EXECUTE ON FUNCTION fideleo_record_worker_observation(uuid,bigint,text,text,text,jsonb)
  TO fideleo_worker;

CREATE FUNCTION fideleo_worker_operational_health(input_max_age_ms integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  stamp timestamptz := statement_timestamp();
  selected public.worker_observation;
  state text;
  code text;
BEGIN
  IF input_max_age_ms IS NULL OR input_max_age_ms NOT BETWEEN 1000 AND 3600000
  THEN RAISE EXCEPTION 'Invalid worker health window.' USING ERRCODE='P6501'; END IF;

  SELECT * INTO selected FROM public.worker_observation
    WHERE status='FAILED' AND observed_at >= stamp-(input_max_age_ms*interval '1 millisecond')
    ORDER BY observed_at DESC,instance_id LIMIT 1;
  IF FOUND THEN
    state := 'degraded';
    code := 'WORKER_COMPONENT_FAILED';
  ELSE
    SELECT * INTO selected FROM public.worker_observation
      WHERE status='RUNNING' AND observed_at >= stamp-(input_max_age_ms*interval '1 millisecond')
      ORDER BY observed_at DESC,instance_id LIMIT 1;
    IF FOUND THEN
      state := 'ok';
      code := 'WORKER_OK';
    ELSE
      SELECT * INTO selected FROM public.worker_observation
        ORDER BY observed_at DESC,instance_id LIMIT 1;
      IF FOUND THEN
        state := 'stalled';
        code := 'WORKER_HEARTBEAT_STALE';
      ELSE
        RETURN jsonb_build_object(
          'status','unknown','code','WORKER_HEARTBEAT_MISSING','observedAt',NULL,
          'ageMs',NULL,'failedComponent',NULL,'failureCode',NULL,'components',NULL,
          'runbookRef','OPS-WORKER-STALLED'
        );
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'status',state,
    'code',code,
    'observedAt',to_char(selected.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'ageMs',floor(greatest(0,extract(epoch FROM stamp-selected.observed_at)*1000))::bigint,
    'failedComponent',CASE WHEN state='degraded' THEN selected.failed_component ELSE NULL END,
    'failureCode',CASE WHEN state='degraded' THEN selected.failure_code ELSE NULL END,
    'components',selected.component_metrics,
    'runbookRef','OPS-WORKER-STALLED'
  );
END $$;
REVOKE ALL ON FUNCTION fideleo_worker_operational_health(integer) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_worker_operational_health(integer) TO fideleo_app;
