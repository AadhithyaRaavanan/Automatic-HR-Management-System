CREATE OR REPLACE FUNCTION public.admin_delete_department(p_department_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_org uuid := public.current_org_id();
    v_actor uuid := auth.uid();
    v_department public.departments%ROWTYPE;
BEGIN
    IF v_actor IS NULL OR NOT COALESCE(public.is_active_org_member(), false)
        OR COALESCE(public.current_user_role(), '') NOT IN ('admin', 'hr')
        OR COALESCE(auth.jwt()->>'aal', '') <> 'aal2' THEN
        RAISE EXCEPTION 'Active HR or administrator access with MFA is required.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_department FROM public.departments
    WHERE id = p_department_id AND organization_id = v_org FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Department not found in your organization.' USING ERRCODE = '02000';
    END IF;
    IF upper(trim(v_department.code)) = 'ROOT' OR lower(trim(v_department.name)) = 'zen xea root' THEN
        RAISE EXCEPTION 'The core root department cannot be deleted.' USING ERRCODE = '22023';
    END IF;

    UPDATE public.job_titles SET department_id = NULL
    WHERE department_id = p_department_id AND organization_id = v_org;
    UPDATE public.employees SET department_id = NULL
    WHERE department_id = p_department_id AND organization_id = v_org;
    UPDATE public.organization_members SET department_id = NULL
    WHERE department_id = p_department_id AND organization_id = v_org;
    UPDATE public.departments SET parent_department_id = NULL
    WHERE parent_department_id = p_department_id AND organization_id = v_org;

    -- Older installations only have scalar department foreign keys.
    IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name = 'projects' AND column_name = 'department_ids') THEN
        UPDATE public.projects SET department_ids = array_remove(department_ids, p_department_id)
        WHERE organization_id = v_org AND p_department_id = ANY(department_ids);
    END IF;
    IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name = 'tasks' AND column_name = 'department_ids') THEN
        UPDATE public.tasks SET department_ids = array_remove(department_ids, p_department_id)
        WHERE organization_id = v_org AND p_department_id = ANY(department_ids);
    END IF;

    DELETE FROM public.departments WHERE id = p_department_id AND organization_id = v_org;
    INSERT INTO public.audit_logs (organization_id, actor_id, action, table_name, record_id, old_data)
    VALUES (v_org, v_actor, 'DEPARTMENT_DELETED', 'departments', p_department_id, to_jsonb(v_department));
    RETURN jsonb_build_object('success', true, 'department_id', p_department_id);
END;
$$;
