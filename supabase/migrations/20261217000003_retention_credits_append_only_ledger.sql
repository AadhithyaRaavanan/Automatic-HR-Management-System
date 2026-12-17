-- Upgrade Retention Credits to an append-only ledger + audit trail model.

CREATE TABLE IF NOT EXISTS public.employee_retention_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  payroll_month text NOT NULL CHECK (payroll_month ~ '^\d{4}-\d{2}$'),
  payroll_run_id uuid REFERENCES public.payroll_runs(id) ON DELETE SET NULL,
  run_version integer NOT NULL DEFAULT 1 CHECK (run_version >= 1),
  entry_type text NOT NULL
    CHECK (entry_type IN ('ACCRUAL', 'REVERSAL', 'RELEASE', 'FORFEIT', 'ADJUSTMENT')),
  basis_amount numeric(12,2) NOT NULL DEFAULT 0,
  rate numeric(5,2) NOT NULL DEFAULT 10.00,
  amount numeric(12,2) NOT NULL,
  policy_version text NOT NULL DEFAULT '2026.3.0',
  reason text,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, employee_id, payroll_month, run_version, entry_type)
);

CREATE INDEX IF NOT EXISTS idx_employee_retention_ledger_org_emp_created
  ON public.employee_retention_ledger(organization_id, employee_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_employee_retention_ledger_org_month
  ON public.employee_retention_ledger(organization_id, payroll_month);

-- Extend employee_retention_accounts with audit & lifecycle columns
ALTER TABLE public.employee_retention_accounts
  ADD COLUMN IF NOT EXISTS notice_end_date date,
  ADD COLUMN IF NOT EXISTS kt_verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS kt_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_for_release_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_for_release_at timestamptz,
  ADD COLUMN IF NOT EXISTS payout_released_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS forfeited_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS forfeited_at timestamptz;

ALTER TABLE public.employee_retention_accounts
  DROP CONSTRAINT IF EXISTS employee_retention_accounts_status_check;

ALTER TABLE public.employee_retention_accounts
  ADD CONSTRAINT employee_retention_accounts_status_check
  CHECK (status IN (
    'ACCRUING',
    'NOTICE_PERIOD',
    'KT_COMPLETED',
    'ELIGIBLE',
    'ELIGIBLE_FOR_PAYOUT',
    'APPROVED_FOR_RELEASE',
    'PAID',
    'FORFEITED'
  ));

-- Append-only guard on employee_retention_ledger (allow only ON DELETE SET NULL for parent refs)
CREATE OR REPLACE FUNCTION public.prevent_retention_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
     AND NEW.employee_id IS NOT DISTINCT FROM OLD.employee_id
     AND NEW.payroll_month IS NOT DISTINCT FROM OLD.payroll_month
     AND NEW.run_version IS NOT DISTINCT FROM OLD.run_version
     AND NEW.entry_type IS NOT DISTINCT FROM OLD.entry_type
     AND NEW.basis_amount IS NOT DISTINCT FROM OLD.basis_amount
     AND NEW.rate IS NOT DISTINCT FROM OLD.rate
     AND NEW.amount IS NOT DISTINCT FROM OLD.amount
     AND NEW.policy_version IS NOT DISTINCT FROM OLD.policy_version
     AND NEW.reason IS NOT DISTINCT FROM OLD.reason
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND (
       (NEW.payroll_run_id IS NULL AND OLD.payroll_run_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.payroll_runs r WHERE r.id = OLD.payroll_run_id))
       OR NEW.payroll_run_id IS NOT DISTINCT FROM OLD.payroll_run_id
     )
     AND (
       (NEW.actor_id IS NULL AND OLD.actor_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.actor_id))
       OR NEW.actor_id IS NOT DISTINCT FROM OLD.actor_id
     )
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'employee_retention_ledger is append-only; UPDATE and DELETE are prohibited.';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_retention_ledger_mutation ON public.employee_retention_ledger;
CREATE TRIGGER trg_prevent_retention_ledger_mutation
  BEFORE UPDATE OR DELETE ON public.employee_retention_ledger
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_retention_ledger_mutation();

-- RLS on employee_retention_ledger
ALTER TABLE public.employee_retention_ledger ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON public.employee_retention_ledger TO authenticated;

DROP POLICY IF EXISTS "Admin manage retention ledger" ON public.employee_retention_ledger;
CREATE POLICY "Admin manage retention ledger"
  ON public.employee_retention_ledger
  FOR ALL
  TO authenticated
  USING (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND public.current_user_role() = 'admin'
  )
  WITH CHECK (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND public.current_user_role() = 'admin'
  );

DROP POLICY IF EXISTS "Employee read own retention ledger" ON public.employee_retention_ledger;
CREATE POLICY "Employee read own retention ledger"
  ON public.employee_retention_ledger
  FOR SELECT
  TO authenticated
  USING (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND employee_id = (SELECT auth.uid())
    AND NOT EXISTS (
      SELECT 1
      FROM public.employees e
      WHERE e.id = (SELECT auth.uid())
        AND LOWER(COALESCE(e.employment_category, '')) = 'intern'
    )
  );

NOTIFY pgrst, 'reload schema';
