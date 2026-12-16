-- ============================================================================
-- Migration: 20261216000003_leave_ledger_structure_and_cleanup.sql
-- Description:
--   1. Add structured audit/ledger columns to public.leave_balance_adjustments
--      (`entry_type`, `leave_type_code`, `from_date`, `to_date`, `days`,
--      `leave_request_id`, `actor_id`, `reason_code`, `operation_id`,
--      `reverses_entry_id`, `effective_date`, `posted_date`, `idempotency_key`).
--   2. Harden service_review_leave_request, hr_adjust_balance, and
--      service_accrue_org_leave_balances to exclude UNPAID from paid balance
--      buckets, store structured metadata + idempotency keys, and avoid raw IDs
--      in user-facing reason text.
--   3. Backfill structured columns on existing leave_balance_adjustments rows.
-- ============================================================================

ALTER TABLE public.leave_balance_adjustments
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
    ADD COLUMN IF NOT EXISTS entry_type TEXT,
    ADD COLUMN IF NOT EXISTS leave_type_code TEXT,
    ADD COLUMN IF NOT EXISTS from_date DATE,
    ADD COLUMN IF NOT EXISTS to_date DATE,
    ADD COLUMN IF NOT EXISTS days NUMERIC(5, 2),
    ADD COLUMN IF NOT EXISTS leave_request_id UUID,
    ADD COLUMN IF NOT EXISTS actor_id UUID,
    ADD COLUMN IF NOT EXISTS reason_code TEXT,
    ADD COLUMN IF NOT EXISTS operation_id TEXT,
    ADD COLUMN IF NOT EXISTS reverses_entry_id UUID,
    ADD COLUMN IF NOT EXISTS effective_date DATE,
    ADD COLUMN IF NOT EXISTS posted_date DATE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.leave_balance_adjustments'::regclass
          AND conname = 'leave_balance_adjustments_entry_type_check'
    ) THEN
        ALTER TABLE public.leave_balance_adjustments
            ADD CONSTRAINT leave_balance_adjustments_entry_type_check
            CHECK (entry_type IS NULL OR entry_type IN ('credit', 'debit', 'reversal', 'adjustment'));
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_leave_balance_adjustments_org_idemp
    ON public.leave_balance_adjustments (organization_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_leave_balance_adjustments_emp_dates
    ON public.leave_balance_adjustments (organization_id, employee_id, effective_date DESC, created_at DESC);

-- Backfill structured metadata on existing rows safely (idempotent)
UPDATE public.leave_balance_adjustments lba
SET
    leave_type_code = COALESCE(
        lba.leave_type_code,
        CASE
            WHEN UPPER(COALESCE(lt.code, '')) IN ('EL', 'PL', 'EARNED', 'PRIVILEGE') THEN 'EL'
            WHEN UPPER(COALESCE(lt.code, '')) IN ('CL', 'CASUAL') THEN 'CL'
            WHEN UPPER(COALESCE(lt.code, '')) IN ('SL', 'SICK', 'MEDICAL') THEN 'SL'
            WHEN UPPER(COALESCE(lt.code, '')) IN ('UNPAID', 'LWP', 'UL') THEN 'UNPAID'
            ELSE NULLIF(UPPER(COALESCE(lt.code, '')), '')
        END
    ),
    days = COALESCE(lba.days, ABS(lba.amount)),
    actor_id = COALESCE(lba.actor_id, lba.adjusted_by),
    leave_request_id = COALESCE(
        lba.leave_request_id,
        CASE
            WHEN lba.idempotency_key ~ '^leave_(approve|cancel_reversal):[0-9a-fA-F-]{36}$'
                THEN SPLIT_PART(lba.idempotency_key, ':', 2)::uuid
            WHEN lba.reason ~ '^Leave approved: [0-9a-fA-F-]{36}$'
                THEN SUBSTRING(lba.reason FROM '[0-9a-fA-F-]{36}$')::uuid
            ELSE NULL
        END
    ),
    entry_type = COALESCE(
        lba.entry_type,
        CASE
            WHEN lba.idempotency_key LIKE 'leave_approve:%' OR lba.reason LIKE 'Leave approved:%' THEN 'debit'
            WHEN lba.idempotency_key LIKE 'leave_cancel_reversal:%' OR lba.reason ILIKE 'Cancellation reversal:%' THEN 'reversal'
            WHEN lba.idempotency_key LIKE 'monthly_accrual:%' OR lba.reason ILIKE 'Automated monthly %' THEN 'credit'
            ELSE 'adjustment'
        END
    ),
    reason_code = COALESCE(
        lba.reason_code,
        CASE
            WHEN lba.idempotency_key LIKE 'leave_approve:%' OR lba.reason LIKE 'Leave approved:%' THEN 'LEAVE_APPROVED'
            WHEN lba.idempotency_key LIKE 'leave_cancel_reversal:%' OR lba.reason ILIKE 'Cancellation reversal:%' THEN 'LEAVE_CANCELLED'
            WHEN lba.idempotency_key LIKE 'monthly_accrual:%' OR lba.reason ILIKE 'Automated monthly %' THEN 'MONTHLY_ACCRUAL'
            ELSE 'HR_MANUAL_ADJUSTMENT'
        END
    ),
    posted_date = COALESCE(lba.posted_date, (lba.created_at AT TIME ZONE 'Asia/Kolkata')::date)
FROM public.leave_types lt
WHERE lt.id = lba.leave_type_id
  AND (
    lba.entry_type IS NULL
    OR lba.leave_type_code IS NULL
    OR lba.days IS NULL
    OR lba.reason_code IS NULL
    OR lba.posted_date IS NULL
  );

UPDATE public.leave_balance_adjustments lba
SET
    from_date = COALESCE(lba.from_date, lr.start_date),
    to_date = COALESCE(lba.to_date, lr.end_date),
    effective_date = COALESCE(lba.effective_date, lr.start_date),
    operation_id = COALESCE(lba.operation_id, 'leave:' || lr.id::text)
FROM public.leave_requests lr
WHERE lba.leave_request_id = lr.id
  AND (lba.from_date IS NULL OR lba.to_date IS NULL OR lba.effective_date IS NULL OR lba.operation_id IS NULL);

UPDATE public.leave_balance_adjustments
SET
    effective_date = COALESCE(effective_date, posted_date, (created_at AT TIME ZONE 'Asia/Kolkata')::date),
    operation_id = COALESCE(operation_id, 'adj:' || id::text)
WHERE effective_date IS NULL OR operation_id IS NULL;

-- Update hr_adjust_balance (keeps exact 4-arg signature)
CREATE OR REPLACE FUNCTION public.hr_adjust_balance(
    p_employee_id UUID,
    p_leave_type_id UUID,
    p_amount NUMERIC,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_caller_id UUID;
    v_caller_role TEXT;
    v_caller_aal TEXT;
    v_caller_org UUID;
    v_lt RECORD;
    v_cat_code TEXT;
    v_p_start DATE;
    v_p_end DATE;
    v_bal_id UUID;
    v_adj_id UUID := gen_random_uuid();
    v_old_adj NUMERIC := 0;
    v_clean_reason TEXT;
    v_today DATE := (pg_catalog.now() AT TIME ZONE 'Asia/Kolkata')::date;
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

    SELECT id, code, is_paid INTO v_lt
    FROM public.leave_types
    WHERE id = p_leave_type_id AND organization_id = v_caller_org;

    IF v_lt.id IS NULL THEN
        RAISE EXCEPTION 'Cross-tenant violation: Leave type does not belong to caller organization.' USING ERRCODE = '42501';
    END IF;

    v_cat_code := CASE
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('EL', 'PL', 'EARNED', 'PRIVILEGE') THEN 'EL'
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('CL', 'CASUAL') THEN 'CL'
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('SL', 'SICK', 'MEDICAL') THEN 'SL'
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('UNPAID', 'LWP', 'UL') THEN 'UNPAID'
        ELSE UPPER(COALESCE(v_lt.code, 'LEAVE'))
    END;

    IF COALESCE(v_lt.is_paid, TRUE) = FALSE OR v_cat_code = 'UNPAID' THEN
        RAISE EXCEPTION 'Unpaid leave tracks usage only and cannot hold an adjustable paid balance.' USING ERRCODE = '22023';
    END IF;

    v_clean_reason := COALESCE(NULLIF(pg_catalog.btrim(p_reason), ''), 'Manual HR adjustment');

    SELECT period_start, period_end INTO v_p_start, v_p_end
    FROM public.get_organization_leave_period(v_caller_org, v_today);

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
        id, organization_id, employee_id, leave_type_id, adjusted_by, amount, reason,
        entry_type, leave_type_code, days, actor_id, reason_code, operation_id,
        effective_date, posted_date, idempotency_key
    ) VALUES (
        v_adj_id, v_caller_org, p_employee_id, p_leave_type_id, v_caller_id, p_amount, v_clean_reason,
        'adjustment', v_cat_code, ABS(p_amount), v_caller_id, 'HR_MANUAL_ADJUSTMENT', 'adj:' || v_adj_id::text,
        v_today, v_today, 'hr_adjust:' || v_adj_id::text
    );

    INSERT INTO public.audit_logs (
        organization_id, actor_id, action, table_name, record_id, old_data, new_data
    ) VALUES (
        v_caller_org, v_caller_id, 'LEAVE_BALANCE_ADJUSTED', 'leave_balances', v_bal_id,
        jsonb_build_object('adjusted', v_old_adj),
        jsonb_build_object(
            'adjusted', v_old_adj + p_amount,
            'adjustment_amount', p_amount,
            'reason', v_clean_reason,
            'reason_code', 'HR_MANUAL_ADJUSTMENT',
            'leave_type_code', v_cat_code,
            'effective_date', v_today,
            'posted_date', v_today,
            'operation_id', 'adj:' || v_adj_id::text
        )
    );

    RETURN jsonb_build_object('success', true, 'balance_id', v_bal_id, 'new_adjustment', v_old_adj + p_amount);
END;
$function$;

-- Update service_accrue_org_leave_balances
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
SET search_path TO ''
AS $function$
DECLARE
    v_ref_date DATE;
    v_p_start DATE;
    v_p_end DATE;
    v_year_month TEXT;
    v_emp RECORD;
    v_lt RECORD;
    v_cat_code TEXT;
    v_credit NUMERIC(5, 2);
    v_idemp_key TEXT;
    v_inserted BOOLEAN;
    v_emp_count INTEGER := 0;
    v_processed INTEGER := 0;
    v_skipped INTEGER := 0;
    v_credited_ids UUID[] := '{}';
    v_today DATE := (pg_catalog.now() AT TIME ZONE 'Asia/Kolkata')::date;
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
            v_cat_code := CASE
                WHEN UPPER(COALESCE(v_lt.code, '')) IN ('EL', 'PL', 'EARNED', 'PRIVILEGE') THEN 'EL'
                WHEN UPPER(COALESCE(v_lt.code, '')) IN ('CL', 'CASUAL') THEN 'CL'
                WHEN UPPER(COALESCE(v_lt.code, '')) IN ('SL', 'SICK', 'MEDICAL') THEN 'SL'
                ELSE UPPER(COALESCE(v_lt.code, 'LEAVE'))
            END;

            v_credit := CASE
                WHEN v_lt.monthly_cap IS NOT NULL AND v_lt.monthly_cap > 0 THEN LEAST(v_lt.monthly_cap, COALESCE(NULLIF(ROUND(COALESCE(v_lt.yearly_quota, 12) / 12.0, 2), 0), 1.0))
                WHEN v_lt.yearly_quota IS NOT NULL AND v_lt.yearly_quota > 0 THEN ROUND(v_lt.yearly_quota / 12.0, 2)
                ELSE 1.0
            END;

            IF v_credit <= 0 OR v_cat_code IN ('UNPAID', 'LWP', 'UL') THEN
                v_skipped := v_skipped + 1;
                CONTINUE;
            END IF;

            v_idemp_key := format('monthly_accrual:%s:%s:%s:%s', v_year_month, p_organization_id, v_emp.id, v_lt.leave_type_id);

            BEGIN
                INSERT INTO public.leave_balance_adjustments (
                    organization_id, employee_id, leave_type_id, adjusted_by, amount, reason, idempotency_key,
                    entry_type, leave_type_code, days, actor_id, reason_code, operation_id,
                    effective_date, posted_date
                ) VALUES (
                    p_organization_id,
                    v_emp.id,
                    v_lt.leave_type_id,
                    v_emp.id,
                    v_credit,
                    format('Monthly %s credit (%s)', v_cat_code, v_year_month),
                    v_idemp_key,
                    'credit',
                    v_cat_code,
                    v_credit,
                    v_emp.id,
                    'MONTHLY_ACCRUAL',
                    v_idemp_key,
                    v_ref_date,
                    v_today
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
$function$;

-- Update service_review_leave_request (paid vs unpaid, structured ledger + idempotency)
CREATE OR REPLACE FUNCTION public.service_review_leave_request(
    p_actor_id UUID,
    p_organization_id UUID,
    p_request_id UUID,
    p_action TEXT,
    p_review_note TEXT,
    p_idempotency_key TEXT DEFAULT NULL::TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_existing_idemp RECORD;
    v_actor_role TEXT;
    v_request RECORD;
    v_lt RECORD;
    v_cat_code TEXT;
    v_is_paid BOOLEAN := TRUE;
    v_target_emp RECORD;
    v_p_start DATE;
    v_p_end DATE;
    v_balance RECORD;
    v_before_avail NUMERIC := 0;
    v_locked BOOLEAN := FALSE;
    v_punched BOOLEAN := FALSE;
    v_weekly_offs INTEGER[] := '{0, 6}'::INTEGER[];
    v_curr DATE;
    v_dow INTEGER;
    v_other_approvers_count INTEGER := 0;
    v_has_active_manager BOOLEAN := FALSE;
    v_can_approve BOOLEAN := FALSE;
    v_target_status TEXT;
    v_today DATE := (pg_catalog.now() AT TIME ZONE 'Asia/Kolkata')::date;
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

    SELECT id, code, is_paid INTO v_lt
    FROM public.leave_types
    WHERE id = v_request.leave_type_id;

    v_cat_code := CASE
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('EL', 'PL', 'EARNED', 'PRIVILEGE') THEN 'EL'
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('CL', 'CASUAL') THEN 'CL'
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('SL', 'SICK', 'MEDICAL') THEN 'SL'
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('UNPAID', 'LWP', 'UL') THEN 'UNPAID'
        ELSE UPPER(COALESCE(v_lt.code, 'LEAVE'))
    END;
    v_is_paid := COALESCE(v_lt.is_paid, TRUE) AND v_cat_code <> 'UNPAID';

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

        -- Only paid leave categories deduct from leave_balances and post to paid balance ledger
        IF v_is_paid THEN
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
                v_before_avail := GREATEST(0, v_balance.allocated + v_balance.carried_forward + v_balance.adjusted - v_balance.used);
                IF v_before_avail < v_request.total_days THEN
                    RAISE EXCEPTION 'Insufficient leave balance. Available: %, Requested: %',
                        v_before_avail,
                        v_request.total_days
                        USING ERRCODE = '22023';
                END IF;

                UPDATE public.leave_balances
                SET used = used + v_request.total_days,
                    updated_at = pg_catalog.now()
                WHERE id = v_balance.id;

                INSERT INTO public.leave_balance_adjustments (
                    organization_id, employee_id, leave_type_id, adjusted_by, amount, reason, idempotency_key,
                    entry_type, leave_type_code, from_date, to_date, days, leave_request_id, actor_id,
                    reason_code, operation_id, effective_date, posted_date
                ) VALUES (
                    p_organization_id,
                    v_request.employee_id,
                    v_request.leave_type_id,
                    p_actor_id,
                    -v_request.total_days,
                    pg_catalog.btrim(p_review_note),
                    'leave_approve:' || p_request_id::text,
                    'debit',
                    v_cat_code,
                    v_request.start_date,
                    v_request.end_date,
                    v_request.total_days,
                    p_request_id,
                    p_actor_id,
                    'LEAVE_APPROVED',
                    'leave:' || p_request_id::text,
                    v_request.start_date,
                    v_today
                )
                ON CONFLICT (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;

                IF NOT EXISTS (
                    SELECT 1 FROM public.audit_logs
                    WHERE organization_id = p_organization_id
                      AND action = 'LEAVE_LEDGER_ENTRY'
                      AND table_name = 'leave_balances'
                      AND new_data->>'dedupe_key' = 'leave_approve:' || p_request_id::text
                ) THEN
                    INSERT INTO public.audit_logs (
                        organization_id, actor_id, action, table_name, record_id, new_data
                    ) VALUES (
                        p_organization_id,
                        p_actor_id,
                        'LEAVE_LEDGER_ENTRY',
                        'leave_balances',
                        v_balance.id,
                        jsonb_build_object(
                            'dedupe_key', 'leave_approve:' || p_request_id::text,
                            'employee_id', v_request.employee_id,
                            'leave_balance_id', v_balance.id,
                            'leave_type_id', v_request.leave_type_id,
                            'leave_type_code', v_cat_code,
                            'entry_type', 'debit',
                            'delta', -v_request.total_days,
                            'days', v_request.total_days,
                            'from_date', v_request.start_date,
                            'to_date', v_request.end_date,
                            'effective_date', v_request.start_date,
                            'posted_date', v_today,
                            'balance_before', v_before_avail,
                            'balance_after', GREATEST(0, v_before_avail - v_request.total_days),
                            'request_id', p_request_id,
                            'actor_id', p_actor_id,
                            'reason_code', 'LEAVE_APPROVED',
                            'operation_id', 'leave:' || p_request_id::text,
                            'reason', pg_catalog.btrim(p_review_note),
                            'recorded_at', pg_catalog.now()
                        )
                    );
                END IF;
            END IF;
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
            'leave_type_code', v_cat_code,
            'is_paid', v_is_paid,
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
$function$;

-- Update hr_assign_leave to exclude UNPAID from paid balance ledger & record structured debit adjustments
CREATE OR REPLACE FUNCTION public.hr_assign_leave(
    p_employee_ids uuid[],
    p_leave_type_id uuid,
    p_start_date date,
    p_end_date date,
    p_day_part text DEFAULT 'full'::text,
    p_reason text DEFAULT ''::text,
    p_override_balance boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_caller_id UUID;
    v_caller_role TEXT;
    v_caller_aal TEXT;
    v_caller_org UUID;
    v_emp_id UUID;
    v_total_days NUMERIC;
    v_p_start DATE;
    v_p_end DATE;
    v_balance RECORD;
    v_lt RECORD;
    v_cat_code TEXT;
    v_is_paid BOOLEAN;
    v_req_id UUID;
    v_assigned_count INTEGER := 0;
    v_curr DATE;
    v_locked BOOLEAN;
    v_clean_reason TEXT;
    v_today DATE := (pg_catalog.now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
    v_caller_id := (SELECT auth.uid());
    IF v_caller_id IS NULL OR NOT public.is_active_org_member() THEN
        RAISE EXCEPTION 'Forbidden: Active organization membership required.' USING ERRCODE = '42501';
    END IF;

    v_caller_role := public.current_user_role();
    IF v_caller_role IS NULL OR v_caller_role NOT IN ('hr', 'admin') THEN
        RAISE EXCEPTION 'Forbidden: Only HR and Admins can assign leave.' USING ERRCODE = '42501';
    END IF;

    v_caller_aal := COALESCE((SELECT (auth.jwt())->>'aal'), 'aal1');
    IF v_caller_aal IS DISTINCT FROM 'aal2' THEN
        RAISE EXCEPTION 'MFA AAL2 verification required for assigning leave.' USING ERRCODE = '42501';
    END IF;

    v_caller_org := public.current_org_id();

    IF v_caller_id = ANY(p_employee_ids) THEN
        RAISE EXCEPTION 'Separation of duties: HR and Admins cannot assign leave for themselves.' USING ERRCODE = '42501';
    END IF;

    SELECT id, code, is_paid INTO v_lt
    FROM public.leave_types
    WHERE id = p_leave_type_id AND organization_id = v_caller_org;

    IF v_lt.id IS NULL THEN
        RAISE EXCEPTION 'Leave type does not belong to caller organization.' USING ERRCODE = '42501';
    END IF;

    v_cat_code := CASE
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('EL', 'PL', 'EARNED', 'PRIVILEGE') THEN 'EL'
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('CL', 'CASUAL') THEN 'CL'
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('SL', 'SICK', 'MEDICAL') THEN 'SL'
        WHEN UPPER(COALESCE(v_lt.code, '')) IN ('UNPAID', 'LWP', 'UL') THEN 'UNPAID'
        ELSE UPPER(COALESCE(v_lt.code, 'LEAVE'))
    END;
    v_is_paid := COALESCE(v_lt.is_paid, TRUE) AND v_cat_code <> 'UNPAID';
    v_clean_reason := COALESCE(NULLIF(pg_catalog.btrim(p_reason), ''), 'HR assigned leave');

    SELECT period_start, period_end INTO v_p_start, v_p_end
    FROM public.get_organization_leave_period(v_caller_org, p_start_date);

    FOREACH v_emp_id IN ARRAY p_employee_ids LOOP
        IF NOT EXISTS (SELECT 1 FROM public.employees WHERE id = v_emp_id AND organization_id = v_caller_org) THEN
            RAISE EXCEPTION 'Employee % does not belong to caller organization.', v_emp_id USING ERRCODE = '22023';
        END IF;

        SELECT EXISTS (
            SELECT 1 FROM public.attendance_days
            WHERE organization_id = v_caller_org
              AND employee_id = v_emp_id
              AND work_date BETWEEN p_start_date AND p_end_date
              AND locked = TRUE
        ) INTO v_locked;

        IF v_locked THEN
            RAISE EXCEPTION 'Cannot assign leave for employee %: includes locked month dates.', v_emp_id USING ERRCODE = '22023';
        END IF;

        v_total_days := public.calculate_working_days(v_emp_id, p_start_date, p_end_date, p_day_part);
        IF v_total_days > 0 THEN
            IF v_is_paid THEN
                IF NOT p_override_balance THEN
                    SELECT * INTO v_balance
                    FROM public.leave_balances
                    WHERE organization_id = v_caller_org
                      AND employee_id = v_emp_id
                      AND leave_type_id = p_leave_type_id
                      AND period_start = v_p_start
                      AND period_end = v_p_end
                    FOR UPDATE;

                    IF v_balance IS NOT NULL AND (v_balance.allocated + v_balance.carried_forward + v_balance.adjusted - v_balance.used) < v_total_days THEN
                        RAISE EXCEPTION 'Insufficient balance for employee %: Available %, Requested %',
                            v_emp_id, (v_balance.allocated + v_balance.carried_forward + v_balance.adjusted - v_balance.used), v_total_days
                            USING ERRCODE = '22023';
                    END IF;
                END IF;

                UPDATE public.leave_balances
                SET used = used + v_total_days,
                    updated_at = pg_catalog.now()
                WHERE organization_id = v_caller_org
                  AND employee_id = v_emp_id
                  AND leave_type_id = p_leave_type_id
                  AND period_start = v_p_start
                  AND period_end = v_p_end;
            END IF;

            INSERT INTO public.leave_requests (
                organization_id, employee_id, leave_type_id, start_date, end_date,
                day_part, total_days, reason, status, reviewed_by, reviewed_at
            ) VALUES (
                v_caller_org, v_emp_id, p_leave_type_id, p_start_date, p_end_date,
                p_day_part, v_total_days, v_clean_reason, 'approved', v_caller_id, pg_catalog.now()
            ) RETURNING id INTO v_req_id;

            IF v_is_paid THEN
                INSERT INTO public.leave_balance_adjustments (
                    organization_id, employee_id, leave_type_id, adjusted_by, amount, reason,
                    entry_type, leave_type_code, from_date, to_date, days, leave_request_id,
                    actor_id, reason_code, operation_id, effective_date, posted_date, idempotency_key
                ) VALUES (
                    v_caller_org, v_emp_id, p_leave_type_id, v_caller_id, -v_total_days, v_clean_reason,
                    'debit', v_cat_code, p_start_date, p_end_date, v_total_days, v_req_id,
                    v_caller_id, 'HR_ASSIGNED_LEAVE', 'leave:' || v_req_id::text,
                    p_start_date, v_today, 'leave_approve:' || v_req_id::text
                )
                ON CONFLICT (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL
                DO NOTHING;
            END IF;

            v_curr := p_start_date;
            WHILE v_curr <= p_end_date LOOP
                PERFORM public.recalculate_day(v_emp_id, v_curr);
                v_curr := v_curr + 1;
            END LOOP;

            INSERT INTO public.audit_logs (
                organization_id, actor_id, action, table_name, record_id, old_data, new_data
            ) VALUES (
                v_caller_org, v_caller_id, 'LEAVE_ASSIGNED', 'leave_requests', v_req_id,
                NULL,
                jsonb_build_object(
                    'employee_id', v_emp_id,
                    'leave_type_id', p_leave_type_id,
                    'leave_type_code', v_cat_code,
                    'is_paid', v_is_paid,
                    'start_date', p_start_date,
                    'end_date', p_end_date,
                    'total_days', v_total_days,
                    'assigned_by', v_caller_id
                )
            );

            v_assigned_count := v_assigned_count + 1;
        END IF;
    END LOOP;

    RETURN jsonb_build_object('success', true, 'assigned_count', v_assigned_count);
END;
$function$;

NOTIFY pgrst, 'reload schema';
