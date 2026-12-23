-- Migration: 0209_adm_bsrc_013_r3_atomic_candidate_overview_rpc.sql
-- Task ID: ADM-BSRC-013-R3
-- Description: Transactional atomic RPC for Candidate Company Overview, explicit Website deltas,
--              and Primary Contact updates with full concurrency protection across company and child rows.
-- Standards: DEPLOY-STD-001, CONCURRENT-DEV-001, DEV-SQL-MIGRATION-STD-001
-- Mode: Safe forward additive idempotent migration. Zero destructive DDL.

BEGIN;

CREATE OR REPLACE FUNCTION public.update_sourcing_company_overview_atomic(
  p_company_id UUID,
  p_company_fields JSONB DEFAULT '{}'::jsonb,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL,
  p_updated_by UUID DEFAULT NULL,
  p_website_ops JSONB DEFAULT NULL,
  p_primary_contact JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_company public.sourcing_companies%ROWTYPE;
  v_now TIMESTAMPTZ := now();
  v_expected_ws_ids UUID[];
  v_current_ws_ids UUID[];
  v_del_ids UUID[];
  v_del_count INT;
  v_upd_row JSONB;
  v_ins_row JSONB;
  v_ins_idx INT := 0;
  v_inserted_ws_id UUID;
  v_chosen_primary_ws_id UUID := NULL;
  v_primary_insert_idx INT := NULL;
  v_remaining_primary_count INT;
  v_oldest_ws_id UUID;
  v_ct_id UUID;
  v_ct_expected_id UUID;
  v_ct_expected_updated_at TIMESTAMPTZ;
  v_current_primary_ct public.sourcing_contacts%ROWTYPE;
  v_target_ct public.sourcing_contacts%ROWTYPE;
  v_ct_email TEXT;
  v_row_count INT;
BEGIN
  -- 1. Lock the parent sourcing_companies row for the duration of this transaction
  SELECT *
    INTO v_company
    FROM public.sourcing_companies
   WHERE id = p_company_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: 해당 후보 회사를 찾을 수 없습니다.' USING ERRCODE = 'P0002';
  END IF;

  -- 2. Optimistic concurrency check on sourcing_companies.updated_at
  IF p_expected_updated_at IS NOT NULL
     AND date_trunc('milliseconds', v_company.updated_at) <> date_trunc('milliseconds', p_expected_updated_at) THEN
    RAISE EXCEPTION 'CONCURRENT_EDIT_CONFLICT: 다른 관리자가 이 회사 정보를 먼저 수정했습니다. 최신 데이터를 불러온 후 다시 시도해 주세요.'
      USING ERRCODE = 'P0001';
  END IF;

  -- 3. Targeted update on sourcing_companies (ONLY fields explicitly present in p_company_fields)
  UPDATE public.sourcing_companies
     SET company_name_kr = CASE
           WHEN p_company_fields ? 'company_name_kr' THEN NULLIF(btrim(p_company_fields->>'company_name_kr'), '')
           ELSE company_name_kr
         END,
         company_name_en = CASE
           WHEN p_company_fields ? 'company_name_en' THEN NULLIF(btrim(p_company_fields->>'company_name_en'), '')
           ELSE company_name_en
         END,
         representative_name = CASE
           WHEN p_company_fields ? 'representative_name' THEN NULLIF(btrim(p_company_fields->>'representative_name'), '')
           ELSE representative_name
         END,
         business_registration_number = CASE
           WHEN p_company_fields ? 'business_registration_number' THEN NULLIF(btrim(p_company_fields->>'business_registration_number'), '')
           ELSE business_registration_number
         END,
         address_line1 = CASE
           WHEN p_company_fields ? 'address_line1' THEN NULLIF(btrim(p_company_fields->>'address_line1'), '')
           ELSE address_line1
         END,
         address_formatted_kr = CASE
           WHEN p_company_fields ? 'address_formatted_kr' THEN NULLIF(btrim(p_company_fields->>'address_formatted_kr'), '')
           ELSE address_formatted_kr
         END,
         company_phone = CASE
           WHEN p_company_fields ? 'company_phone' THEN NULLIF(btrim(p_company_fields->>'company_phone'), '')
           ELSE company_phone
         END,
         description_kr = CASE
           WHEN p_company_fields ? 'description_kr' THEN NULLIF(btrim(p_company_fields->>'description_kr'), '')
           ELSE description_kr
         END,
         description_en = CASE
           WHEN p_company_fields ? 'description_en' THEN NULLIF(btrim(p_company_fields->>'description_en'), '')
           ELSE description_en
         END,
         updated_by = COALESCE(p_updated_by, updated_by),
         updated_at = v_now
   WHERE id = p_company_id;

  -- 4. Explicit website delta operations (ONLY when p_website_ops is provided)
  IF p_website_ops IS NOT NULL AND p_website_ops <> 'null'::jsonb THEN
    -- Lock existing website rows for this company
    PERFORM 1
      FROM public.sourcing_websites
     WHERE company_id = p_company_id
       FOR UPDATE;

    -- Concurrency check: ensure no websites were added/deleted by another admin since form loaded
    IF p_website_ops ? 'expected_website_ids' AND jsonb_typeof(p_website_ops->'expected_website_ids') = 'array' THEN
      SELECT COALESCE(array_agg(val::uuid ORDER BY val::uuid), ARRAY[]::uuid[])
        INTO v_expected_ws_ids
        FROM jsonb_array_elements_text(p_website_ops->'expected_website_ids') AS val;

      SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::uuid[])
        INTO v_current_ws_ids
        FROM public.sourcing_websites
       WHERE company_id = p_company_id;

      IF v_current_ws_ids <> v_expected_ws_ids THEN
        RAISE EXCEPTION 'CONCURRENT_WEBSITE_CONFLICT: 다른 관리자가 웹사이트 목록을 먼저 변경했습니다. 최신 데이터를 불러온 후 다시 시도해 주세요.'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

    -- 4a. Explicit deletions ONLY (never inferred from omission)
    IF p_website_ops ? 'delete_ids' AND jsonb_typeof(p_website_ops->'delete_ids') = 'array' THEN
      SELECT COALESCE(array_agg(val::uuid), ARRAY[]::uuid[])
        INTO v_del_ids
        FROM jsonb_array_elements_text(p_website_ops->'delete_ids') AS val;

      IF array_length(v_del_ids, 1) IS NOT NULL THEN
        DELETE FROM public.sourcing_websites
         WHERE company_id = p_company_id
           AND id = ANY(v_del_ids);
        GET DIAGNOSTICS v_del_count = ROW_COUNT;

        IF v_del_count <> array_length(v_del_ids, 1) THEN
          RAISE EXCEPTION 'OWNERSHIP_VIOLATION: 삭제 요청된 웹사이트 중 소유권이 확인되지 않거나 이미 삭제된 항목이 있습니다.'
            USING ERRCODE = '42501';
        END IF;
      END IF;
    END IF;

    -- 4b. Explicit updates on modified existing websites ONLY
    IF p_website_ops ? 'update_rows' AND jsonb_typeof(p_website_ops->'update_rows') = 'array' THEN
      FOR v_upd_row IN SELECT value FROM jsonb_array_elements(p_website_ops->'update_rows')
      LOOP
        UPDATE public.sourcing_websites
           SET url = btrim(v_upd_row->>'url'),
               label = COALESCE(NULLIF(btrim(v_upd_row->>'label'), ''), label),
               is_primary = CASE
                 WHEN v_upd_row ? 'is_primary' THEN (v_upd_row->>'is_primary')::boolean
                 ELSE is_primary
               END
         WHERE id = (v_upd_row->>'id')::uuid
           AND company_id = p_company_id;
        GET DIAGNOSTICS v_row_count = ROW_COUNT;

        IF v_row_count <> 1 THEN
          RAISE EXCEPTION 'OWNERSHIP_VIOLATION: 수정 요청된 웹사이트의 소유권이 확인되지 않습니다: %', (v_upd_row->>'id')
            USING ERRCODE = '42501';
        END IF;
      END LOOP;
    END IF;

    -- 4c. Explicit inserts for newly added websites
    IF p_website_ops ? 'primary_website_id' AND NULLIF(btrim(p_website_ops->>'primary_website_id'), '') IS NOT NULL THEN
      v_chosen_primary_ws_id := (p_website_ops->>'primary_website_id')::uuid;
    END IF;

    IF p_website_ops ? 'primary_insert_index' AND p_website_ops->'primary_insert_index' <> 'null'::jsonb THEN
      v_primary_insert_idx := (p_website_ops->>'primary_insert_index')::int;
    END IF;

    IF p_website_ops ? 'insert_rows' AND jsonb_typeof(p_website_ops->'insert_rows') = 'array' THEN
      v_ins_idx := 0;
      FOR v_ins_row IN SELECT value FROM jsonb_array_elements(p_website_ops->'insert_rows')
      LOOP
        INSERT INTO public.sourcing_websites (company_id, url, label, is_primary, source)
        VALUES (
          p_company_id,
          btrim(v_ins_row->>'url'),
          COALESCE(NULLIF(btrim(v_ins_row->>'label'), ''), 'OFFICIAL'),
          COALESCE((v_ins_row->>'is_primary')::boolean, false),
          COALESCE(NULLIF(btrim(v_ins_row->>'source'), ''), 'MANUAL')
        )
        RETURNING id INTO v_inserted_ws_id;

        IF v_primary_insert_idx IS NOT NULL AND v_ins_idx = v_primary_insert_idx THEN
          v_chosen_primary_ws_id := v_inserted_ws_id;
        END IF;

        v_ins_idx := v_ins_idx + 1;
      END LOOP;
    END IF;

    -- 4d. Enforce single primary website invariant cleanly
    IF v_chosen_primary_ws_id IS NOT NULL THEN
      PERFORM 1
        FROM public.sourcing_websites
       WHERE id = v_chosen_primary_ws_id
         AND company_id = p_company_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'OWNERSHIP_VIOLATION: 대표 웹사이트로 지정된 항목이 이 회사에 속하지 않습니다.'
          USING ERRCODE = '42501';
      END IF;

      UPDATE public.sourcing_websites
         SET is_primary = (id = v_chosen_primary_ws_id)
       WHERE company_id = p_company_id;
    ELSE
      SELECT count(*)
        INTO v_remaining_primary_count
        FROM public.sourcing_websites
       WHERE company_id = p_company_id
         AND is_primary = true;

      IF v_remaining_primary_count = 0 THEN
        SELECT id
          INTO v_oldest_ws_id
          FROM public.sourcing_websites
         WHERE company_id = p_company_id
         ORDER BY created_at ASC, id ASC
         LIMIT 1;

        IF v_oldest_ws_id IS NOT NULL THEN
          UPDATE public.sourcing_websites
             SET is_primary = true
           WHERE id = v_oldest_ws_id;
        END IF;
      ELSIF v_remaining_primary_count > 1 THEN
        SELECT id
          INTO v_oldest_ws_id
          FROM public.sourcing_websites
         WHERE company_id = p_company_id
           AND is_primary = true
         ORDER BY created_at ASC, id ASC
         LIMIT 1;

        UPDATE public.sourcing_websites
           SET is_primary = (id = v_oldest_ws_id)
         WHERE company_id = p_company_id;
      END IF;
    END IF;
  END IF;

  -- 5. Atomic Primary Contact update or creation (ONLY when p_primary_contact is provided)
  IF p_primary_contact IS NOT NULL AND p_primary_contact <> 'null'::jsonb THEN
    v_ct_email := btrim(COALESCE(p_primary_contact->>'email', ''));
    IF v_ct_email = '' THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: 대표 담당자 이메일은 필수 항목입니다.' USING ERRCODE = '22023';
    END IF;

    -- Lock all contacts for this company to serialize primary contact transitions
    PERFORM 1
      FROM public.sourcing_contacts
     WHERE company_id = p_company_id
       FOR UPDATE;

    -- Concurrency check on primary contact
    v_ct_expected_id := NULLIF(btrim(COALESCE(p_primary_contact->>'expected_contact_id', '')), '')::uuid;
    v_ct_expected_updated_at := NULLIF(btrim(COALESCE(p_primary_contact->>'expected_contact_updated_at', '')), '')::timestamptz;

    SELECT *
      INTO v_current_primary_ct
      FROM public.sourcing_contacts
     WHERE company_id = p_company_id
       AND is_primary = true
     ORDER BY display_order ASC, created_at ASC
     LIMIT 1;

    IF p_primary_contact ? 'expected_contact_id' THEN
      IF (v_ct_expected_id IS NULL AND v_current_primary_ct.id IS NOT NULL)
         OR (v_ct_expected_id IS NOT NULL AND v_current_primary_ct.id IS DISTINCT FROM v_ct_expected_id) THEN
        RAISE EXCEPTION 'CONCURRENT_CONTACT_CONFLICT: 다른 관리자가 대표 담당자를 먼저 변경했습니다. 최신 데이터를 불러온 후 다시 시도해 주세요.'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF v_ct_expected_updated_at IS NOT NULL AND v_current_primary_ct.id IS NOT NULL THEN
      IF date_trunc('milliseconds', v_current_primary_ct.updated_at) <> date_trunc('milliseconds', v_ct_expected_updated_at) THEN
        RAISE EXCEPTION 'CONCURRENT_CONTACT_CONFLICT: 다른 관리자가 대표 담당자 정보를 먼저 수정했습니다. 최신 데이터를 불러온 후 다시 시도해 주세요.'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_ct_id := NULLIF(btrim(COALESCE(p_primary_contact->>'id', '')), '')::uuid;

    IF v_ct_id IS NOT NULL THEN
      SELECT *
        INTO v_target_ct
        FROM public.sourcing_contacts
       WHERE id = v_ct_id
         AND company_id = p_company_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'OWNERSHIP_VIOLATION: 수정 요청된 담당자의 소유권이 확인되지 않습니다.'
          USING ERRCODE = '42501';
      END IF;

      -- Demote any other primary contacts (inside same transaction; rolled back on any error)
      UPDATE public.sourcing_contacts
         SET is_primary = false,
             updated_at = v_now
       WHERE company_id = p_company_id
         AND id <> v_ct_id
         AND is_primary = true;

      UPDATE public.sourcing_contacts
         SET name = NULLIF(btrim(COALESCE(p_primary_contact->>'name', '')), ''),
             department = NULLIF(btrim(COALESCE(p_primary_contact->>'department', '')), ''),
             job_title = NULLIF(btrim(COALESCE(p_primary_contact->>'job_title', '')), ''),
             email = v_ct_email,
             phone = NULLIF(btrim(COALESCE(p_primary_contact->>'phone', '')), ''),
             is_primary = true,
             updated_at = v_now
       WHERE id = v_ct_id
         AND company_id = p_company_id;
    ELSE
      -- Demote existing primary contacts without deleting them (inside same transaction)
      UPDATE public.sourcing_contacts
         SET is_primary = false,
             updated_at = v_now
       WHERE company_id = p_company_id
         AND is_primary = true;

      INSERT INTO public.sourcing_contacts (
        company_id,
        name,
        department,
        job_title,
        email,
        phone,
        is_primary,
        source,
        display_order,
        created_at,
        updated_at
      )
      VALUES (
        p_company_id,
        NULLIF(btrim(COALESCE(p_primary_contact->>'name', '')), ''),
        NULLIF(btrim(COALESCE(p_primary_contact->>'department', '')), ''),
        NULLIF(btrim(COALESCE(p_primary_contact->>'job_title', '')), ''),
        v_ct_email,
        NULLIF(btrim(COALESCE(p_primary_contact->>'phone', '')), ''),
        true,
        'MANUAL',
        0,
        v_now,
        v_now
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'company_id', p_company_id,
    'updated_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_sourcing_company_overview_atomic(UUID, JSONB, TIMESTAMPTZ, UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.update_sourcing_company_overview_atomic(UUID, JSONB, TIMESTAMPTZ, UUID, JSONB, JSONB)
  TO service_role;

COMMENT ON FUNCTION public.update_sourcing_company_overview_atomic(UUID, JSONB, TIMESTAMPTZ, UUID, JSONB, JSONB)
  IS 'ADM-BSRC-013-R3: Atomic transactional update for sourcing_companies overview, explicit website deltas, and primary contact with full concurrency checks.';

COMMIT;
