-- AGRM private file buckets, RLS, and authorized document finalization.
BEGIN;

-- Insert new bucket definitions only. A name collision aborts the migration.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
SELECT name, name, false, 10485760,
    ARRAY[
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-powerpoint',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    ]::text[]
FROM (VALUES ('agrm-assignment-submissions'), ('agrm-shared-materials')) AS bucket(name);

CREATE FUNCTION agrm_portal_private.document_object_name(p_name text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
    SELECT coalesce(p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|doc|docx|ppt|pptx)$', false);
$$;

CREATE FUNCTION agrm_portal_private.valid_submission_path(p_path text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT agrm_portal_private.document_object_name(split_part(p_path, '/', 3))
        AND EXISTS (
            SELECT 1 FROM public.agrm_assignment_recipients AS r
            WHERE r.scholar_id = agrm_portal_private.scholar_id()
              AND p_path = r.scholar_id::text || '/' || r.assignment_id::text || '/' || split_part(p_path, '/', 3)
        );
$$;

CREATE FUNCTION agrm_portal_private.valid_material_path(p_path text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
    SELECT agrm_portal_private.is_faculty()
        AND agrm_portal_private.document_object_name(split_part(p_path, '/', 2))
        AND p_path = auth.uid()::text || '/' || split_part(p_path, '/', 2);
$$;

REVOKE ALL ON FUNCTION agrm_portal_private.document_object_name(text),
    agrm_portal_private.valid_submission_path(text), agrm_portal_private.valid_material_path(text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION agrm_portal_private.valid_submission_path(text),
    agrm_portal_private.valid_material_path(text) TO authenticated;

-- Upload a fresh object path with upsert disabled. No browser role can overwrite
-- or delete objects in these buckets. Downloads require a visible published row.
CREATE POLICY agrm_submission_files_upload ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'agrm-assignment-submissions' AND owner_id = (SELECT auth.uid())::text
        AND agrm_portal_private.valid_submission_path(name));

CREATE POLICY agrm_submission_files_download ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'agrm-assignment-submissions' AND EXISTS (
        SELECT 1 FROM public.agrm_assignment_submissions AS submission
        WHERE submission.object_path = storage.objects.name
    ));

CREATE POLICY agrm_material_files_upload ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'agrm-shared-materials' AND owner_id = (SELECT auth.uid())::text
        AND agrm_portal_private.valid_material_path(name));

CREATE POLICY agrm_material_files_download ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'agrm-shared-materials' AND EXISTS (
        SELECT 1 FROM public.agrm_shared_materials AS material
        WHERE material.object_path = storage.objects.name
    ));

CREATE FUNCTION public.agrm_submit_assignment(
    p_assignment_id uuid, p_object_path text, p_original_name text, p_expected_revision uuid DEFAULT NULL
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
    v_scholar_id uuid := agrm_portal_private.scholar_id();
    v_submission public.agrm_assignment_submissions%ROWTYPE;
    v_revision uuid;
BEGIN
    IF v_scholar_id IS NULL OR NOT coalesce(agrm_portal_private.valid_submission_path(p_object_path), false)
        OR split_part(p_object_path, '/', 2) IS DISTINCT FROM p_assignment_id::text THEN
        RAISE EXCEPTION 'Submission must belong to your assigned work' USING ERRCODE = '42501';
    END IF;
    IF nullif(btrim(p_original_name), '') IS NULL
        OR lower(substring(p_original_name FROM '\.([^.]+)$')) IS DISTINCT FROM split_part(p_object_path, '.', 2) THEN
        RAISE EXCEPTION 'The original filename must match the uploaded file type';
    END IF;

    -- Serialize submissions even when a submission row has not been created yet.
    PERFORM 1 FROM public.agrm_assignment_recipients
        WHERE assignment_id = p_assignment_id AND scholar_id = v_scholar_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This assignment is no longer assigned to you' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_submission FROM public.agrm_assignment_submissions
        WHERE assignment_id = p_assignment_id AND scholar_id = v_scholar_id FOR UPDATE;
    IF FOUND AND v_submission.object_path = p_object_path THEN
        RETURN v_submission.revision;
    END IF;
    IF v_submission.revision IS DISTINCT FROM p_expected_revision THEN
        RAISE EXCEPTION 'This submission changed. Refresh before replacing the file' USING ERRCODE = '40001';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM storage.objects AS o
        WHERE o.bucket_id = 'agrm-assignment-submissions'
          AND o.name = p_object_path AND o.owner_id = auth.uid()::text
          AND CASE WHEN o.metadata->>'size' ~ '^[1-9][0-9]{0,7}$'
              THEN (o.metadata->>'size')::integer <= 10485760 ELSE false END
    ) THEN
        RAISE EXCEPTION 'Upload a non-empty file of at most 10 MiB before submitting it';
    END IF;

    INSERT INTO public.agrm_assignment_submissions (assignment_id, scholar_id, object_path, original_name)
    VALUES (p_assignment_id, v_scholar_id, p_object_path, btrim(p_original_name))
    ON CONFLICT (assignment_id, scholar_id) DO UPDATE SET
        object_path = EXCLUDED.object_path, original_name = EXCLUDED.original_name,
        revision = gen_random_uuid(), submitted_at = clock_timestamp(), checked_by = NULL, checked_at = NULL
    RETURNING revision INTO v_revision;
    RETURN v_revision;
END;
$$;

CREATE FUNCTION public.agrm_review_submission(
    p_assignment_id uuid, p_scholar_id uuid, p_revision uuid, p_checked boolean
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    IF NOT agrm_portal_private.is_faculty() THEN
        RAISE EXCEPTION 'Faculty access required' USING ERRCODE = '42501';
    END IF;
    IF p_checked IS NULL THEN
        RAISE EXCEPTION 'Specify whether the submission was checked';
    END IF;
    UPDATE public.agrm_assignment_submissions AS submission
    SET checked_by = CASE WHEN p_checked THEN auth.uid() END,
        checked_at = CASE WHEN p_checked THEN clock_timestamp() END
    WHERE submission.assignment_id = p_assignment_id AND submission.scholar_id = p_scholar_id
      AND submission.revision = p_revision;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This submission changed. Open the current file before reviewing' USING ERRCODE = '40001';
    END IF;
END;
$$;

CREATE FUNCTION public.agrm_publish_material(p_title text, p_object_path text, p_original_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
    v_material_id uuid;
BEGIN
    IF NOT coalesce(agrm_portal_private.valid_material_path(p_object_path), false) THEN
        RAISE EXCEPTION 'Faculty access and an owned material path are required' USING ERRCODE = '42501';
    END IF;
    IF nullif(btrim(p_title), '') IS NULL OR nullif(btrim(p_original_name), '') IS NULL
        OR lower(substring(p_original_name FROM '\.([^.]+)$')) IS DISTINCT FROM split_part(p_object_path, '.', 2) THEN
        RAISE EXCEPTION 'Enter a title and a filename matching the uploaded file type';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM storage.objects AS o
        WHERE o.bucket_id = 'agrm-shared-materials'
          AND o.name = p_object_path AND o.owner_id = auth.uid()::text
          AND CASE WHEN o.metadata->>'size' ~ '^[1-9][0-9]{0,7}$'
              THEN (o.metadata->>'size')::integer <= 10485760 ELSE false END
    ) THEN
        RAISE EXCEPTION 'Upload a non-empty file of at most 10 MiB before publishing it';
    END IF;

    INSERT INTO public.agrm_shared_materials (title, object_path, original_name, published_by)
    VALUES (btrim(p_title), p_object_path, btrim(p_original_name), auth.uid())
    ON CONFLICT (object_path) DO NOTHING
    RETURNING id INTO v_material_id;
    IF v_material_id IS NULL THEN
        SELECT id INTO v_material_id FROM public.agrm_shared_materials WHERE object_path = p_object_path;
    END IF;
    RETURN v_material_id;
END;
$$;

REVOKE ALL ON FUNCTION public.agrm_submit_assignment(uuid, text, text, uuid),
    public.agrm_review_submission(uuid, uuid, uuid, boolean), public.agrm_publish_material(text, text, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agrm_submit_assignment(uuid, text, text, uuid),
    public.agrm_review_submission(uuid, uuid, uuid, boolean), public.agrm_publish_material(text, text, text)
    TO authenticated;

COMMIT;
