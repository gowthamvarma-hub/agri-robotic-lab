-- AGRM portal schema and row-level access. Review before applying.
BEGIN;

CREATE SCHEMA agrm_portal_private;
REVOKE ALL ON SCHEMA agrm_portal_private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA agrm_portal_private TO authenticated;

CREATE TABLE public.agrm_scholars (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    auth_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
    scholar_code text NOT NULL UNIQUE CHECK (btrim(scholar_code) <> ''),
    display_name text NOT NULL CHECK (btrim(display_name) <> ''),
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.agrm_attendance (
    scholar_id uuid NOT NULL REFERENCES public.agrm_scholars(id),
    attendance_date date NOT NULL CHECK (isfinite(attendance_date)),
    present boolean NOT NULL,
    recorded_by uuid NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (scholar_id, attendance_date)
);
CREATE INDEX agrm_attendance_date_idx ON public.agrm_attendance (attendance_date, scholar_id);

CREATE TABLE public.agrm_assignments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title text NOT NULL CHECK (btrim(title) <> ''),
    instructions text NOT NULL CHECK (btrim(instructions) <> ''),
    due_on date NOT NULL CHECK (isfinite(due_on)),
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.agrm_assignment_recipients (
    assignment_id uuid NOT NULL REFERENCES public.agrm_assignments(id),
    scholar_id uuid NOT NULL REFERENCES public.agrm_scholars(id),
    PRIMARY KEY (assignment_id, scholar_id)
);
CREATE INDEX agrm_assignment_recipients_scholar_idx
    ON public.agrm_assignment_recipients (scholar_id, assignment_id);

CREATE TABLE public.agrm_assignment_submissions (
    assignment_id uuid NOT NULL,
    scholar_id uuid NOT NULL,
    revision uuid NOT NULL DEFAULT gen_random_uuid(),
    object_path text NOT NULL UNIQUE,
    original_name text NOT NULL CHECK (btrim(original_name) <> ''),
    submitted_at timestamptz NOT NULL DEFAULT now(),
    checked_by uuid,
    checked_at timestamptz,
    PRIMARY KEY (assignment_id, scholar_id),
    FOREIGN KEY (assignment_id, scholar_id)
        REFERENCES public.agrm_assignment_recipients(assignment_id, scholar_id),
    CHECK ((checked_at IS NULL) = (checked_by IS NULL)),
    CHECK (checked_at IS NULL OR checked_at >= submitted_at)
);
CREATE INDEX agrm_assignment_submissions_scholar_idx
    ON public.agrm_assignment_submissions (scholar_id, assignment_id);

CREATE TABLE public.agrm_shared_materials (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title text NOT NULL CHECK (btrim(title) <> ''),
    object_path text NOT NULL UNIQUE,
    original_name text NOT NULL CHECK (btrim(original_name) <> ''),
    published_by uuid NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.agrm_equipment (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_code text NOT NULL UNIQUE CHECK (btrim(asset_code) = asset_code AND upper(asset_code) = asset_code AND asset_code <> ''),
    name text NOT NULL CHECK (btrim(name) <> ''),
    item_type text NOT NULL CHECK (item_type IN ('instrument', 'book')),
    description text NOT NULL DEFAULT '',
    condition text NOT NULL DEFAULT 'good' CHECK (condition IN ('good', 'under_repair')),
    expected_available_on date,
    archived_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (expected_available_on IS NULL OR (condition = 'under_repair' AND isfinite(expected_available_on)))
);

CREATE TABLE public.agrm_loans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    equipment_id uuid NOT NULL REFERENCES public.agrm_equipment(id),
    equipment_name text NOT NULL CHECK (btrim(equipment_name) <> ''),
    scholar_id uuid NOT NULL REFERENCES public.agrm_scholars(id),
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'issued', 'returned')),
    requested_at timestamptz NOT NULL DEFAULT now(),
    expected_return_on date NOT NULL CHECK (isfinite(expected_return_on)),
    decided_by uuid,
    decided_at timestamptz,
    issued_by uuid,
    issued_at timestamptz,
    returned_by uuid,
    returned_at timestamptz,
    return_condition text CHECK (return_condition IN ('good', 'under_repair')),
    CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
    CHECK ((issued_by IS NULL) = (issued_at IS NULL)),
    CHECK ((returned_by IS NULL) = (returned_at IS NULL)),
    CHECK ((status = 'pending') = (decided_at IS NULL)),
    CHECK ((status IN ('issued', 'returned')) = (issued_at IS NOT NULL)),
    CHECK ((status = 'returned') = (returned_at IS NOT NULL)),
    CHECK ((returned_at IS NULL) = (return_condition IS NULL)),
    CHECK (expected_return_on >= (requested_at AT TIME ZONE 'Asia/Kolkata')::date),
    CHECK (issued_at IS NULL OR (issued_at >= decided_at
        AND expected_return_on >= (issued_at AT TIME ZONE 'Asia/Kolkata')::date)),
    CHECK (decided_at IS NULL OR decided_at >= requested_at),
    CHECK (returned_at IS NULL OR returned_at >= issued_at)
);
CREATE UNIQUE INDEX agrm_loans_one_reserved_or_issued_idx ON public.agrm_loans (equipment_id)
    WHERE status IN ('approved', 'issued');
CREATE UNIQUE INDEX agrm_loans_one_open_per_scholar_item_idx ON public.agrm_loans (equipment_id, scholar_id)
    WHERE status IN ('pending', 'approved', 'issued');
CREATE INDEX agrm_loans_scholar_history_idx ON public.agrm_loans (scholar_id, requested_at DESC);
CREATE INDEX agrm_loans_equipment_history_idx ON public.agrm_loans (equipment_id, requested_at DESC);
CREATE INDEX agrm_loans_queue_idx ON public.agrm_loans (status, requested_at DESC);

-- Internal role checks read the existing mapping as the migration owner.
-- The mapped Auth UUID comes from the verified session, never from the client.
CREATE FUNCTION agrm_portal_private.is_faculty()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.admin_profiles AS p
        WHERE p.user_id = auth.uid() AND p.active AND p.role IN ('admin', 'faculty')
    );
$$;

CREATE FUNCTION agrm_portal_private.scholar_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT s.id FROM public.agrm_scholars AS s
    WHERE s.auth_user_id = auth.uid() AND s.active;
$$;

REVOKE ALL ON FUNCTION agrm_portal_private.is_faculty(), agrm_portal_private.scholar_id()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION agrm_portal_private.is_faculty(), agrm_portal_private.scholar_id()
    TO authenticated;

-- Provide just the signed-in user's portal identity without exposing the legacy table.
CREATE FUNCTION public.agrm_portal_identity()
RETURNS TABLE (portal_role text, profile_id uuid, display_name text, scholar_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT 'faculty'::text, p.user_id, p.username, NULL::text
    FROM public.admin_profiles AS p
    WHERE p.user_id = auth.uid() AND p.active AND p.role IN ('admin', 'faculty')
    UNION ALL
    SELECT 'scholar'::text, s.id, s.display_name, s.scholar_code
    FROM public.agrm_scholars AS s
    WHERE s.auth_user_id = auth.uid() AND s.active;
$$;
REVOKE ALL ON FUNCTION public.agrm_portal_identity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agrm_portal_identity() TO authenticated;

ALTER TABLE public.agrm_scholars ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agrm_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agrm_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agrm_assignment_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agrm_assignment_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agrm_shared_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agrm_equipment ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agrm_loans ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.agrm_scholars, public.agrm_attendance,
    public.agrm_assignments, public.agrm_assignment_recipients, public.agrm_assignment_submissions,
    public.agrm_shared_materials, public.agrm_equipment, public.agrm_loans
    FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.agrm_scholars, public.agrm_attendance,
    public.agrm_assignments, public.agrm_assignment_recipients, public.agrm_assignment_submissions,
    public.agrm_shared_materials, public.agrm_equipment, public.agrm_loans TO authenticated;
GRANT INSERT (auth_user_id, scholar_code, display_name),
      UPDATE (scholar_code, display_name, active) ON public.agrm_scholars TO authenticated;
GRANT INSERT (asset_code, name, item_type, description, condition, expected_available_on),
      UPDATE (asset_code, name, item_type, description, condition, expected_available_on)
    ON public.agrm_equipment TO authenticated;

CREATE POLICY agrm_scholars_read ON public.agrm_scholars FOR SELECT TO authenticated
    USING ((SELECT agrm_portal_private.is_faculty()) OR id = (SELECT agrm_portal_private.scholar_id()));
CREATE POLICY agrm_scholars_faculty_insert ON public.agrm_scholars FOR INSERT TO authenticated
    WITH CHECK ((SELECT agrm_portal_private.is_faculty()) AND auth_user_id IS NOT NULL);
CREATE POLICY agrm_scholars_faculty_update ON public.agrm_scholars FOR UPDATE TO authenticated
    USING ((SELECT agrm_portal_private.is_faculty()))
    WITH CHECK ((SELECT agrm_portal_private.is_faculty()));

CREATE POLICY agrm_attendance_read ON public.agrm_attendance FOR SELECT TO authenticated
    USING ((SELECT agrm_portal_private.is_faculty()) OR scholar_id = (SELECT agrm_portal_private.scholar_id()));

CREATE POLICY agrm_assignments_read ON public.agrm_assignments FOR SELECT TO authenticated
    USING ((SELECT agrm_portal_private.is_faculty()) OR EXISTS (
        SELECT 1 FROM public.agrm_assignment_recipients AS r
        WHERE r.assignment_id = agrm_assignments.id AND r.scholar_id = (SELECT agrm_portal_private.scholar_id())
    ));
CREATE POLICY agrm_assignment_recipients_read ON public.agrm_assignment_recipients FOR SELECT TO authenticated
    USING ((SELECT agrm_portal_private.is_faculty()) OR scholar_id = (SELECT agrm_portal_private.scholar_id()));
CREATE POLICY agrm_assignment_submissions_read ON public.agrm_assignment_submissions FOR SELECT TO authenticated
    USING ((SELECT agrm_portal_private.is_faculty()) OR scholar_id = (SELECT agrm_portal_private.scholar_id()));

CREATE POLICY agrm_shared_materials_read ON public.agrm_shared_materials FOR SELECT TO authenticated
    USING ((SELECT agrm_portal_private.is_faculty()) OR (SELECT agrm_portal_private.scholar_id()) IS NOT NULL);

CREATE POLICY agrm_equipment_read ON public.agrm_equipment FOR SELECT TO authenticated
    USING ((SELECT agrm_portal_private.is_faculty())
        OR (archived_at IS NULL AND (SELECT agrm_portal_private.scholar_id()) IS NOT NULL));
CREATE POLICY agrm_equipment_faculty_insert ON public.agrm_equipment FOR INSERT TO authenticated
    WITH CHECK ((SELECT agrm_portal_private.is_faculty()));
CREATE POLICY agrm_equipment_faculty_update ON public.agrm_equipment FOR UPDATE TO authenticated
    USING ((SELECT agrm_portal_private.is_faculty()))
    WITH CHECK ((SELECT agrm_portal_private.is_faculty()) AND archived_at IS NULL);

CREATE POLICY agrm_loans_read ON public.agrm_loans FOR SELECT TO authenticated
    USING ((SELECT agrm_portal_private.is_faculty()) OR scholar_id = (SELECT agrm_portal_private.scholar_id()));

COMMIT;
