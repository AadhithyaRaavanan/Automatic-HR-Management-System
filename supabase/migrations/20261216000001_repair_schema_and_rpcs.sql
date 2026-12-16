-- ============================================================================
-- Migration: 20261216000001_repair_schema_and_rpcs.sql
-- Description: Non-destructive, idempotent forward schema & RPC reconciliation
--              bringing live installations up to full schema parity with
--              repo migrations 20261117000002 through 20261214000001.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Missing Columns, Safe Defaults & Indexes
-- ----------------------------------------------------------------------------

-- attendance_days: early exit tracking (20261117000002)
ALTER TABLE public.attendance_days
    ADD COLUMN IF NOT EXISTS is_early_exit BOOLEAN DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS early_departure_minutes INTEGER DEFAULT 0;

-- regularization_requests: supporting document attachment (20261117000002)
ALTER TABLE public.regularization_requests
    ADD COLUMN IF NOT EXISTS document_url TEXT,
    ADD COLUMN IF NOT EXISTS document_name TEXT;

-- attendance_sessions: early checkout, break timeout, inactivity tracking (20261117000003, 20261127000006, 20261127000007)
ALTER TABLE public.attendance_sessions
    ADD COLUMN IF NOT EXISTS early_checkout BOOLEAN DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS early_checkout_reason TEXT,
    ADD COLUMN IF NOT EXISTS auto_logged_out BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS break_timeout_notified BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS auto_logout_reason TEXT,
    ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS break_started_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS break_duration_minutes INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'checked_in',
    ADD COLUMN IF NOT EXISTS checkout_reason TEXT,
    ADD COLUMN IF NOT EXISTS auto_logout_notified BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE public.attendance_sessions
SET last_seen_at = COALESCE(last_seen_at, check_in_at),
    status = CASE WHEN check_out_at IS NULL THEN 'checked_in' ELSE 'checked_out' END
WHERE last_seen_at IS NULL
   OR status IS NULL
   OR (check_out_at IS NOT NULL AND status = 'checked_in');

CREATE INDEX IF NOT EXISTS idx_attendance_sessions_open_break_timeout
    ON public.attendance_sessions (id, employee_id)
    WHERE check_out_at IS NULL AND break_timeout_notified = FALSE;

CREATE INDEX IF NOT EXISTS idx_attendance_sessions_open_inactivity
    ON public.attendance_sessions (id, employee_id, last_seen_at)
    WHERE check_out_at IS NULL AND auto_logout_notified = FALSE;

-- attendance_policies & organizations: configurable break cap (20261127000006)
DO $$
BEGIN
    IF to_regclass('public.attendance_policies') IS NOT NULL THEN
        ALTER TABLE public.attendance_policies
            ADD COLUMN IF NOT EXISTS max_break_minutes INTEGER NOT NULL DEFAULT 60;
    END IF;

    IF to_regclass('public.organizations') IS NOT NULL THEN
        ALTER TABLE public.organizations
            ADD COLUMN IF NOT EXISTS max_break_minutes INTEGER NOT NULL DEFAULT 60;
    END IF;

    IF to_regclass('public.employees') IS NOT NULL THEN
        ALTER TABLE public.employees
            ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
    END IF;

    IF to_regclass('public.profiles') IS NOT NULL THEN
        ALTER TABLE public.profiles
            ADD COLUMN IF NOT EXISTS tutorial_version INTEGER NOT NULL DEFAULT 0;
    END IF;
END $$;

-- Performance indexes from 20261118000002
CREATE INDEX IF NOT EXISTS idx_attendance_days_emp_date
    ON public.attendance_days (employee_id, work_date DESC);

CREATE INDEX IF NOT EXISTS idx_attendance_sessions_emp_date
    ON public.attendance_sessions (employee_id, work_date DESC);

CREATE INDEX IF NOT EXISTS idx_tasks_assignee_status
    ON public.tasks (assignee_id, status);

CREATE INDEX IF NOT EXISTS idx_leave_requests_emp_status
    ON public.leave_requests (employee_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_regularization_requests_emp_status
    ON public.regularization_requests (employee_id, status);

CREATE INDEX IF NOT EXISTS idx_onboarding_documents_user_id
    ON public.onboarding_documents (user_id);

CREATE INDEX IF NOT EXISTS idx_employees_department_id
    ON public.employees (department_id);

-- projects: department/individual ownership & project incharge (20261127000008)
ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS incharge_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS department_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
    ADD COLUMN IF NOT EXISTS assignment_type TEXT NOT NULL DEFAULT 'company';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'projects_assignment_type_check'
          AND conrelid = 'public.projects'::regclass
    ) THEN
        ALTER TABLE public.projects
            ADD CONSTRAINT projects_assignment_type_check
            CHECK (assignment_type IN ('company', 'department', 'individual'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_projects_incharge
    ON public.projects (organization_id, incharge_id)
    WHERE incharge_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_projects_department_ids_gin
    ON public.projects USING GIN (department_ids);

UPDATE public.projects p
SET assignment_type = 'department',
    department_ids = ARRAY[p.department_id],
    incharge_id = COALESCE(p.incharge_id, d.department_head_id)
FROM public.departments d
WHERE p.department_id = d.id
  AND p.department_id IS NOT NULL
  AND COALESCE(array_length(p.department_ids, 1), 0) = 0;

-- tasks: standalone & project department/individual ownership (20261127000009)
ALTER TABLE public.tasks
    ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.departments(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS department_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
    ADD COLUMN IF NOT EXISTS assignment_type TEXT NOT NULL DEFAULT 'company';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'tasks_assignment_type_check'
          AND conrelid = 'public.tasks'::regclass
    ) THEN
        ALTER TABLE public.tasks
            ADD CONSTRAINT tasks_assignment_type_check
            CHECK (assignment_type IN ('company', 'department', 'individual'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_tasks_org_dept
    ON public.tasks (organization_id, department_id)
    WHERE department_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_department_ids_gin
    ON public.tasks USING GIN (department_ids);

UPDATE public.tasks t
SET assignment_type = p.assignment_type,
    department_id = p.department_id,
    department_ids = p.department_ids
FROM public.projects p
WHERE t.project_id = p.id
  AND t.project_id IS NOT NULL
  AND COALESCE(array_length(t.department_ids, 1), 0) = 0
  AND (t.department_id IS NULL AND t.assignment_type = 'company');

-- leave_balance_adjustments: idempotency key for safe accrual & review (20261128000001)
ALTER TABLE public.leave_balance_adjustments
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_leave_balance_adjustments_org_idemp
    ON public.leave_balance_adjustments (organization_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- payroll_policies & payroll_profiles: scheduled_working_days + optional policy columns + relaxed UPI check
DO $$
BEGIN
    IF to_regclass('public.payroll_policies') IS NOT NULL THEN
        ALTER TABLE public.payroll_policies
            DROP CONSTRAINT IF EXISTS payroll_policies_divisor_mode_check;

        ALTER TABLE public.payroll_policies
            ADD CONSTRAINT payroll_policies_divisor_mode_check
            CHECK (divisor_mode IN ('24_days', '30_days', 'calendar_days', 'scheduled_working_days'));

        ALTER TABLE public.payroll_policies
            ALTER COLUMN divisor_mode SET DEFAULT 'scheduled_working_days';

        ALTER TABLE public.payroll_policies
            ADD COLUMN IF NOT EXISTS custom_divisor_days INTEGER,
            ADD COLUMN IF NOT EXISTS saturday_rule TEXT NOT NULL DEFAULT 'working',
            ADD COLUMN IF NOT EXISTS weekly_off_work_rule TEXT NOT NULL DEFAULT 'exclude_from_payable';

        ALTER TABLE public.payroll_policies
            DROP CONSTRAINT IF EXISTS payroll_policies_custom_divisor_days_check;
        ALTER TABLE public.payroll_policies
            ADD CONSTRAINT payroll_policies_custom_divisor_days_check
            CHECK (custom_divisor_days IS NULL OR (custom_divisor_days >= 1 AND custom_divisor_days <= 31));

        ALTER TABLE public.payroll_policies
            DROP CONSTRAINT IF EXISTS payroll_policies_saturday_rule_check;
        ALTER TABLE public.payroll_policies
            ADD CONSTRAINT payroll_policies_saturday_rule_check
            CHECK (saturday_rule IN ('working', 'all_off', 'second_and_fourth_off'));

        ALTER TABLE public.payroll_policies
            DROP CONSTRAINT IF EXISTS payroll_policies_weekly_off_work_rule_check;
        ALTER TABLE public.payroll_policies
            ADD CONSTRAINT payroll_policies_weekly_off_work_rule_check
            CHECK (weekly_off_work_rule IN ('exclude_from_payable', 'count_as_extra_day', 'overtime_1_5x'));

        UPDATE public.payroll_policies
        SET divisor_mode = 'scheduled_working_days',
            policy_version = '2026.3.0',
            updated_at = pg_catalog.now()
        WHERE is_active = true
          AND divisor_mode IN ('30_days', '24_days')
          AND (policy_version IS NULL OR policy_version < '2026.3.0');
    END IF;

    IF to_regclass('public.payroll_profiles') IS NOT NULL THEN
        ALTER TABLE public.payroll_profiles
            DROP CONSTRAINT IF EXISTS chk_payroll_profile_upi_required;
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Updated tasks_select_policy (20261127000009)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "tasks_select_policy" ON public.tasks;

CREATE POLICY "tasks_select_policy" ON public.tasks
    FOR SELECT TO authenticated
    USING (
        organization_id = (SELECT public.current_org_id())
        AND (
            creator_id = (SELECT auth.uid())
            OR assignee_id = (SELECT auth.uid())
            OR (SELECT public.current_user_role()) IN ('hr', 'admin')
            OR (
                (SELECT public.current_user_role()) = 'manager'
                AND (
                    EXISTS (
                        SELECT 1 FROM public.employees e
                        WHERE e.id = tasks.assignee_id
                          AND e.organization_id = tasks.organization_id
                          AND e.manager_id = (SELECT auth.uid())
                    )
                    OR EXISTS (
                        SELECT 1 FROM public.employees e
                        WHERE e.id = tasks.creator_id
                          AND e.organization_id = tasks.organization_id
                          AND e.manager_id = (SELECT auth.uid())
                    )
                )
            )
            OR EXISTS (
                SELECT 1
                FROM public.departments d
                WHERE d.organization_id = tasks.organization_id
                  AND d.department_head_id = (SELECT auth.uid())
                  AND (
                      d.id = tasks.department_id
                      OR d.id = ANY(tasks.department_ids)
                  )
            )
            OR EXISTS (
                SELECT 1
                FROM public.projects p
                WHERE p.id = tasks.project_id
                  AND p.organization_id = tasks.organization_id
                  AND (
                      p.incharge_id = (SELECT auth.uid())
                      OR (
                          (p.incharge_id IS NULL OR COALESCE(array_length(p.department_ids, 1), 0) > 1)
                          AND EXISTS (
                              SELECT 1
                              FROM public.departments d
                              WHERE d.organization_id = tasks.organization_id
                                AND d.department_head_id = (SELECT auth.uid())
                                AND (
                                    d.id = p.department_id
                                    OR d.id = ANY(p.department_ids)
                                )
                          )
                      )
                  )
            )
            OR EXISTS (
                SELECT 1
                FROM public.employees e
                JOIN public.departments d
                  ON d.id = e.department_id
                 AND d.organization_id = e.organization_id
                WHERE e.organization_id = tasks.organization_id
                  AND d.department_head_id = (SELECT auth.uid())
                  AND e.id IN (tasks.assignee_id, tasks.creator_id)
            )
        )
    );

-- ----------------------------------------------------------------------------
-- 3. Reconciled RPC Functions
-- ----------------------------------------------------------------------------

-- A. create_project (20261127000008)
CREATE OR REPLACE FUNCTION public.create_project(
    p_name TEXT,
    p_department_id UUID DEFAULT NULL,
    p_description TEXT DEFAULT NULL,
    p_code TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_caller_id UUID;
    v_caller_role TEXT;
    v_caller_aal TEXT;
    v_org_id UUID;
    v_name TEXT;
    v_code TEXT;
    v_desc TEXT;
    v_dept_head_id UUID;
    v_assignment_type TEXT := 'company';
    v_dept_ids UUID[] := '{}'::uuid[];
    v_row RECORD;
BEGIN
    v_caller_id := (SELECT auth.uid());
    IF v_caller_id IS NULL OR NOT public.is_active_org_member() THEN
        RAISE EXCEPTION 'Forbidden: Active organization membership required.' USING ERRCODE = '42501';
    END IF;

    v_caller_role := public.current_user_role();
    IF v_caller_role IS NULL OR v_caller_role NOT IN ('manager', 'hr', 'admin') THEN
        RAISE EXCEPTION 'Forbidden: Only managers, HR, or administrators can create projects.' USING ERRCODE = '42501';
    END IF;

    IF v_caller_role IN ('hr', 'admin') THEN
        v_caller_aal := COALESCE((SELECT (auth.jwt())->>'aal'), 'aal1');
        IF v_caller_aal IS DISTINCT FROM 'aal2' THEN
            RAISE EXCEPTION 'MFA AAL2 verification required for HR/Admin project creation.' USING ERRCODE = '42501';
        END IF;
    END IF;

    v_org_id := public.current_org_id();
    v_name := pg_catalog.btrim(COALESCE(p_name, ''));
    IF char_length(v_name) < 2 THEN
        RAISE EXCEPTION 'Project name must be at least 2 characters.' USING ERRCODE = '22023';
    END IF;

    IF p_department_id IS NOT NULL THEN
        SELECT d.department_head_id INTO v_dept_head_id
        FROM public.departments d
        WHERE d.id = p_department_id AND d.organization_id = v_org_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Department not found in caller organization.' USING ERRCODE = '42501';
        END IF;

        v_assignment_type := 'department';
        v_dept_ids := ARRAY[p_department_id];
    END IF;

    v_code := NULLIF(pg_catalog.btrim(COALESCE(p_code, '')), '');
    v_desc := NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), '');

    INSERT INTO public.projects (
        organization_id, department_id, department_ids, incharge_id, assignment_type, name, code, description, created_by
    ) VALUES (
        v_org_id, p_department_id, v_dept_ids, v_dept_head_id, v_assignment_type, v_name, v_code, v_desc, v_caller_id
    )
    RETURNING * INTO v_row;

    INSERT INTO public.audit_logs (
        organization_id, actor_id, action, table_name, record_id, old_data, new_data
    ) VALUES (
        v_org_id, v_caller_id, 'PROJECT_CREATED', 'projects', v_row.id, NULL, to_jsonb(v_row)
    );

    RETURN jsonb_build_object('success', true, 'project', to_jsonb(v_row));
END;
$$;

REVOKE ALL ON FUNCTION public.create_project(TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_project(TEXT, UUID, TEXT, TEXT) TO authenticated;

-- B. create_task (drop legacy 8-param overload cleanly so 11-param handles both 8-arg and 11-arg callers)
DROP FUNCTION IF EXISTS public.create_task(TEXT, TEXT, UUID, TEXT, DATE, INTEGER, UUID, UUID);

CREATE OR REPLACE FUNCTION public.create_task(
    p_title TEXT,
    p_description TEXT DEFAULT NULL,
    p_assignee_id UUID DEFAULT NULL,
    p_priority TEXT DEFAULT 'medium',
    p_due_date DATE DEFAULT NULL,
    p_estimated_minutes INTEGER DEFAULT NULL,
    p_project_id UUID DEFAULT NULL,
    p_parent_task_id UUID DEFAULT NULL,
    p_task_type_id UUID DEFAULT NULL,
    p_recurrence_id UUID DEFAULT NULL,
    p_auto_due_suggested BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_caller_id UUID;
    v_caller_role TEXT;
    v_caller_aal TEXT;
    v_org_id UUID;
    v_title TEXT;
    v_desc TEXT;
    v_priority TEXT;
    v_assignee_mgr UUID;
    v_assignee_dept UUID;
    v_headed_dept_ids UUID[];
    v_is_dept_head BOOLEAN := FALSE;
    v_proj_row RECORD;
    v_row RECORD;
BEGIN
    v_caller_id := (SELECT auth.uid());
    IF v_caller_id IS NULL OR NOT public.is_active_org_member() THEN
        RAISE EXCEPTION 'Forbidden: Active organization membership required.' USING ERRCODE = '42501';
    END IF;

    v_caller_role := public.current_user_role();
    IF v_caller_role IN ('hr', 'admin') THEN
        v_caller_aal := COALESCE((SELECT (auth.jwt())->>'aal'), 'aal1');
        IF v_caller_aal IS DISTINCT FROM 'aal2' THEN
            RAISE EXCEPTION 'MFA AAL2 verification required for HR/Admin task creation.' USING ERRCODE = '42501';
        END IF;
    END IF;

    v_org_id := public.current_org_id();

    SELECT COALESCE(array_agg(d.id), '{}'::uuid[])
    INTO v_headed_dept_ids
    FROM public.departments d
    WHERE d.organization_id = v_org_id
      AND d.department_head_id = v_caller_id;

    v_is_dept_head := COALESCE(array_length(v_headed_dept_ids, 1), 0) > 0;

    IF v_caller_role IN ('employee', 'team_lead')
       AND NOT v_is_dept_head
       AND p_assignee_id IS NOT NULL
       AND p_assignee_id IS DISTINCT FROM v_caller_id THEN
        RAISE EXCEPTION 'Forbidden: Employees cannot assign tasks to other employees.' USING ERRCODE = '42501';
    END IF;

    v_title := pg_catalog.btrim(COALESCE(p_title, ''));
    IF char_length(v_title) < 2 THEN
        RAISE EXCEPTION 'Task title must be at least 2 characters.' USING ERRCODE = '22023';
    END IF;

    v_desc := NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), '');
    v_priority := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_priority, '')), ''), 'medium');
    IF v_priority NOT IN ('low', 'medium', 'high', 'urgent') THEN
        RAISE EXCEPTION 'Invalid priority: must be low, medium, high, or urgent.' USING ERRCODE = '22023';
    END IF;

    IF p_estimated_minutes IS NOT NULL AND (p_estimated_minutes < 0 OR p_estimated_minutes > 100000) THEN
        RAISE EXCEPTION 'estimated_minutes must be between 0 and 100000.' USING ERRCODE = '22023';
    END IF;

    IF p_project_id IS NOT NULL THEN
        SELECT p.id, p.organization_id, p.incharge_id, p.department_id, p.department_ids, p.assignment_type
        INTO v_proj_row
        FROM public.projects p
        WHERE p.id = p_project_id AND p.organization_id = v_org_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Forbidden: Project does not belong to caller organization.' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF v_is_dept_head AND v_caller_role NOT IN ('hr', 'admin') THEN
        IF p_project_id IS NULL THEN
            RAISE EXCEPTION 'Forbidden: Department heads can only create tasks inside projects assigned to them.' USING ERRCODE = '42501';
        END IF;

        IF NOT (
            v_proj_row.incharge_id = v_caller_id
            OR (
                (v_proj_row.incharge_id IS NULL OR COALESCE(array_length(v_proj_row.department_ids, 1), 0) > 1)
                AND (
                    v_proj_row.department_id = ANY(v_headed_dept_ids)
                    OR v_proj_row.department_ids && v_headed_dept_ids
                )
            )
        ) THEN
            RAISE EXCEPTION 'Forbidden: Department heads can only create tasks inside projects assigned to them.' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF p_parent_task_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.tasks t
        WHERE t.id = p_parent_task_id AND t.organization_id = v_org_id
    ) THEN
        RAISE EXCEPTION 'Forbidden: Parent task does not belong to caller organization.' USING ERRCODE = '42501';
    END IF;

    IF p_task_type_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.task_types tt
        WHERE tt.id = p_task_type_id AND tt.organization_id = v_org_id
    ) THEN
        RAISE EXCEPTION 'Forbidden: Task type does not belong to caller organization.' USING ERRCODE = '42501';
    END IF;

    IF p_recurrence_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.task_recurrences tr
        WHERE tr.id = p_recurrence_id AND tr.organization_id = v_org_id
    ) THEN
        RAISE EXCEPTION 'Forbidden: Task recurrence does not belong to caller organization.' USING ERRCODE = '42501';
    END IF;

    IF p_assignee_id IS NOT NULL THEN
        SELECT e.manager_id, e.department_id
        INTO v_assignee_mgr, v_assignee_dept
        FROM public.employees e
        JOIN public.organization_members om
          ON om.user_id = e.id
         AND om.organization_id = e.organization_id
         AND om.status = 'active'
        WHERE e.id = p_assignee_id
          AND e.organization_id = v_org_id
          AND e.status = 'active';

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Forbidden: Assignee must be an active member of caller organization.' USING ERRCODE = '42501';
        END IF;

        IF v_is_dept_head AND v_caller_role NOT IN ('hr', 'admin') THEN
            IF p_assignee_id IS DISTINCT FROM v_caller_id
               AND (v_assignee_dept IS NULL OR NOT (v_assignee_dept = ANY(v_headed_dept_ids))) THEN
                RAISE EXCEPTION 'Forbidden: Department heads can only assign tasks to members of their department.' USING ERRCODE = '42501';
            END IF;
        ELSIF v_caller_role = 'manager'
          AND p_assignee_id IS DISTINCT FROM v_caller_id
          AND v_assignee_mgr IS DISTINCT FROM v_caller_id THEN
            RAISE EXCEPTION 'Forbidden: Managers can only assign tasks to themselves or direct reports.' USING ERRCODE = '42501';
        END IF;
    END IF;

    INSERT INTO public.tasks (
        organization_id, project_id, department_id, department_ids, assignment_type,
        parent_task_id, title, description,
        creator_id, assignee_id, status, priority, due_date, estimated_minutes,
        task_type_id, recurrence_id, auto_due_suggested
    ) VALUES (
        v_org_id,
        p_project_id,
        CASE WHEN p_project_id IS NOT NULL THEN v_proj_row.department_id ELSE NULL END,
        CASE WHEN p_project_id IS NOT NULL THEN COALESCE(v_proj_row.department_ids, '{}'::uuid[]) ELSE '{}'::uuid[] END,
        CASE WHEN p_project_id IS NOT NULL THEN COALESCE(v_proj_row.assignment_type, 'company') ELSE 'company' END,
        p_parent_task_id, v_title, v_desc,
        v_caller_id, p_assignee_id, 'todo', v_priority, p_due_date, p_estimated_minutes,
        p_task_type_id, p_recurrence_id, COALESCE(p_auto_due_suggested, false)
    )
    RETURNING * INTO v_row;

    INSERT INTO public.task_events (
        organization_id, task_id, actor_id, event_type, to_status, new_assignee_id, metadata
    ) VALUES (
        v_org_id, v_row.id, v_caller_id, 'created', 'todo', p_assignee_id,
        jsonb_build_object(
            'priority', v_priority,
            'due_date', p_due_date,
            'task_type_id', p_task_type_id,
            'recurrence_id', p_recurrence_id,
            'auto_due_suggested', p_auto_due_suggested
        )
    );

    INSERT INTO public.audit_logs (
        organization_id, actor_id, action, table_name, record_id, old_data, new_data
    ) VALUES (
        v_org_id, v_caller_id, 'TASK_CREATED', 'tasks', v_row.id, NULL, to_jsonb(v_row)
    );

    IF p_assignee_id IS NOT NULL AND p_assignee_id IS DISTINCT FROM v_caller_id THEN
        INSERT INTO public.notifications (
            organization_id, user_id, type, title, body, link, metadata
        ) VALUES (
            v_org_id,
            p_assignee_id,
            'task_assigned',
            'New Task Assigned',
            'You have been assigned "' || v_title || '"' || CASE WHEN p_due_date IS NOT NULL THEN ' (Due ' || p_due_date::text || ')' ELSE '' END || '.',
            '/tasks?task=' || v_row.id::text,
            jsonb_build_object('task_id', v_row.id, 'assigned_by', v_caller_id, 'due_date', p_due_date)
        );
    END IF;

    IF p_assignee_id IS NOT NULL AND p_due_date IS NOT NULL THEN
        IF p_due_date < CURRENT_DATE THEN
            INSERT INTO public.notifications (
                organization_id, user_id, type, title, body, link, metadata
            ) VALUES (
                v_org_id,
                p_assignee_id,
                'task_overdue',
                'Overdue Task',
                'Task "' || v_title || '" is past due (' || p_due_date::text || ').',
                '/tasks?task=' || v_row.id::text,
                jsonb_build_object('task_id', v_row.id, 'due_date', p_due_date::text)
            );
        ELSIF p_due_date <= (CURRENT_DATE + 1) THEN
            INSERT INTO public.notifications (
                organization_id, user_id, type, title, body, link, metadata
            ) VALUES (
                v_org_id,
                p_assignee_id,
                'task_due_soon',
                'Task Due Soon',
                'Task "' || v_title || '" is due within 24 hours (' || p_due_date::text || ').',
                '/tasks?task=' || v_row.id::text,
                jsonb_build_object('task_id', v_row.id, 'due_date', p_due_date::text)
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'id', v_row.id,
        'task', to_jsonb(v_row)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.create_task(TEXT, TEXT, UUID, TEXT, DATE, INTEGER, UUID, UUID, UUID, UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_task(TEXT, TEXT, UUID, TEXT, DATE, INTEGER, UUID, UUID, UUID, UUID, BOOLEAN) TO authenticated, service_role;

-- C. assign_task (20261127000009, also treats team_lead identically to employee unless dept head)
CREATE OR REPLACE FUNCTION public.assign_task(
    p_task_id UUID,
    p_assignee_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_caller_id UUID;
    v_caller_role TEXT;
    v_caller_aal TEXT;
    v_org_id UUID;
    v_old_row RECORD;
    v_new_row RECORD;
    v_cur_assignee_mgr UUID;
    v_cur_assignee_dept UUID;
    v_new_assignee_mgr UUID;
    v_new_assignee_dept UUID;
    v_creator_mgr UUID;
    v_creator_dept UUID;
    v_headed_dept_ids UUID[];
    v_is_dept_head BOOLEAN := FALSE;
    v_in_caller_project BOOLEAN := FALSE;
    v_in_caller_task_dept BOOLEAN := FALSE;
BEGIN
    v_caller_id := (SELECT auth.uid());
    IF v_caller_id IS NULL OR NOT public.is_active_org_member() THEN
        RAISE EXCEPTION 'Forbidden: Active organization membership required.' USING ERRCODE = '42501';
    END IF;

    v_caller_role := public.current_user_role();
    IF v_caller_role IN ('hr', 'admin') THEN
        v_caller_aal := COALESCE((SELECT (auth.jwt())->>'aal'), 'aal1');
        IF v_caller_aal IS DISTINCT FROM 'aal2' THEN
            RAISE EXCEPTION 'MFA AAL2 verification required for HR/Admin task assignment.' USING ERRCODE = '42501';
        END IF;
    END IF;

    v_org_id := public.current_org_id();

    SELECT * INTO v_old_row
    FROM public.tasks
    WHERE id = p_task_id
    FOR UPDATE;

    IF v_old_row IS NULL OR v_old_row.organization_id IS DISTINCT FROM v_org_id THEN
        RAISE EXCEPTION 'Forbidden: Task not found in caller organization.' USING ERRCODE = '42501';
    END IF;

    IF v_old_row.status IN ('done', 'cancelled') THEN
        RAISE EXCEPTION 'Cannot reassign a task in % status.', v_old_row.status USING ERRCODE = '22023';
    END IF;

    SELECT COALESCE(array_agg(d.id), '{}'::uuid[])
    INTO v_headed_dept_ids
    FROM public.departments d
    WHERE d.organization_id = v_org_id
      AND d.department_head_id = v_caller_id;

    v_is_dept_head := COALESCE(array_length(v_headed_dept_ids, 1), 0) > 0;

    IF v_is_dept_head AND v_caller_role NOT IN ('hr', 'admin') THEN
        IF v_old_row.assignee_id IS NOT NULL THEN
            SELECT manager_id, department_id
            INTO v_cur_assignee_mgr, v_cur_assignee_dept
            FROM public.employees
            WHERE id = v_old_row.assignee_id;
        END IF;
        SELECT manager_id, department_id
        INTO v_creator_mgr, v_creator_dept
        FROM public.employees
        WHERE id = v_old_row.creator_id;

        v_in_caller_task_dept :=
            (v_old_row.department_id IS NOT NULL AND v_old_row.department_id = ANY(v_headed_dept_ids))
            OR (v_old_row.department_ids && v_headed_dept_ids);

        IF v_old_row.project_id IS NOT NULL THEN
            SELECT EXISTS (
                SELECT 1
                FROM public.projects p
                WHERE p.id = v_old_row.project_id
                  AND p.organization_id = v_org_id
                  AND (
                      p.incharge_id = v_caller_id
                      OR (
                          (p.incharge_id IS NULL OR COALESCE(array_length(p.department_ids, 1), 0) > 1)
                          AND (
                              p.department_id = ANY(v_headed_dept_ids)
                              OR p.department_ids && v_headed_dept_ids
                          )
                      )
                  )
            ) INTO v_in_caller_project;
        END IF;

        IF v_old_row.creator_id IS DISTINCT FROM v_caller_id
           AND v_old_row.assignee_id IS DISTINCT FROM v_caller_id
           AND NOT v_in_caller_task_dept
           AND NOT v_in_caller_project
           AND (v_cur_assignee_dept IS NULL OR NOT (v_cur_assignee_dept = ANY(v_headed_dept_ids)))
           AND (v_creator_dept IS NULL OR NOT (v_creator_dept = ANY(v_headed_dept_ids)))
           AND v_cur_assignee_mgr IS DISTINCT FROM v_caller_id
           AND v_creator_mgr IS DISTINCT FROM v_caller_id THEN
            RAISE EXCEPTION 'Forbidden: Department heads can only reassign tasks within their department or assigned projects.' USING ERRCODE = '42501';
        END IF;
    ELSIF v_caller_role IN ('employee', 'team_lead') THEN
        IF p_assignee_id IS DISTINCT FROM v_caller_id THEN
            RAISE EXCEPTION 'Forbidden: Employees can only assign tasks to themselves.' USING ERRCODE = '42501';
        END IF;
        IF v_old_row.assignee_id IS NOT NULL THEN
            RAISE EXCEPTION 'Forbidden: Employees cannot reassign tasks that are already assigned.' USING ERRCODE = '42501';
        END IF;
    ELSIF v_caller_role = 'manager' THEN
        IF v_old_row.assignee_id IS NOT NULL THEN
            SELECT manager_id INTO v_cur_assignee_mgr FROM public.employees WHERE id = v_old_row.assignee_id;
        END IF;
        SELECT manager_id INTO v_creator_mgr FROM public.employees WHERE id = v_old_row.creator_id;

        IF v_old_row.creator_id IS DISTINCT FROM v_caller_id
           AND v_old_row.assignee_id IS DISTINCT FROM v_caller_id
           AND v_cur_assignee_mgr IS DISTINCT FROM v_caller_id
           AND v_creator_mgr IS DISTINCT FROM v_caller_id THEN
            RAISE EXCEPTION 'Forbidden: Managers can only assign or reassign tasks within their team.' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF p_assignee_id IS NOT NULL THEN
        SELECT e.manager_id, e.department_id
        INTO v_new_assignee_mgr, v_new_assignee_dept
        FROM public.employees e
        JOIN public.organization_members om
          ON om.user_id = e.id
         AND om.organization_id = e.organization_id
         AND om.status = 'active'
        WHERE e.id = p_assignee_id
          AND e.organization_id = v_org_id
          AND e.status = 'active';

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Forbidden: Target assignee must be an active member of caller organization.' USING ERRCODE = '42501';
        END IF;

        IF v_is_dept_head AND v_caller_role NOT IN ('hr', 'admin') THEN
            IF p_assignee_id IS DISTINCT FROM v_caller_id
               AND (v_new_assignee_dept IS NULL OR NOT (v_new_assignee_dept = ANY(v_headed_dept_ids))) THEN
                RAISE EXCEPTION 'Forbidden: Department heads can only assign tasks to members of their department.' USING ERRCODE = '42501';
            END IF;
        ELSIF v_caller_role = 'manager'
           AND p_assignee_id IS DISTINCT FROM v_caller_id
           AND v_new_assignee_mgr IS DISTINCT FROM v_caller_id THEN
            RAISE EXCEPTION 'Forbidden: Managers can only assign tasks to themselves or direct reports.' USING ERRCODE = '42501';
        END IF;
    END IF;

    UPDATE public.tasks
    SET assignee_id = p_assignee_id,
        updated_at = pg_catalog.now()
    WHERE id = p_task_id
    RETURNING * INTO v_new_row;

    INSERT INTO public.task_events (
        organization_id, task_id, actor_id, event_type, old_assignee_id, new_assignee_id, metadata
    ) VALUES (
        v_org_id, p_task_id, v_caller_id, 'assigned', v_old_row.assignee_id, p_assignee_id,
        jsonb_build_object('previous_assignee_id', v_old_row.assignee_id, 'new_assignee_id', p_assignee_id)
    );

    INSERT INTO public.audit_logs (
        organization_id, actor_id, action, table_name, record_id, old_data, new_data
    ) VALUES (
        v_org_id, v_caller_id, 'TASK_ASSIGNED', 'tasks', p_task_id, to_jsonb(v_old_row), to_jsonb(v_new_row)
    );

    IF p_assignee_id IS NOT NULL
       AND p_assignee_id IS DISTINCT FROM v_old_row.assignee_id
       AND p_assignee_id IS DISTINCT FROM v_caller_id THEN
        INSERT INTO public.notifications (
            organization_id, user_id, type, title, body, link, metadata
        ) VALUES (
            v_org_id,
            p_assignee_id,
            'task_assigned',
            'Task Assigned to You',
            'Task "' || v_new_row.title || '" has been assigned to you.',
            '/tasks?task=' || p_task_id::text,
            jsonb_build_object('task_id', p_task_id, 'assigned_by', v_caller_id, 'due_date', v_new_row.due_date)
        );
    END IF;

    RETURN jsonb_build_object('success', true, 'task', to_jsonb(v_new_row));
END;
$$;

REVOKE ALL ON FUNCTION public.assign_task(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_task(UUID, UUID) TO authenticated;

-- D. provision_invited_employee (drop legacy 13-arg overload; 14-arg service_role-only)
DROP FUNCTION IF EXISTS public.provision_invited_employee(
    UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, UUID, INTEGER, INTEGER[], INTEGER
);

CREATE OR REPLACE FUNCTION public.provision_invited_employee(
    p_user_id UUID,
    p_organization_id UUID,
    p_email TEXT,
    p_full_name TEXT,
    p_role TEXT DEFAULT 'employee',
    p_work_mode TEXT DEFAULT 'remote',
    p_timezone TEXT DEFAULT 'Asia/Kolkata',
    p_department_id UUID DEFAULT NULL,
    p_manager_id UUID DEFAULT NULL,
    p_primary_location_id UUID DEFAULT NULL,
    p_work_target_minutes INTEGER DEFAULT 480,
    p_expected_office_days INTEGER[] DEFAULT '{1,2,3,4,5}',
    p_required_office_days_per_week INTEGER DEFAULT 0,
    p_employment_category TEXT DEFAULT 'full_time'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_existing_member_org UUID;
    v_existing_emp_org UUID;
    v_emp_number TEXT;
BEGIN
    IF p_role NOT IN ('employee', 'team_lead', 'manager', 'hr', 'admin') THEN
        RAISE EXCEPTION 'Invalid role: %', p_role USING ERRCODE = '22023';
    END IF;

    IF p_work_mode NOT IN ('remote', 'office', 'hybrid') THEN
        RAISE EXCEPTION 'Invalid work mode: %', p_work_mode USING ERRCODE = '22023';
    END IF;

    IF p_employment_category NOT IN ('full_time', 'part_time', 'contract', 'intern') THEN
        RAISE EXCEPTION 'Invalid employment category: %', p_employment_category USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = p_organization_id) THEN
        RAISE EXCEPTION 'Organization not found.' USING ERRCODE = '02000';
    END IF;

    SELECT organization_id INTO v_existing_member_org
    FROM public.organization_members
    WHERE user_id = p_user_id
    ORDER BY CASE WHEN organization_id = p_organization_id THEN 0 ELSE 1 END
    LIMIT 1;

    IF v_existing_member_org IS NOT NULL AND v_existing_member_org IS DISTINCT FROM p_organization_id THEN
        RAISE EXCEPTION 'Cross-tenant violation: User already belongs to another organization.' USING ERRCODE = '42501';
    END IF;

    SELECT organization_id INTO v_existing_emp_org
    FROM public.employees
    WHERE id = p_user_id;

    IF v_existing_emp_org IS NOT NULL AND v_existing_emp_org IS DISTINCT FROM p_organization_id THEN
        RAISE EXCEPTION 'Cross-tenant violation: Employee already belongs to another organization.' USING ERRCODE = '42501';
    END IF;

    BEGIN
        v_emp_number := public.generate_next_employee_number(p_employment_category);
    EXCEPTION WHEN undefined_function THEN
        v_emp_number := NULL;
    END;

    INSERT INTO public.organization_members (
        organization_id, user_id, role, department_id, status
    ) VALUES (
        p_organization_id, p_user_id, p_role, p_department_id, 'active'
    ) ON CONFLICT (organization_id, user_id) DO UPDATE
    SET role = EXCLUDED.role,
        department_id = EXCLUDED.department_id,
        status = 'active',
        updated_at = pg_catalog.now();

    INSERT INTO public.employees (
        id,
        organization_id,
        email,
        full_name,
        work_mode,
        timezone,
        department_id,
        manager_id,
        primary_location_id,
        work_target_minutes,
        expected_office_days,
        required_office_days_per_week,
        employment_category,
        employee_number,
        status
    ) VALUES (
        p_user_id,
        p_organization_id,
        p_email,
        p_full_name,
        p_work_mode,
        p_timezone,
        p_department_id,
        p_manager_id,
        p_primary_location_id,
        p_work_target_minutes,
        p_expected_office_days,
        p_required_office_days_per_week,
        p_employment_category,
        v_emp_number,
        'active'
    ) ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        full_name = EXCLUDED.full_name,
        work_mode = EXCLUDED.work_mode,
        timezone = EXCLUDED.timezone,
        department_id = EXCLUDED.department_id,
        manager_id = EXCLUDED.manager_id,
        primary_location_id = EXCLUDED.primary_location_id,
        work_target_minutes = EXCLUDED.work_target_minutes,
        expected_office_days = EXCLUDED.expected_office_days,
        required_office_days_per_week = EXCLUDED.required_office_days_per_week,
        employment_category = EXCLUDED.employment_category,
        status = 'active',
        updated_at = pg_catalog.now()
    WHERE public.employees.organization_id = p_organization_id;

    IF p_employment_category = 'intern' AND to_regclass('public.internships') IS NOT NULL THEN
        INSERT INTO public.internships (
            organization_id, employee_id, mentor_id, start_date, end_date, duration_months, status
        ) VALUES (
            p_organization_id, p_user_id, p_manager_id, CURRENT_DATE, CURRENT_DATE + INTERVAL '3 months', 3, 'Active'
        ) ON CONFLICT (employee_id) DO NOTHING;
    END IF;

    IF to_regclass('public.employee_career_history') IS NOT NULL THEN
        INSERT INTO public.employee_career_history (
            organization_id, employee_id, event_type, new_department_id, new_manager_id, new_category, effective_date, notes
        ) VALUES (
            p_organization_id, p_user_id, 'JOINED', p_department_id, p_manager_id, p_employment_category, CURRENT_DATE, 'Initial employment provisioning'
        );
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'user_id', p_user_id,
        'employee_number', v_emp_number,
        'role', p_role,
        'employment_category', p_employment_category
    );
END;
$$;

REVOKE ALL ON FUNCTION public.provision_invited_employee(
    UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, UUID, INTEGER, INTEGER[], INTEGER, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_invited_employee(
    UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, UUID, INTEGER, INTEGER[], INTEGER, TEXT
) TO service_role;

-- E. approve_permission_request (hardened: org-scoped, separation of duties, valid notifications.body column)
CREATE OR REPLACE FUNCTION public.approve_permission_request(
    p_request_id UUID,
    p_review_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_caller_id UUID;
    v_caller_role TEXT;
    v_caller_org UUID;
    v_caller_aal TEXT;
    v_req RECORD;
    v_authorized BOOLEAN := FALSE;
BEGIN
    v_caller_id := (SELECT auth.uid());
    IF v_caller_id IS NULL OR NOT public.is_active_org_member() THEN
        RAISE EXCEPTION 'Forbidden: Active organization membership required.' USING ERRCODE = '42501';
    END IF;

    v_caller_role := public.current_user_role();
    v_caller_org := public.current_org_id();

    IF v_caller_role IN ('hr', 'admin') THEN
        v_caller_aal := COALESCE((SELECT (auth.jwt())->>'aal'), 'aal1');
        IF v_caller_aal IS DISTINCT FROM 'aal2' THEN
            RAISE EXCEPTION 'MFA AAL2 verification required for HR/Admin permission approval.' USING ERRCODE = '42501';
        END IF;
    END IF;

    SELECT * INTO v_req
    FROM public.permission_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF v_req IS NULL THEN
        RAISE EXCEPTION 'Permission request not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_req.organization_id IS DISTINCT FROM v_caller_org THEN
        RAISE EXCEPTION 'Forbidden: Permission request belongs to another organization.' USING ERRCODE = '42501';
    END IF;

    IF v_req.status IS DISTINCT FROM 'pending' THEN
        RAISE EXCEPTION 'Permission request is not pending.' USING ERRCODE = '22023';
    END IF;

    IF v_req.employee_id = v_caller_id THEN
        RAISE EXCEPTION 'Separation of duties: Cannot approve your own permission request.' USING ERRCODE = '42501';
    END IF;

    IF v_caller_role IN ('hr', 'admin') THEN
        v_authorized := TRUE;
    ELSIF public.can_approve_for_in_org(v_caller_id, v_req.employee_id, v_caller_org) THEN
        v_authorized := TRUE;
    ELSIF v_caller_role = 'team_lead' AND EXISTS (
        SELECT 1
        FROM public.teams t
        JOIN public.team_members tm ON tm.team_id = t.id
        WHERE t.organization_id = v_caller_org
          AND t.team_lead_id = v_caller_id
          AND tm.employee_id = v_req.employee_id
    ) THEN
        v_authorized := TRUE;
    END IF;

    IF NOT v_authorized THEN
        RAISE EXCEPTION 'Forbidden: Not authorized to approve permissions for this employee.' USING ERRCODE = '42501';
    END IF;

    UPDATE public.permission_requests
    SET status = 'approved',
        reviewed_by = v_caller_id,
        reviewed_at = pg_catalog.now(),
        review_note = NULLIF(pg_catalog.btrim(COALESCE(p_review_note, '')), ''),
        updated_at = pg_catalog.now()
    WHERE id = p_request_id
      AND status = 'pending';

    INSERT INTO public.notifications (
        organization_id, user_id, type, title, body, link, metadata
    ) VALUES (
        v_req.organization_id,
        v_req.employee_id,
        'request_approved',
        'Permission Request Approved',
        'Your permission request for ' || v_req.permission_date::text || ' (' || v_req.duration_minutes || ' mins) was approved.',
        '/requests',
        jsonb_build_object('permission_request_id', p_request_id, 'reviewed_by', v_caller_id)
    );

    RETURN jsonb_build_object('success', true, 'request_id', p_request_id, 'status', 'approved');
END;
$$;

REVOKE ALL ON FUNCTION public.approve_permission_request(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_permission_request(UUID, TEXT) TO authenticated;

-- F. service_review_leave_request (20261128000001)
CREATE OR REPLACE FUNCTION public.service_review_leave_request(
    p_actor_id UUID,
    p_organization_id UUID,
    p_request_id UUID,
    p_action TEXT,
    p_review_note TEXT,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_existing_idemp RECORD;
    v_actor_role TEXT;
    v_request RECORD;
    v_target_emp RECORD;
    v_p_start DATE;
    v_p_end DATE;
    v_balance RECORD;
    v_locked BOOLEAN := FALSE;
    v_punched BOOLEAN := FALSE;
    v_weekly_offs INTEGER[] := '{0, 6}'::INTEGER[];
    v_curr DATE;
    v_dow INTEGER;
    v_other_approvers_count INTEGER := 0;
    v_has_active_manager BOOLEAN := FALSE;
    v_can_approve BOOLEAN := FALSE;
    v_target_status TEXT;
    v_result JSONB;
BEGIN
    IF p_action NOT IN ('approve', 'reject') THEN
        RAISE EXCEPTION 'Invalid action: %', p_action USING ERRCODE = '22023';
    END IF;

    IF p_review_note IS NULL OR char_length(pg_catalog.btrim(p_review_note)) < 5 THEN
        RAISE EXCEPTION 'A decision note of at least 5 characters is required.' USING ERRCODE = '22023';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_body INTO v_existing_idemp
        FROM public.idempotency_keys
        WHERE key = p_idempotency_key
          AND user_id = p_actor_id
          AND endpoint = '/api/leave/review';
        IF FOUND THEN
            RETURN v_existing_idemp.response_body || jsonb_build_object('idempotent_replay', true);
        END IF;
    END IF;

    SELECT om.role INTO v_actor_role
    FROM public.organization_members om
    WHERE om.user_id = p_actor_id
      AND om.organization_id = p_organization_id
      AND om.status = 'active'
    LIMIT 1;

    IF v_actor_role IS NULL THEN
        RAISE EXCEPTION 'Forbidden: Active organization membership required.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_request
    FROM public.leave_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF v_request IS NULL THEN
        RAISE EXCEPTION 'Leave request not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_request.organization_id IS DISTINCT FROM p_organization_id THEN
        RAISE EXCEPTION 'Forbidden: Leave request belongs to another organization.' USING ERRCODE = '42501';
    END IF;

    IF v_request.status IS DISTINCT FROM 'pending' THEN
        RAISE EXCEPTION 'Conflict: Leave request has already been %.', v_request.status USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_target_emp
    FROM public.employees
    WHERE id = v_request.employee_id
      AND organization_id = p_organization_id;

    IF v_request.employee_id = p_actor_id THEN
        IF v_actor_role = 'admin' THEN
            SELECT COUNT(*) INTO v_other_approvers_count
            FROM public.organization_members
            WHERE organization_id = p_organization_id
              AND user_id IS DISTINCT FROM p_actor_id
              AND status = 'active'
              AND role IN ('admin', 'hr');

            IF v_target_emp.manager_id IS NOT NULL THEN
                SELECT EXISTS (
                    SELECT 1 FROM public.organization_members
                    WHERE organization_id = p_organization_id
                      AND user_id = v_target_emp.manager_id
                      AND status = 'active'
                ) INTO v_has_active_manager;
            END IF;

            IF v_other_approvers_count = 0 AND NOT v_has_active_manager THEN
                v_can_approve := TRUE;
            ELSE
                RAISE EXCEPTION 'Separation of duties: You cannot approve or reject your own leave request.' USING ERRCODE = '42501';
            END IF;
        ELSE
            RAISE EXCEPTION 'Separation of duties: You cannot approve or reject your own leave request.' USING ERRCODE = '42501';
        END IF;
    ELSE
        v_can_approve := public.can_approve_for_in_org(p_actor_id, v_request.employee_id, p_organization_id);
        IF NOT v_can_approve THEN
            RAISE EXCEPTION 'Forbidden: You are not authorized or delegated to review leave for this employee.' USING ERRCODE = '42501';
        END IF;
    END IF;

    v_target_status := CASE WHEN p_action = 'approve' THEN 'approved' ELSE 'rejected' END;

    IF p_action = 'approve' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.attendance_days
            WHERE organization_id = p_organization_id
              AND employee_id = v_request.employee_id
              AND work_date BETWEEN v_request.start_date AND v_request.end_date
              AND locked = TRUE
        ) INTO v_locked;

        IF v_locked THEN
            RAISE EXCEPTION 'Cannot approve leave: selected dates include a locked attendance period.' USING ERRCODE = '22023';
        END IF;

        IF v_target_emp.primary_location_id IS NOT NULL THEN
            SELECT weekly_off_days INTO v_weekly_offs
            FROM public.locations
            WHERE id = v_target_emp.primary_location_id;
        END IF;
        IF v_weekly_offs IS NULL THEN
            SELECT weekly_off_days INTO v_weekly_offs
            FROM public.attendance_policies
            WHERE organization_id = p_organization_id
            LIMIT 1;
        END IF;
        IF v_weekly_offs IS NULL THEN
            v_weekly_offs := '{0, 6}'::INTEGER[];
        END IF;

        v_curr := v_request.start_date;
        WHILE v_curr <= v_request.end_date LOOP
            v_dow := EXTRACT(DOW FROM v_curr)::INTEGER;
            IF NOT (v_dow = ANY(v_weekly_offs)) THEN
                SELECT EXISTS (
                    SELECT 1 FROM public.attendance_sessions
                    WHERE organization_id = p_organization_id
                      AND employee_id = v_request.employee_id
                      AND work_date = v_curr
                ) INTO v_punched;

                IF v_punched AND v_request.day_part = 'full' THEN
                    RAISE EXCEPTION 'Employee already has attendance logged on %: cannot approve full-day leave.', v_curr USING ERRCODE = '22023';
                END IF;
            END IF;
            v_curr := v_curr + 1;
        END LOOP;

        SELECT period_start, period_end INTO v_p_start, v_p_end
        FROM public.get_organization_leave_period(p_organization_id, v_request.start_date);

        SELECT * INTO v_balance
        FROM public.leave_balances
        WHERE organization_id = p_organization_id
          AND employee_id = v_request.employee_id
          AND leave_type_id = v_request.leave_type_id
          AND period_start = v_p_start
          AND period_end = v_p_end
        FOR UPDATE;

        IF v_balance IS NOT NULL THEN
            IF (v_balance.allocated + v_balance.carried_forward + v_balance.adjusted - v_balance.used) < v_request.total_days THEN
                RAISE EXCEPTION 'Insufficient leave balance. Available: %, Requested: %',
                    (v_balance.allocated + v_balance.carried_forward + v_balance.adjusted - v_balance.used),
                    v_request.total_days
                    USING ERRCODE = '22023';
            END IF;

            UPDATE public.leave_balances
            SET used = used + v_request.total_days,
                updated_at = pg_catalog.now()
            WHERE id = v_balance.id;

            INSERT INTO public.leave_balance_adjustments (
                organization_id, employee_id, leave_type_id, adjusted_by, amount, reason, idempotency_key
            ) VALUES (
                p_organization_id,
                v_request.employee_id,
                v_request.leave_type_id,
                p_actor_id,
                -v_request.total_days,
                'Leave approved: ' || p_request_id::text,
                'leave_approve:' || p_request_id::text
            )
            ON CONFLICT (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;
        END IF;
    END IF;

    UPDATE public.leave_requests
    SET status = v_target_status,
        review_note = pg_catalog.btrim(p_review_note),
        reviewed_by = p_actor_id,
        reviewed_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE id = p_request_id
      AND status = 'pending';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Conflict: Leave request state changed concurrently.' USING ERRCODE = 'P0001';
    END IF;

    IF p_action = 'approve' THEN
        v_curr := v_request.start_date;
        WHILE v_curr <= v_request.end_date LOOP
            PERFORM public.recalculate_day(v_request.employee_id, v_curr);
            v_curr := v_curr + 1;
        END LOOP;
    END IF;

    INSERT INTO public.audit_logs (
        organization_id, actor_id, action, table_name, record_id, old_data, new_data
    ) VALUES (
        p_organization_id,
        p_actor_id,
        CASE WHEN p_action = 'approve' THEN 'LEAVE_APPROVED' ELSE 'LEAVE_REJECTED' END,
        'leave_requests',
        p_request_id,
        jsonb_build_object('status', v_request.status),
        jsonb_build_object(
            'status', v_target_status,
            'total_days', v_request.total_days,
            'review_note', pg_catalog.btrim(p_review_note),
            'reviewed_by', p_actor_id,
            'reviewed_at', pg_catalog.now()
        )
    );

    v_result := jsonb_build_object(
        'success', true,
        'status', v_target_status,
        'review_note', pg_catalog.btrim(p_review_note),
        'employee_id', v_request.employee_id,
        'start_date', v_request.start_date,
        'end_date', v_request.end_date
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.idempotency_keys (key, user_id, endpoint, organization_id, response_body, response_status)
        VALUES (p_idempotency_key, p_actor_id, '/api/leave/review', p_organization_id, v_result, 200)
        ON CONFLICT (key) DO NOTHING;
    END IF;

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.service_review_leave_request(UUID, UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_review_leave_request(UUID, UUID, UUID, TEXT, TEXT, TEXT) TO service_role;

-- G. service_review_regularization_request (20261128000001)
CREATE OR REPLACE FUNCTION public.service_review_regularization_request(
    p_actor_id UUID,
    p_organization_id UUID,
    p_request_id UUID,
    p_action TEXT,
    p_review_note TEXT,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_existing_idemp RECORD;
    v_actor_role TEXT;
    v_req RECORD;
    v_emp_org UUID;
    v_locked BOOLEAN := FALSE;
    v_target_status TEXT;
    v_old_day JSONB;
    v_new_day JSONB;
    v_result JSONB;
BEGIN
    IF p_action NOT IN ('approve', 'reject') THEN
        RAISE EXCEPTION 'Invalid action: %', p_action USING ERRCODE = '22023';
    END IF;

    IF p_review_note IS NULL OR char_length(pg_catalog.btrim(p_review_note)) < 5 THEN
        RAISE EXCEPTION 'A decision note of at least 5 characters is required.' USING ERRCODE = '22023';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT response_body INTO v_existing_idemp
        FROM public.idempotency_keys
        WHERE key = p_idempotency_key
          AND user_id = p_actor_id
          AND endpoint = '/api/requests/review';
        IF FOUND THEN
            RETURN v_existing_idemp.response_body || jsonb_build_object('idempotent_replay', true);
        END IF;
    END IF;

    SELECT om.role INTO v_actor_role
    FROM public.organization_members om
    WHERE om.user_id = p_actor_id
      AND om.organization_id = p_organization_id
      AND om.status = 'active'
    LIMIT 1;

    IF v_actor_role IS NULL THEN
        RAISE EXCEPTION 'Forbidden: Active organization membership required.' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_req
    FROM public.regularization_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF v_req IS NULL THEN
        RAISE EXCEPTION 'Regularization request not found.' USING ERRCODE = 'P0002';
    END IF;

    SELECT organization_id INTO v_emp_org
    FROM public.employees
    WHERE id = v_req.employee_id;

    IF COALESCE(v_req.organization_id, v_emp_org) IS DISTINCT FROM p_organization_id THEN
        RAISE EXCEPTION 'Forbidden: Regularization request belongs to another organization.' USING ERRCODE = '42501';
    END IF;

    IF v_req.status IS DISTINCT FROM 'pending' THEN
        RAISE EXCEPTION 'Conflict: Regularization request has already been %.', v_req.status USING ERRCODE = 'P0001';
    END IF;

    IF v_req.employee_id = p_actor_id THEN
        RAISE EXCEPTION 'Separation of duties: You cannot approve or reject your own request.' USING ERRCODE = '42501';
    END IF;

    IF NOT public.can_approve_for_in_org(p_actor_id, v_req.employee_id, p_organization_id) THEN
        RAISE EXCEPTION 'Forbidden: You are not authorized or delegated to review requests for this employee.' USING ERRCODE = '42501';
    END IF;

    v_target_status := CASE WHEN p_action = 'approve' THEN 'approved' ELSE 'rejected' END;

    IF p_action = 'approve' THEN
        IF v_req.requested_in IS NULL OR v_req.requested_out IS NULL OR v_req.requested_out <= v_req.requested_in THEN
            RAISE EXCEPTION 'Invalid regularization timestamps: check-out must be after check-in.' USING ERRCODE = '22023';
        END IF;

        SELECT EXISTS (
            SELECT 1 FROM public.attendance_days
            WHERE organization_id = p_organization_id
              AND employee_id = v_req.employee_id
              AND work_date = v_req.work_date
              AND locked = TRUE
        ) INTO v_locked;

        IF v_locked THEN
            RAISE EXCEPTION 'Cannot approve regularization: attendance day % is locked.', v_req.work_date USING ERRCODE = '22023';
        END IF;

        SELECT to_jsonb(ad.*) INTO v_old_day
        FROM public.attendance_days ad
        WHERE employee_id = v_req.employee_id AND work_date = v_req.work_date;

        INSERT INTO public.attendance_sessions (
            organization_id, employee_id, work_date, check_in_at, check_out_at, source, note
        ) VALUES (
            p_organization_id,
            v_req.employee_id,
            v_req.work_date,
            v_req.requested_in,
            v_req.requested_out,
            'manual',
            'Regularized: ' || COALESCE(v_req.reason, '')
        );
    END IF;

    UPDATE public.regularization_requests
    SET status = v_target_status,
        review_note = pg_catalog.btrim(p_review_note),
        reviewed_by = p_actor_id,
        reviewed_at = pg_catalog.now()
    WHERE id = p_request_id
      AND status = 'pending';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Conflict: Regularization request state changed concurrently.' USING ERRCODE = 'P0001';
    END IF;

    IF p_action = 'approve' THEN
        PERFORM public.recalculate_day(v_req.employee_id, v_req.work_date);

        SELECT to_jsonb(ad.*) INTO v_new_day
        FROM public.attendance_days ad
        WHERE employee_id = v_req.employee_id AND work_date = v_req.work_date;
    END IF;

    INSERT INTO public.audit_logs (
        organization_id, actor_id, action, table_name, record_id, old_data, new_data
    ) VALUES (
        p_organization_id,
        p_actor_id,
        CASE WHEN p_action = 'approve' THEN 'REGULARIZATION_APPROVED' ELSE 'REGULARIZATION_REJECTED' END,
        'regularization_requests',
        p_request_id,
        jsonb_build_object('status', v_req.status, 'day', v_old_day),
        jsonb_build_object(
            'status', v_target_status,
            'review_note', pg_catalog.btrim(p_review_note),
            'reviewed_by', p_actor_id,
            'reviewed_at', pg_catalog.now(),
            'day', v_new_day
        )
    );

    v_result := jsonb_build_object(
        'success', true,
        'status', v_target_status,
        'review_note', pg_catalog.btrim(p_review_note),
        'employee_id', v_req.employee_id,
        'work_date', v_req.work_date,
        'total_minutes', COALESCE((v_new_day->>'total_minutes')::integer, NULL)
    );

    IF p_idempotency_key IS NOT NULL THEN
        INSERT INTO public.idempotency_keys (key, user_id, endpoint, organization_id, response_body, response_status)
        VALUES (p_idempotency_key, p_actor_id, '/api/requests/review', p_organization_id, v_result, 200)
        ON CONFLICT (key) DO NOTHING;
    END IF;

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.service_review_regularization_request(UUID, UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_review_regularization_request(UUID, UUID, UUID, TEXT, TEXT, TEXT) TO service_role;

-- H. service_accrue_org_leave_balances (20261128000001)
CREATE OR REPLACE FUNCTION public.service_accrue_org_leave_balances(
    p_organization_id UUID,
    p_year INTEGER,
    p_month INTEGER,
    p_batch_limit INTEGER DEFAULT 100,
    p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ref_date DATE;
    v_p_start DATE;
    v_p_end DATE;
    v_year_month TEXT;
    v_emp RECORD;
    v_lt RECORD;
    v_credit NUMERIC(5, 2);
    v_idemp_key TEXT;
    v_inserted BOOLEAN;
    v_emp_count INTEGER := 0;
    v_processed INTEGER := 0;
    v_skipped INTEGER := 0;
    v_credited_ids UUID[] := '{}';
BEGIN
    v_ref_date := make_date(p_year, p_month, 1);
    v_year_month := to_char(v_ref_date, 'YYYY-MM');

    SELECT period_start, period_end INTO v_p_start, v_p_end
    FROM public.get_organization_leave_period(p_organization_id, v_ref_date);

    FOR v_emp IN
        SELECT id
        FROM public.employees
        WHERE organization_id = p_organization_id
          AND status = 'active'
        ORDER BY created_at ASC, id ASC
        LIMIT GREATEST(COALESCE(p_batch_limit, 100), 1)
        OFFSET GREATEST(COALESCE(p_offset, 0), 0)
    LOOP
        v_emp_count := v_emp_count + 1;

        FOR v_lt IN
            SELECT
                lt.id AS leave_type_id,
                lt.code,
                lp.yearly_quota,
                lp.monthly_cap
            FROM public.leave_types lt
            LEFT JOIN public.leave_policies lp
              ON lp.organization_id = lt.organization_id
             AND lp.leave_type_id = lt.id
            WHERE lt.organization_id = p_organization_id
              AND lt.is_active = TRUE
              AND lt.is_paid = TRUE
        LOOP
            v_credit := CASE
                WHEN v_lt.monthly_cap IS NOT NULL AND v_lt.monthly_cap > 0 THEN LEAST(v_lt.monthly_cap, COALESCE(NULLIF(ROUND(COALESCE(v_lt.yearly_quota, 12) / 12.0, 2), 0), 1.0))
                WHEN v_lt.yearly_quota IS NOT NULL AND v_lt.yearly_quota > 0 THEN ROUND(v_lt.yearly_quota / 12.0, 2)
                ELSE 1.0
            END;

            IF v_credit <= 0 THEN
                v_skipped := v_skipped + 1;
                CONTINUE;
            END IF;

            v_idemp_key := format('monthly_accrual:%s:%s:%s:%s', v_year_month, p_organization_id, v_emp.id, v_lt.leave_type_id);

            BEGIN
                INSERT INTO public.leave_balance_adjustments (
                    organization_id, employee_id, leave_type_id, adjusted_by, amount, reason, idempotency_key
                ) VALUES (
                    p_organization_id,
                    v_emp.id,
                    v_lt.leave_type_id,
                    v_emp.id,
                    v_credit,
                    format('Automated monthly %s allocation for %s', v_lt.code, v_year_month),
                    v_idemp_key
                );
                v_inserted := TRUE;
            EXCEPTION WHEN unique_violation THEN
                v_inserted := FALSE;
            END;

            IF NOT v_inserted THEN
                v_skipped := v_skipped + 1;
                CONTINUE;
            END IF;

            INSERT INTO public.leave_balances (
                organization_id, employee_id, leave_type_id, period_start, period_end, allocated, used, carried_forward, adjusted
            ) VALUES (
                p_organization_id, v_emp.id, v_lt.leave_type_id, v_p_start, v_p_end, v_credit, 0, 0, 0
            )
            ON CONFLICT (organization_id, employee_id, leave_type_id, period_start, period_end)
            DO UPDATE SET
                allocated = public.leave_balances.allocated + EXCLUDED.allocated,
                updated_at = pg_catalog.now();

            v_processed := v_processed + 1;
            IF NOT (v_emp.id = ANY(v_credited_ids)) THEN
                v_credited_ids := array_append(v_credited_ids, v_emp.id);
            END IF;
        END LOOP;
    END LOOP;

    RETURN jsonb_build_object(
        'batch_employees', v_emp_count,
        'processed', v_processed,
        'skipped', v_skipped,
        'credited_employee_ids', to_jsonb(v_credited_ids),
        'year_month', v_year_month
    );
END;
$$;

REVOKE ALL ON FUNCTION public.service_accrue_org_leave_balances(UUID, INTEGER, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.service_accrue_org_leave_balances(UUID, INTEGER, INTEGER, INTEGER, INTEGER) TO service_role;

-- I. Restore AAL2 enforcement in hr_adjust_balance (clears temporary 20261204000001 relaxation)
CREATE OR REPLACE FUNCTION public.hr_adjust_balance(
    p_employee_id UUID,
    p_leave_type_id UUID,
    p_amount NUMERIC,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_caller_id UUID;
    v_caller_role TEXT;
    v_caller_aal TEXT;
    v_caller_org UUID;
    v_p_start DATE;
    v_p_end DATE;
    v_bal_id UUID;
    v_adj_id UUID;
    v_old_adj NUMERIC := 0;
BEGIN
    v_caller_id := (SELECT auth.uid());
    IF v_caller_id IS NULL OR NOT public.is_active_org_member() THEN
        RAISE EXCEPTION 'Forbidden: Active organization membership required.' USING ERRCODE = '42501';
    END IF;

    v_caller_role := public.current_user_role();
    IF v_caller_role IS NULL OR v_caller_role NOT IN ('hr', 'admin') THEN
        RAISE EXCEPTION 'Forbidden: Only HR and Admins can adjust leave balances.' USING ERRCODE = '42501';
    END IF;

    v_caller_aal := COALESCE((SELECT (auth.jwt())->>'aal'), 'aal1');
    IF v_caller_aal IS DISTINCT FROM 'aal2' THEN
        RAISE EXCEPTION 'MFA AAL2 verification required to adjust leave balances.' USING ERRCODE = '42501';
    END IF;

    v_caller_org := public.current_org_id();

    IF p_employee_id = v_caller_id THEN
        RAISE EXCEPTION 'Separation of duties: HR and Admins cannot adjust their own leave balance.' USING ERRCODE = '42501';
    END IF;

    IF p_employee_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.employees WHERE id = p_employee_id AND organization_id = v_caller_org
    ) THEN
        RAISE EXCEPTION 'Employee does not belong to caller organization.' USING ERRCODE = '22023';
    END IF;

    IF p_leave_type_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.leave_types WHERE id = p_leave_type_id AND organization_id = v_caller_org
    ) THEN
        RAISE EXCEPTION 'Cross-tenant violation: Leave type does not belong to caller organization.' USING ERRCODE = '42501';
    END IF;

    SELECT period_start, period_end INTO v_p_start, v_p_end
    FROM public.get_organization_leave_period(v_caller_org, CURRENT_DATE);

    SELECT id, adjusted INTO v_bal_id, v_old_adj
    FROM public.leave_balances
    WHERE organization_id = v_caller_org
      AND employee_id = p_employee_id
      AND leave_type_id = p_leave_type_id
      AND period_start = v_p_start
      AND period_end = v_p_end
    FOR UPDATE;

    IF v_bal_id IS NULL THEN
        INSERT INTO public.leave_balances (
            organization_id, employee_id, leave_type_id, period_start, period_end, allocated, adjusted
        ) VALUES (
            v_caller_org, p_employee_id, p_leave_type_id, v_p_start, v_p_end, 0, p_amount
        ) RETURNING id INTO v_bal_id;
    ELSE
        UPDATE public.leave_balances
        SET adjusted = adjusted + p_amount,
            updated_at = pg_catalog.now()
        WHERE id = v_bal_id;
    END IF;

    INSERT INTO public.leave_balance_adjustments (
        organization_id, employee_id, leave_type_id, adjusted_by, amount, reason
    ) VALUES (
        v_caller_org, p_employee_id, p_leave_type_id, v_caller_id, p_amount, p_reason
    ) RETURNING id INTO v_adj_id;

    INSERT INTO public.audit_logs (
        organization_id, actor_id, action, table_name, record_id, old_data, new_data
    ) VALUES (
        v_caller_org, v_caller_id, 'LEAVE_BALANCE_ADJUSTED', 'leave_balances', v_bal_id,
        jsonb_build_object('adjusted', v_old_adj),
        jsonb_build_object('adjusted', v_old_adj + p_amount, 'adjustment_amount', p_amount, 'reason', p_reason)
    );

    RETURN jsonb_build_object('success', true, 'balance_id', v_bal_id, 'new_adjustment', v_old_adj + p_amount);
END;
$$;

REVOKE ALL ON FUNCTION public.hr_adjust_balance(UUID, UUID, NUMERIC, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hr_adjust_balance(UUID, UUID, NUMERIC, TEXT) TO authenticated;

-- J. recalculate_day(UUID, DATE): unified multi-org timezone, work_mode, cross-midnight shift,
--    pre-hire guard, company_days_off.date, leave_requests.day_part, 15m present grace threshold
CREATE OR REPLACE FUNCTION public.recalculate_day(
    p_employee_id UUID,
    p_work_date DATE
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_total_minutes INTEGER := 0;
    v_sessions_count INTEGER := 0;
    v_first_in TIMESTAMPTZ;
    v_last_out TIMESTAMPTZ;
    v_open_sessions INTEGER := 0;
    v_status TEXT := 'absent';
    v_is_late BOOLEAN := FALSE;
    v_overtime_minutes INTEGER := 0;
    v_work_location TEXT := 'remote';
    v_policy RECORD;
    v_is_holiday BOOLEAN := FALSE;
    v_is_company_day_off BOOLEAN := FALSE;
    v_day_of_week INTEGER;
    v_weekly_offs INTEGER[];
    v_is_weekend BOOLEAN := FALSE;
    v_target_minutes INTEGER := 480;
    v_half_day_minutes INTEGER := 240;
    v_grace_minutes INTEGER := 15;
    v_present_threshold INTEGER := 465;
    v_org_id UUID;
    v_dept_id UUID;
    v_work_mode TEXT;
    v_emp_tz TEXT;
    v_loc_tz TEXT;
    v_org_tz TEXT;
    v_loc_weekly_offs INTEGER[];
    v_effective_tz TEXT;
    v_local_now TIMESTAMP;
    v_local_today DATE;
    v_local_time TIME;
    v_is_locked BOOLEAN := FALSE;
    v_has_full_leave BOOLEAN := FALSE;
    v_has_first_half BOOLEAN := FALSE;
    v_has_second_half BOOLEAN := FALSE;
    v_member_start TIME;
    v_member_end TIME;
    v_joined_on DATE;
BEGIN
    SELECT locked INTO v_is_locked
    FROM public.attendance_days
    WHERE employee_id = p_employee_id AND work_date = p_work_date;

    IF COALESCE(v_is_locked, FALSE) THEN
        RETURN;
    END IF;

    SELECT
        e.organization_id,
        e.department_id,
        COALESCE(e.work_mode, o.work_mode, 'remote'),
        e.timezone,
        l.timezone,
        COALESCE(NULLIF(o.timezone, ''), 'UTC'),
        COALESCE(e.work_target_minutes, 480),
        l.weekly_off_days,
        COALESCE(om.shift_start_time, e.shift_start_time, '09:00:00'::time),
        COALESCE(om.shift_end_time, e.shift_end_time, '17:00:00'::time),
        e.joined_on
    INTO
        v_org_id, v_dept_id, v_work_mode, v_emp_tz, v_loc_tz, v_org_tz, v_target_minutes,
        v_loc_weekly_offs, v_member_start, v_member_end, v_joined_on
    FROM public.employees e
    JOIN public.organizations o ON o.id = e.organization_id
    LEFT JOIN public.organization_members om ON om.user_id = e.id AND om.organization_id = e.organization_id
    LEFT JOIN public.locations l ON l.id = e.primary_location_id
    WHERE e.id = p_employee_id;

    IF v_org_id IS NULL THEN
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.attendance_sessions
        WHERE employee_id = p_employee_id
          AND organization_id = v_org_id
          AND work_date = p_work_date
          AND (location_id IS NOT NULL OR source IN ('office_ip', 'rotating_qr', 'kiosk'))
    ) THEN
        v_work_location := 'office';
    ELSE
        v_work_location := 'remote';
    END IF;

    v_effective_tz := CASE
        WHEN v_work_mode = 'remote' THEN COALESCE(NULLIF(v_emp_tz, ''), v_org_tz, 'UTC')
        WHEN v_work_mode = 'office' THEN COALESCE(NULLIF(v_loc_tz, ''), v_org_tz, 'UTC')
        WHEN v_work_mode = 'hybrid' THEN
            CASE
                WHEN v_work_location = 'office' THEN COALESCE(NULLIF(v_loc_tz, ''), v_org_tz, 'UTC')
                ELSE COALESCE(NULLIF(v_emp_tz, ''), v_org_tz, 'UTC')
            END
        ELSE COALESCE(NULLIF(v_emp_tz, ''), v_org_tz, 'UTC')
    END;

    v_local_now := pg_catalog.now() AT TIME ZONE COALESCE(v_effective_tz, 'UTC');
    v_local_today := v_local_now::date;
    v_local_time := v_local_now::time;
    IF v_member_end < v_member_start AND v_local_time <= v_member_end THEN
        v_local_today := v_local_today - 1;
    END IF;

    SELECT * INTO v_policy
    FROM public.attendance_policies
    WHERE organization_id = v_org_id AND is_active = TRUE
    ORDER BY updated_at DESC, created_at DESC
    LIMIT 1;

    IF v_policy IS NULL THEN
        SELECT * INTO v_policy
        FROM public.attendance_policies
        WHERE organization_id = v_org_id
        LIMIT 1;
    END IF;

    v_half_day_minutes := GREATEST(1, COALESCE(v_policy.half_day_minutes, 240));
    v_grace_minutes := GREATEST(0, COALESCE(v_policy.grace_minutes, 15));
    v_present_threshold := GREATEST(v_half_day_minutes + 1, v_target_minutes - v_grace_minutes);

    SELECT
        COUNT(*),
        MIN(check_in_at),
        MAX(check_out_at),
        COUNT(*) FILTER (WHERE check_out_at IS NULL),
        COALESCE(SUM(
            CASE
                WHEN check_out_at IS NOT NULL THEN GREATEST(0, EXTRACT(EPOCH FROM (check_out_at - check_in_at))::INTEGER / 60)
                ELSE 0
            END
        ), 0)
    INTO v_sessions_count, v_first_in, v_last_out, v_open_sessions, v_total_minutes
    FROM public.attendance_sessions
    WHERE employee_id = p_employee_id
      AND organization_id = v_org_id
      AND (
          work_date = p_work_date
          OR (work_date IS NULL AND (check_in_at AT TIME ZONE v_effective_tz)::date = p_work_date)
      );

    IF v_sessions_count = 0 AND v_joined_on IS NOT NULL AND p_work_date < v_joined_on THEN
        DELETE FROM public.attendance_days
        WHERE employee_id = p_employee_id
          AND work_date = p_work_date
          AND locked = FALSE;
        RETURN;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.holidays
        WHERE organization_id = v_org_id AND date = p_work_date AND is_active = TRUE
    ) INTO v_is_holiday;

    SELECT EXISTS (
        SELECT 1 FROM public.company_days_off
        WHERE organization_id = v_org_id
          AND date = p_work_date
          AND (department_id IS NULL OR department_id = v_dept_id)
    ) INTO v_is_company_day_off;

    v_day_of_week := EXTRACT(DOW FROM p_work_date)::INTEGER;
    v_weekly_offs := COALESCE(v_loc_weekly_offs, v_policy.weekly_off_days, ARRAY[0, 6]);
    v_is_weekend := (v_day_of_week = ANY(v_weekly_offs));

    SELECT
        COALESCE(BOOL_OR(COALESCE(day_part, 'full') = 'full'), FALSE),
        COALESCE(BOOL_OR(day_part = 'first_half'), FALSE),
        COALESCE(BOOL_OR(day_part = 'second_half'), FALSE)
    INTO v_has_full_leave, v_has_first_half, v_has_second_half
    FROM public.leave_requests
    WHERE employee_id = p_employee_id
      AND organization_id = v_org_id
      AND status = 'approved'
      AND p_work_date BETWEEN start_date AND end_date;

    IF v_first_in IS NOT NULL
       AND NOT v_is_holiday
       AND NOT v_is_company_day_off
       AND NOT v_has_full_leave
       AND NOT (v_has_first_half AND v_has_second_half)
    THEN
        DECLARE
            v_expected_start TIME := COALESCE(v_member_start, v_policy.shift_start_time, '09:00:00'::time);
            v_actual_ts TIMESTAMP := v_first_in AT TIME ZONE v_effective_tz;
            v_expected_ts TIMESTAMP := (p_work_date::timestamp + v_expected_start);
        BEGIN
            IF v_has_first_half THEN
                v_expected_ts := v_expected_ts + ((v_target_minutes / 2) || ' minutes')::interval;
            END IF;

            IF v_actual_ts > (v_expected_ts + (v_grace_minutes || ' minutes')::interval) THEN
                v_is_late := TRUE;
            END IF;
        END;
    END IF;

    IF v_is_holiday OR v_is_company_day_off THEN
        v_status := 'holiday';
    ELSIF v_is_weekend AND v_sessions_count = 0 THEN
        v_status := 'weekend';
    ELSIF v_has_full_leave OR (v_has_first_half AND v_has_second_half) THEN
        v_status := 'leave';
    ELSIF (v_has_first_half OR v_has_second_half) AND v_sessions_count = 0 THEN
        v_status := 'leave';
        v_total_minutes := v_half_day_minutes;
    ELSIF v_sessions_count = 0 THEN
        IF p_work_date > v_local_today THEN
            DELETE FROM public.attendance_days
            WHERE employee_id = p_employee_id
              AND work_date = p_work_date
              AND locked = FALSE;
            RETURN;
        END IF;
        v_status := 'absent';
    ELSIF v_total_minutes >= v_present_threshold THEN
        v_status := 'present';
        v_overtime_minutes := GREATEST(0, v_total_minutes - v_target_minutes);
    ELSIF v_total_minutes >= v_half_day_minutes THEN
        v_status := 'half_day';
    ELSE
        v_status := 'absent';
    END IF;

    INSERT INTO public.attendance_days (
        organization_id,
        employee_id,
        work_date,
        total_minutes,
        overtime_minutes,
        status,
        is_late,
        locked,
        updated_at
    ) VALUES (
        v_org_id,
        p_employee_id,
        p_work_date,
        v_total_minutes,
        v_overtime_minutes,
        v_status,
        v_is_late,
        FALSE,
        pg_catalog.now()
    )
    ON CONFLICT (employee_id, work_date) DO UPDATE SET
        organization_id = EXCLUDED.organization_id,
        total_minutes = EXCLUDED.total_minutes,
        overtime_minutes = EXCLUDED.overtime_minutes,
        status = EXCLUDED.status,
        is_late = EXCLUDED.is_late,
        updated_at = EXCLUDED.updated_at
    WHERE public.attendance_days.locked = FALSE;

    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'attendance_records'
    ) THEN
        UPDATE public.attendance_records
        SET is_late = v_is_late,
            updated_at = pg_catalog.now()
        WHERE user_id = p_employee_id AND work_date = p_work_date;
    END IF;

    RETURN;
END;
$$;

REVOKE ALL ON FUNCTION public.recalculate_day(UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_day(UUID, DATE) TO service_role;
