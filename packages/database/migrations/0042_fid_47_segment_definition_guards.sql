-- 0041 was already applied locally: add guards without changing its checksum.
CREATE FUNCTION fideleo_segment_definition_valid(value jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE rule jsonb; field text; fields text[]:='{}'; ids uuid[]; stamp_from timestamptz; stamp_to timestamptz;
BEGIN
  IF value IS NULL OR jsonb_typeof(value)<>'object' OR value->'version' IS DISTINCT FROM '1'::jsonb
    OR NOT value ? 'storeIds' OR jsonb_typeof(value->'rules') IS DISTINCT FROM 'array'
    OR (value-'version'-'storeIds'-'rules')<>'{}'::jsonb OR octet_length(value::text)>8192
  THEN RETURN false; END IF;
  IF value->'storeIds'<>'null'::jsonb THEN
    IF jsonb_typeof(value->'storeIds')<>'array' OR jsonb_array_length(value->'storeIds') NOT BETWEEN 1 AND 50
    THEN RETURN false; END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(value->'storeIds') x WHERE jsonb_typeof(x)<>'string') THEN RETURN false; END IF;
    ids:=ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(value->'storeIds') x);
    IF cardinality(ids)<>(SELECT count(DISTINCT x) FROM unnest(ids) x) THEN RETURN false; END IF;
  END IF;
  IF jsonb_array_length(value->'rules')>6 THEN RETURN false; END IF;
  FOR rule IN SELECT x FROM jsonb_array_elements(value->'rules') x LOOP
    field:=rule->>'field';
    IF jsonb_typeof(rule)<>'object' OR field IS NULL OR field=ANY(fields) THEN RETURN false; END IF;
    fields:=array_append(fields,field);
    CASE field
    WHEN 'status','consent' THEN
      IF rule-'field'-'values'<>'{}'::jsonb OR jsonb_typeof(rule->'values') IS DISTINCT FROM 'array'
        OR jsonb_array_length(rule->'values') NOT BETWEEN 1 AND 3 THEN RETURN false; END IF;
      IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(rule->'values') x WHERE x IS NULL OR
        CASE WHEN field='status' THEN x NOT IN ('ACTIVE','SUSPENDED','CLOSED') ELSE x NOT IN ('GRANTED','DENIED','UNSET') END)
      THEN RETURN false; END IF;
    WHEN 'joinedAt' THEN
      IF rule-'field'-'from'-'to'<>'{}'::jsonb OR jsonb_typeof(rule->'from') IS DISTINCT FROM 'string'
        OR jsonb_typeof(rule->'to') IS DISTINCT FROM 'string'
        OR rule->>'from' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$'
        OR rule->>'to' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$'
      THEN RETURN false; END IF;
      stamp_from:=(rule->>'from')::timestamptz; stamp_to:=(rule->>'to')::timestamptz;
      IF NOT isfinite(stamp_from) OR NOT isfinite(stamp_to) OR stamp_from>stamp_to THEN RETURN false; END IF;
    WHEN 'recency','frequency' THEN
      IF jsonb_typeof(rule->'days') IS DISTINCT FROM 'number' OR rule->>'days' !~ '^\d+$'
        OR (rule->>'days')::numeric NOT BETWEEN 1 AND 3650 THEN RETURN false; END IF;
      IF field='recency' THEN
        IF rule-'field'-'days'-'mode'<>'{}'::jsonb OR COALESCE(rule->>'mode','') NOT IN ('WITHIN','NOT_WITHIN') THEN RETURN false; END IF;
      ELSE
        IF rule-'field'-'days'-'min'-'max'<>'{}'::jsonb
          OR jsonb_typeof(rule->'min') IS DISTINCT FROM 'number' OR jsonb_typeof(rule->'max') IS DISTINCT FROM 'number'
          OR rule->>'min' !~ '^\d+$' OR rule->>'max' !~ '^\d+$'
          OR (rule->>'min')::numeric NOT BETWEEN 0 AND 1000000
          OR (rule->>'max')::numeric NOT BETWEEN (rule->>'min')::numeric AND 1000000 THEN RETURN false; END IF;
      END IF;
    WHEN 'tier' THEN
      IF rule-'field'-'tierDefinitionId'<>'{}'::jsonb OR NOT rule ? 'tierDefinitionId' THEN RETURN false; END IF;
      IF rule->'tierDefinitionId'<>'null'::jsonb THEN
        IF jsonb_typeof(rule->'tierDefinitionId')<>'string' THEN RETURN false; END IF;
        PERFORM (rule->>'tierDefinitionId')::uuid;
      END IF;
    ELSE RETURN false;
    END CASE;
  END LOOP;
  RETURN true;
EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format OR datetime_field_overflow OR numeric_value_out_of_range THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION fideleo_segment_definition_valid(jsonb) FROM PUBLIC,fideleo_worker;
GRANT EXECUTE ON FUNCTION fideleo_segment_definition_valid(jsonb) TO fideleo_app;
ALTER TABLE segment ADD CONSTRAINT segment_typed_definition CHECK(fideleo_segment_definition_valid(definition));
ALTER TABLE segment_revision ADD CONSTRAINT segment_revision_typed_definition CHECK(fideleo_segment_definition_valid(definition));
CREATE FUNCTION fideleo_segment_revision_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'Segment revision is immutable.' USING ERRCODE='42501'; END $$;
CREATE TRIGGER segment_revision_immutable BEFORE UPDATE OR DELETE ON segment_revision
  FOR EACH ROW EXECUTE FUNCTION fideleo_segment_revision_immutable();
