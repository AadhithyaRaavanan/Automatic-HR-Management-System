-- ============================================================================
-- Restrict payroll payout payment methods strictly to API-verifiable digital
-- rails (UPI Transfer, Net Banking [IMPS/NEFT/RTGS/NACH_BULK], and
-- Automated Payout Link). Offline/manual methods (cheque/cash) are disallowed.
-- Additive & idempotent; does not modify historical approved payroll snapshots.
-- ============================================================================

-- 1. Update payment_method CHECK constraint on payroll_profiles
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'payroll_profiles_payment_method_check'
      AND conrelid = 'public.payroll_profiles'::regclass
  ) THEN
    ALTER TABLE public.payroll_profiles
      DROP CONSTRAINT payroll_profiles_payment_method_check;
  END IF;
END $$;

ALTER TABLE public.payroll_profiles
  ADD CONSTRAINT payroll_profiles_payment_method_check
  CHECK (payment_method IN ('upi', 'net_banking', 'payout_link'));

-- 2. Add net_banking_rail and automated payout link fields to payroll_profiles
ALTER TABLE public.payroll_profiles
  ADD COLUMN IF NOT EXISTS net_banking_rail text DEFAULT 'IMPS'
    CHECK (net_banking_rail IN ('IMPS', 'NEFT', 'RTGS', 'NACH_BULK'));

ALTER TABLE public.payroll_profiles
  ADD COLUMN IF NOT EXISTS payout_link_email text;

ALTER TABLE public.payroll_profiles
  ADD COLUMN IF NOT EXISTS payout_link_phone text;

ALTER TABLE public.payroll_profiles
  ADD COLUMN IF NOT EXISTS payout_link_contact_masked text;

-- 3. Update payment_method CHECK constraint on payroll_runs
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'payroll_runs_payment_method_check'
      AND conrelid = 'public.payroll_runs'::regclass
  ) THEN
    ALTER TABLE public.payroll_runs
      DROP CONSTRAINT payroll_runs_payment_method_check;
  END IF;
END $$;

ALTER TABLE public.payroll_runs
  ADD CONSTRAINT payroll_runs_payment_method_check
  CHECK (payment_method IN ('upi', 'net_banking', 'payout_link'));
