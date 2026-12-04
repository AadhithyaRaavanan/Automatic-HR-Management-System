-- ============================================================================
-- Temporary testing migration: Relax AAL2 MFA check in public.hr_adjust_balance
-- Keeps hr/admin role check, active org membership check, cross-tenant employee
-- and leave_type validation, and no-self-adjustment separation-of-duties intact.
--
-- TODO(restore-aal2): Restore the AAL2 verification gate in hr_adjust_balance
-- before final production release.
-- ============================================================================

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

    -- TODO(restore-aal2): Temporarily relaxed AAL2 requirement for testing hr_adjust_balance.
    -- Restore strict AAL2 enforcement before final release:
    -- IF v_caller_aal IS DISTINCT FROM 'aal2' THEN
    --     RAISE EXCEPTION 'MFA AAL2 verification required to adjust leave balances.' USING ERRCODE = '42501';
    -- END IF;
    v_caller_aal := COALESCE((SELECT (auth.jwt())->>'aal'), 'aal1');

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

REVOKE ALL ON FUNCTION public.hr_adjust_balance(UUID, UUID, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hr_adjust_balance(UUID, UUID, NUMERIC, TEXT) TO authenticated;
