CREATE OR REPLACE FUNCTION fideleo_consume_pos_ingress_quota(
  input_tenant_id uuid,
  input_connection_id uuid,
  input_received_at timestamptz,
  input_window_seconds integer,
  input_request_limit integer
)
RETURNS TABLE (outcome text, retry_after_seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  bucket_start timestamptz;
  updated_count integer;
  retry_seconds integer;
BEGIN
  IF public.fideleo_current_tenant_id() IS DISTINCT FROM input_tenant_id
    OR input_received_at IS NULL
    OR input_window_seconds NOT BETWEEN 1 AND 3600
    OR input_request_limit NOT BETWEEN 1 AND 10000
  THEN
    RAISE EXCEPTION 'POS ingress quota context is invalid.' USING ERRCODE = 'P5601';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.pos_connection connection
    JOIN public.tenant tenant ON tenant.id = connection.tenant_id
    WHERE connection.id = input_connection_id
      AND connection.tenant_id = input_tenant_id
      AND connection.status = 'ACTIVE'
      AND tenant.status = 'ACTIVE'
  ) THEN
    RETURN QUERY SELECT 'UNAUTHORIZED'::text, 0;
    RETURN;
  END IF;

  bucket_start := pg_catalog.to_timestamp(
    pg_catalog.floor(pg_catalog.date_part('epoch', input_received_at) / input_window_seconds)
      * input_window_seconds
  );

  DELETE FROM public.pos_ingress_rate_bucket bucket
  WHERE bucket.tenant_id = input_tenant_id
    AND bucket.connection_id = input_connection_id
    AND bucket.window_start
      + pg_catalog.make_interval(secs => bucket.window_seconds) <= bucket_start;

  INSERT INTO public.pos_ingress_rate_bucket (
    tenant_id, connection_id, window_start, window_seconds, request_count
  ) VALUES (
    input_tenant_id, input_connection_id, bucket_start, input_window_seconds, 1
  )
  ON CONFLICT (tenant_id, connection_id, window_start, window_seconds)
  DO UPDATE SET request_count = public.pos_ingress_rate_bucket.request_count + 1
  WHERE public.pos_ingress_rate_bucket.request_count < input_request_limit
  RETURNING request_count INTO updated_count;

  IF updated_count IS NULL THEN
    retry_seconds := greatest(
      1,
      pg_catalog.ceil(
        pg_catalog.date_part(
          'epoch',
          bucket_start
            + pg_catalog.make_interval(secs => input_window_seconds)
            - input_received_at
        )
      )::integer
    );
    RETURN QUERY SELECT 'RATE_LIMITED'::text, retry_seconds;
  ELSE
    RETURN QUERY SELECT 'ALLOWED'::text, 0;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION fideleo_consume_pos_ingress_quota(
  uuid, uuid, timestamptz, integer, integer
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION fideleo_consume_pos_ingress_quota(
  uuid, uuid, timestamptz, integer, integer
) TO fideleo_app;
