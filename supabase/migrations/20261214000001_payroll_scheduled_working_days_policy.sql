-- Ensure scheduled_working_days is the single authoritative default divisor across all environments
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'payroll_policies'
  ) THEN
    ALTER TABLE public.payroll_policies
      DROP CONSTRAINT IF EXISTS payroll_policies_divisor_mode_check;

    ALTER TABLE public.payroll_policies
      ADD CONSTRAINT payroll_policies_divisor_mode_check
      CHECK (divisor_mode IN ('24_days', '30_days', 'calendar_days', 'scheduled_working_days'));

    ALTER TABLE public.payroll_policies
      ALTER COLUMN divisor_mode SET DEFAULT 'scheduled_working_days';

    UPDATE public.payroll_policies
    SET divisor_mode = 'scheduled_working_days',
        policy_version = '2026.3.0',
        updated_at = now()
    WHERE is_active = true
      AND divisor_mode IN ('30_days', '24_days')
      AND (policy_version IS NULL OR policy_version < '2026.3.0');
  END IF;
END $$;
