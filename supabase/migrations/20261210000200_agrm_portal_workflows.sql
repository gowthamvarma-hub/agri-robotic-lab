-- AGRM transactional attendance, assignment allocation, and equipment actions.
BEGIN;

CREATE FUNCTION public.agrm_save_attendance(p_date date, p_records jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
    v_count integer;
BEGIN
    IF NOT agrm_portal_private.is_faculty() THEN
        RAISE EXCEPTION 'Faculty access required' USING ERRCODE = '42501';
    END IF;
    IF p_date IS NULL OR NOT isfinite(p_date) OR p_date > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
        RAISE EXCEPTION 'Enter an attendance date on or before today';
    END IF;
    IF jsonb_typeof(p_records) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Attendance records must be an array';
    END IF;
    IF jsonb_array_length(p_records) = 0 THEN
        RAISE EXCEPTION 'Provide at least one attendance record';
    END IF;

    IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_records) AS r(scholar_id uuid, present boolean)
        LEFT JOIN public.agrm_scholars AS s ON s.id = r.scholar_id AND s.active AND s.auth_user_id IS NOT NULL
        WHERE s.id IS NULL OR r.present IS NULL
    ) THEN
        RAISE EXCEPTION 'Each record must name an active scholar and a present/absent value';
    END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_records) AS r(scholar_id uuid, present boolean)
        GROUP BY r.scholar_id HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'Include each scholar only once';
    END IF;

    INSERT INTO public.agrm_attendance (scholar_id, attendance_date, present, recorded_by, recorded_at)
    SELECT r.scholar_id, p_date, r.present, auth.uid(), clock_timestamp()
    FROM jsonb_to_recordset(p_records) AS r(scholar_id uuid, present boolean)
    ORDER BY r.scholar_id
    ON CONFLICT (scholar_id, attendance_date) DO UPDATE
        SET present = EXCLUDED.present, recorded_by = EXCLUDED.recorded_by, recorded_at = EXCLUDED.recorded_at;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

CREATE FUNCTION public.agrm_create_assignment(
    p_title text, p_instructions text, p_due_on date, p_scholar_ids uuid[]
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
    v_assignment_id uuid;
BEGIN
    IF NOT agrm_portal_private.is_faculty() THEN
        RAISE EXCEPTION 'Faculty access required' USING ERRCODE = '42501';
    END IF;
    IF nullif(btrim(p_title), '') IS NULL OR nullif(btrim(p_instructions), '') IS NULL THEN
        RAISE EXCEPTION 'Enter an assignment title and instructions';
    END IF;
    IF p_due_on IS NULL OR NOT isfinite(p_due_on) OR p_due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
        RAISE EXCEPTION 'The assignment due date must be today or later';
    END IF;
    IF coalesce(cardinality(p_scholar_ids), 0) = 0 OR EXISTS (
        SELECT 1 FROM unnest(p_scholar_ids) AS recipient(id)
        LEFT JOIN public.agrm_scholars AS s ON s.id = recipient.id AND s.active AND s.auth_user_id IS NOT NULL
        WHERE s.id IS NULL
    ) THEN
        RAISE EXCEPTION 'Select one or more active scholars';
    END IF;

    INSERT INTO public.agrm_assignments (title, instructions, due_on, created_by)
    VALUES (btrim(p_title), btrim(p_instructions), p_due_on, auth.uid())
    RETURNING id INTO v_assignment_id;

    INSERT INTO public.agrm_assignment_recipients (assignment_id, scholar_id)
    SELECT DISTINCT v_assignment_id, recipient.id FROM unnest(p_scholar_ids) AS recipient(id);
    RETURN v_assignment_id;
END;
$$;

-- Scholars can see the item's availability and expected return without reading other borrowers' loans.
CREATE FUNCTION public.agrm_equipment_availability()
RETURNS TABLE (equipment_id uuid, availability text, expected_available_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT e.id,
        CASE
            WHEN l.status = 'issued' THEN 'issued'
            WHEN l.status = 'approved' THEN 'reserved'
            WHEN e.condition = 'under_repair' THEN 'unavailable'
            ELSE 'available'
        END,
        coalesce(l.expected_return_on, e.expected_available_on)
    FROM public.agrm_equipment AS e
    LEFT JOIN public.agrm_loans AS l ON l.equipment_id = e.id AND l.status IN ('approved', 'issued')
    WHERE e.archived_at IS NULL
      AND (agrm_portal_private.is_faculty() OR agrm_portal_private.scholar_id() IS NOT NULL);
$$;

CREATE FUNCTION agrm_portal_private.guard_equipment_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    IF NEW.archived_at IS DISTINCT FROM OLD.archived_at AND EXISTS (
        SELECT 1 FROM public.agrm_loans AS l
        WHERE l.equipment_id = OLD.id AND l.status IN ('pending', 'approved', 'issued')
    ) THEN
        RAISE EXCEPTION 'Resolve pending requests and returns before removing this item';
    END IF;
    IF NEW.condition IS DISTINCT FROM OLD.condition AND EXISTS (
        SELECT 1 FROM public.agrm_loans AS l
        WHERE l.equipment_id = OLD.id AND l.status IN ('approved', 'issued')
    ) THEN
        RAISE EXCEPTION 'Resolve the reservation or record the return before changing condition';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION agrm_portal_private.guard_equipment_change() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER agrm_guard_equipment_change BEFORE UPDATE OF condition, archived_at
    ON public.agrm_equipment FOR EACH ROW EXECUTE FUNCTION agrm_portal_private.guard_equipment_change();

CREATE FUNCTION public.agrm_archive_equipment(p_equipment_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    IF NOT agrm_portal_private.is_faculty() THEN
        RAISE EXCEPTION 'Faculty access required' USING ERRCODE = '42501';
    END IF;
    UPDATE public.agrm_equipment SET archived_at = clock_timestamp()
    WHERE id = p_equipment_id AND archived_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Equipment is not in the active catalog';
    END IF;
END;
$$;

CREATE FUNCTION public.agrm_request_loan(p_equipment_id uuid, p_expected_return_on date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
    v_scholar_id uuid := agrm_portal_private.scholar_id();
    v_item public.agrm_equipment%ROWTYPE;
    v_loan_id uuid;
    v_now timestamptz;
BEGIN
    IF v_scholar_id IS NULL THEN
        RAISE EXCEPTION 'Active scholar access required' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_item FROM public.agrm_equipment WHERE id = p_equipment_id FOR UPDATE;
    IF NOT FOUND OR v_item.archived_at IS NOT NULL OR v_item.condition <> 'good' THEN
        RAISE EXCEPTION 'Equipment is unavailable';
    END IF;
    v_now := clock_timestamp();
    IF p_expected_return_on IS NULL OR NOT isfinite(p_expected_return_on)
        OR p_expected_return_on < (v_now AT TIME ZONE 'Asia/Kolkata')::date THEN
        RAISE EXCEPTION 'Expected return date must be today or later';
    END IF;
    IF EXISTS (SELECT 1 FROM public.agrm_loans WHERE equipment_id = p_equipment_id AND status IN ('approved', 'issued')) THEN
        RAISE EXCEPTION 'Equipment is already reserved or issued';
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.agrm_loans
        WHERE equipment_id = p_equipment_id AND scholar_id = v_scholar_id AND status = 'pending'
    ) THEN
        RAISE EXCEPTION 'You already have a pending request for this item';
    END IF;

    INSERT INTO public.agrm_loans (equipment_id, equipment_name, scholar_id, requested_at, expected_return_on)
    VALUES (p_equipment_id, v_item.name, v_scholar_id, v_now, p_expected_return_on)
    RETURNING id INTO v_loan_id;
    RETURN v_loan_id;
END;
$$;

CREATE FUNCTION public.agrm_change_loan(
    p_loan_id uuid, p_action text, p_expected_return_on date DEFAULT NULL,
    p_return_condition text DEFAULT NULL, p_expected_available_on date DEFAULT NULL
)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
    v_equipment_id uuid;
    v_item public.agrm_equipment%ROWTYPE;
    v_loan public.agrm_loans%ROWTYPE;
    v_now timestamptz;
    v_today date;
    v_due date;
    v_status text;
BEGIN
    IF NOT agrm_portal_private.is_faculty() THEN
        RAISE EXCEPTION 'Faculty access required' USING ERRCODE = '42501';
    END IF;
    SELECT equipment_id INTO v_equipment_id FROM public.agrm_loans WHERE id = p_loan_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Loan request not found';
    END IF;

    -- All availability-changing operations acquire the equipment lock first.
    SELECT * INTO v_item FROM public.agrm_equipment WHERE id = v_equipment_id FOR UPDATE;
    SELECT * INTO v_loan FROM public.agrm_loans WHERE id = p_loan_id FOR UPDATE;
    v_now := clock_timestamp();
    v_today := (v_now AT TIME ZONE 'Asia/Kolkata')::date;

    CASE p_action
        WHEN 'approve' THEN
            IF v_loan.status <> 'pending' THEN RAISE EXCEPTION 'Only pending requests can be approved'; END IF;
            IF v_item.archived_at IS NOT NULL OR v_item.condition <> 'good' OR EXISTS (
                SELECT 1 FROM public.agrm_loans
                WHERE equipment_id = v_equipment_id AND status IN ('approved', 'issued')
            ) THEN
                RAISE EXCEPTION 'Equipment is unavailable or already reserved';
            END IF;
            IF NOT EXISTS (
                SELECT 1 FROM public.agrm_scholars WHERE id = v_loan.scholar_id AND active AND auth_user_id IS NOT NULL
            ) THEN
                RAISE EXCEPTION 'The scholar is no longer active';
            END IF;
            v_status := 'approved';
            UPDATE public.agrm_loans SET status = v_status, decided_by = auth.uid(), decided_at = v_now WHERE id = p_loan_id;
        WHEN 'reject' THEN
            -- Rejection also releases an approval that never reached handover.
            IF v_loan.status NOT IN ('pending', 'approved') THEN
                RAISE EXCEPTION 'Only pending or approved requests can be rejected';
            END IF;
            v_status := 'rejected';
            UPDATE public.agrm_loans SET status = v_status, decided_by = auth.uid(), decided_at = v_now WHERE id = p_loan_id;
        WHEN 'issue' THEN
            IF v_loan.status <> 'approved' OR v_item.archived_at IS NOT NULL OR v_item.condition <> 'good' THEN
                RAISE EXCEPTION 'Only approved, usable equipment can be issued';
            END IF;
            IF NOT EXISTS (
                SELECT 1 FROM public.agrm_scholars WHERE id = v_loan.scholar_id AND active AND auth_user_id IS NOT NULL
            ) THEN
                RAISE EXCEPTION 'The scholar is no longer active';
            END IF;
            v_due := coalesce(p_expected_return_on, v_loan.expected_return_on);
            IF NOT isfinite(v_due) OR v_due < v_today THEN
                RAISE EXCEPTION 'Correct the expected return date before issuing';
            END IF;
            v_status := 'issued';
            UPDATE public.agrm_loans SET status = v_status, expected_return_on = v_due,
                issued_by = auth.uid(), issued_at = v_now WHERE id = p_loan_id;
        WHEN 'return' THEN
            IF v_loan.status <> 'issued' THEN RAISE EXCEPTION 'Only issued equipment can be returned'; END IF;
            IF p_return_condition IS NULL OR p_return_condition NOT IN ('good', 'under_repair') THEN
                RAISE EXCEPTION 'Choose a valid return condition';
            END IF;
            IF p_expected_available_on IS NOT NULL
                AND (p_return_condition <> 'under_repair' OR NOT isfinite(p_expected_available_on)
                    OR p_expected_available_on < v_today) THEN
                RAISE EXCEPTION 'An expected availability date must be today or later and applies to repairs only';
            END IF;
            v_status := 'returned';
            UPDATE public.agrm_loans SET status = v_status, returned_by = auth.uid(),
                returned_at = v_now, return_condition = p_return_condition WHERE id = p_loan_id;
            UPDATE public.agrm_equipment SET condition = p_return_condition,
                expected_available_on = p_expected_available_on WHERE id = v_equipment_id;
        ELSE
            RAISE EXCEPTION 'Unknown lending action';
    END CASE;
    RETURN v_status;
END;
$$;

REVOKE ALL ON FUNCTION public.agrm_save_attendance(date, jsonb),
    public.agrm_create_assignment(text, text, date, uuid[]), public.agrm_equipment_availability(),
    public.agrm_archive_equipment(uuid), public.agrm_request_loan(uuid, date),
    public.agrm_change_loan(uuid, text, date, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agrm_save_attendance(date, jsonb),
    public.agrm_create_assignment(text, text, date, uuid[]), public.agrm_equipment_availability(),
    public.agrm_archive_equipment(uuid), public.agrm_request_loan(uuid, date),
    public.agrm_change_loan(uuid, text, date, text, date) TO authenticated;

COMMIT;
