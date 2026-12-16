-- ============================================================================
-- Migration: 20261208000001_fix_recalculate_day_punctuality_and_backfill.sql
-- Description:
--   1. Update public.recalculate_day so punctuality (is_late) is evaluated
--      strictly for that work_date in the employee/org local timezone,
--      respects full-day and first-half approved leaves, and treats 'UTC'
--      employee timezone fallback consistently with org timezone / Asia/Kolkata.
--   2. Backfill / clear false-positive is_late flags on attendance_days
--      (and attendance_records if present) where status is leave/holiday/weekend,
--      no sessions exist, or earliest check-in was within shift grace_minutes.
-- ============================================================================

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
        COALESCE(NULLIF(NULLIF(o.timezone, ''), 'UTC'), 'Asia/Kolkata'),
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
          AND work_date = p_work_date
          AND (location_id IS NOT NULL OR source IN ('office_ip', 'rotating_qr', 'kiosk'))
    ) THEN
        v_work_location := 'office';
    ELSE
        v_work_location := 'remote';
    END IF;

    v_effective_tz := CASE
        WHEN v_work_location = 'office' THEN COALESCE(NULLIF(NULLIF(v_loc_tz, ''), 'UTC'), NULLIF(NULLIF(v_emp_tz, ''), 'UTC'), v_org_tz)
        ELSE COALESCE(NULLIF(NULLIF(v_emp_tz, ''), 'UTC'), v_org_tz)
    END;

    v_local_now := timezone(v_effective_tz, pg_catalog.now());
    v_local_today := v_local_now::date;
    v_local_time := v_local_now::time;

    IF v_joined_on IS NOT NULL AND p_work_date < v_joined_on THEN
        DELETE FROM public.attendance_days
        WHERE employee_id = p_employee_id
          AND work_date = p_work_date
          AND locked = FALSE;
        RETURN;
    END IF;

    SELECT * INTO v_policy
    FROM public.attendance_policies
    WHERE organization_id = v_org_id AND is_active = TRUE
    ORDER BY created_at DESC
    LIMIT 1;

    v_half_day_minutes := GREATEST(1, COALESCE(v_policy.half_day_minutes, 240));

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
      AND work_date = p_work_date;

    -- Evaluate punctuality strictly from this day's earliest punch & shift start + grace_minutes
    IF v_first_in IS NOT NULL
       AND NOT v_is_holiday
       AND NOT v_is_company_day_off
       AND NOT v_has_full_leave
       AND NOT (v_has_first_half AND v_has_second_half)
    THEN
        DECLARE
            v_expected_start TIME := COALESCE(v_member_start, v_policy.shift_start_time, '09:00:00'::time);
            v_grace INTEGER := COALESCE(v_policy.grace_minutes, 15);
            v_actual_ts TIMESTAMP := v_first_in AT TIME ZONE v_effective_tz;
            v_expected_ts TIMESTAMP := (p_work_date::timestamp + v_expected_start);
        BEGIN
            IF v_has_first_half THEN
                v_expected_ts := v_expected_ts + ((v_target_minutes / 2) || ' minutes')::interval;
            END IF;

            IF v_actual_ts > (v_expected_ts + (v_grace || ' minutes')::interval) THEN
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
    ELSIF v_total_minutes >= v_target_minutes THEN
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

-- Safe idempotent backfill: clear false-positive is_late flags on unlocked attendance_days
-- where the day is leave/holiday/weekend, has no sessions, or earliest check-in was within grace.
WITH earliest_punches AS (
    SELECT
        s.organization_id,
        s.employee_id,
        s.work_date,
        MIN(s.check_in_at) AS first_in
    FROM public.attendance_sessions s
    GROUP BY s.organization_id, s.employee_id, s.work_date
),
evaluated AS (
    SELECT
        ad.employee_id,
        ad.work_date,
        COALESCE(
            NULLIF(NULLIF(e.timezone, ''), 'UTC'),
            NULLIF(NULLIF(o.timezone, ''), 'UTC'),
            'Asia/Kolkata'
        ) AS effective_tz,
        COALESCE(om.shift_start_time, e.shift_start_time, ap.shift_start_time, '09:00:00'::time) AS expected_start,
        COALESCE(ap.grace_minutes, 15) AS grace_minutes,
        ep.first_in,
        ad.status
    FROM public.attendance_days ad
    JOIN public.employees e ON e.id = ad.employee_id
    JOIN public.organizations o ON o.id = ad.organization_id
    LEFT JOIN public.organization_members om
        ON om.user_id = e.id AND om.organization_id = ad.organization_id
    LEFT JOIN LATERAL (
        SELECT p.grace_minutes, p.shift_start_time
        FROM public.attendance_policies p
        WHERE p.organization_id = ad.organization_id AND p.is_active = TRUE
        ORDER BY p.created_at DESC
        LIMIT 1
    ) ap ON TRUE
    LEFT JOIN earliest_punches ep
        ON ep.organization_id = ad.organization_id
       AND ep.employee_id = ad.employee_id
       AND ep.work_date = ad.work_date
    WHERE ad.is_late = TRUE
      AND ad.locked = FALSE
)
UPDATE public.attendance_days ad
SET is_late = FALSE,
    updated_at = pg_catalog.now()
FROM evaluated ev
WHERE ad.employee_id = ev.employee_id
  AND ad.work_date = ev.work_date
  AND (
      ev.status IN ('leave', 'holiday', 'weekend')
      OR ev.first_in IS NULL
      OR (ev.first_in AT TIME ZONE ev.effective_tz)
         <= (ev.work_date::timestamp + ev.expected_start + (ev.grace_minutes || ' minutes')::interval)
  );
