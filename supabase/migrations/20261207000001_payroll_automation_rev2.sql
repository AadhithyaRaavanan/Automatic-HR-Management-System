-- ============================================================================
-- Phase 3: Zen Xea Payroll Automation Integration (Rev 2.0)
-- Minimal schema for payroll policies, salary/payout profiles,
-- immutable run/payslip snapshots, and append-only payroll audit logs.
-- Reuses existing employees, organizations, attendance_days, leave_requests,
-- leave_balances, holidays, and notifications tables.
-- ============================================================================

-- 1. Effective Payroll Policies per Organization
CREATE TABLE IF NOT EXISTS public.payroll_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  policy_version text NOT NULL DEFAULT '2026.2.0',
  divisor_mode text NOT NULL DEFAULT '30_days'
    CHECK (divisor_mode IN ('30_days', 'calendar_days', 'scheduled_working_days')),
  rounding_mode text NOT NULL DEFAULT 'nearest_integer'
    CHECK (rounding_mode IN ('nearest_integer', 'half_up_2dp', 'floor_integer', 'ceil_integer')),
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  weekly_off_days int[] NOT NULL DEFAULT '{0}',
  is_active boolean NOT NULL DEFAULT true,
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, policy_version)
);

CREATE INDEX IF NOT EXISTS idx_payroll_policies_org_active
  ON public.payroll_policies(organization_id, is_active, effective_from DESC);

-- 2. Employee Salary & Payout Profiles (raw UPI / bank fields protected via Admin/HR-only RLS)
CREATE TABLE IF NOT EXISTS public.payroll_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  monthly_salary numeric(12,2) NOT NULL CHECK (monthly_salary >= 0),
  payment_method text NOT NULL DEFAULT 'upi'
    CHECK (payment_method IN ('upi', 'net_banking')),
  upi_id text,
  upi_id_masked text,
  bank_name text,
  account_holder text,
  account_number_last4 text,
  masked_account text,
  ifsc_code text,
  earnings_components jsonb NOT NULL DEFAULT '[]'::jsonb,
  fixed_deductions jsonb NOT NULL DEFAULT '[]'::jsonb,
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  effective_to date,
  updated_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, employee_id),
  CONSTRAINT chk_payroll_profile_upi_required
    CHECK (payment_method <> 'upi' OR (upi_id IS NOT NULL AND length(trim(upi_id)) > 0))
);

CREATE INDEX IF NOT EXISTS idx_payroll_profiles_org_emp
  ON public.payroll_profiles(organization_id, employee_id);

-- 3. Payroll Run & Payslip Snapshots
CREATE TABLE IF NOT EXISTS public.payroll_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  payroll_month text NOT NULL CHECK (payroll_month ~ '^\d{4}-\d{2}$'),
  run_version int NOT NULL DEFAULT 1 CHECK (run_version >= 1),
  status text NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN (
      'DRAFT',
      'NEEDS_REVIEW',
      'APPROVED',
      'PAYOUT_PENDING',
      'PAID',
      'FAILED',
      'RECONCILIATION_REQUIRED'
    )),
  policy_version text NOT NULL,
  input_fingerprint text NOT NULL,
  calculation_breakdown jsonb NOT NULL,
  source_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  exceptions jsonb NOT NULL DEFAULT '[]'::jsonb,
  has_blocking_exceptions boolean NOT NULL DEFAULT false,
  actual_worked_days numeric(6,2) NOT NULL DEFAULT 0,
  paid_leave_days numeric(6,2) NOT NULL DEFAULT 0,
  unpaid_days numeric(6,2) NOT NULL DEFAULT 0,
  payable_working_days numeric(6,2) NOT NULL DEFAULT 0,
  gross_pay numeric(12,2) NOT NULL DEFAULT 0,
  total_deductions numeric(12,2) NOT NULL DEFAULT 0,
  net_pay numeric(12,2) NOT NULL DEFAULT 0,
  payment_method text CHECK (payment_method IN ('upi', 'net_banking')),
  masked_payment_destination text,
  payout_idempotency_key text UNIQUE,
  payout_reference text,
  approved_by uuid REFERENCES auth.users(id),
  approved_at timestamptz,
  paid_at timestamptz,
  supersedes_run_id uuid REFERENCES public.payroll_runs(id),
  revision_reason text,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, employee_id, payroll_month, run_version)
);

CREATE INDEX IF NOT EXISTS idx_payroll_runs_org_month_status
  ON public.payroll_runs(organization_id, payroll_month, status);

CREATE INDEX IF NOT EXISTS idx_payroll_runs_emp_published
  ON public.payroll_runs(employee_id, payroll_month DESC)
  WHERE status IN ('PAYOUT_PENDING', 'PAID');

-- 4. Append-Only Payroll Audit Logs (never stores raw unmasked UPI/bank account numbers)
CREATE TABLE IF NOT EXISTS public.payroll_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  payroll_run_id uuid REFERENCES public.payroll_runs(id) ON DELETE SET NULL,
  employee_id uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  payroll_month text,
  actor_id uuid REFERENCES auth.users(id),
  action text NOT NULL,
  from_status text,
  to_status text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payroll_audit_logs_org_created
  ON public.payroll_audit_logs(organization_id, created_at DESC);

-- 5. Snapshot Immutability & Append-Only Audit Triggers
CREATE OR REPLACE FUNCTION public.guard_payroll_run_immutability()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status NOT IN ('DRAFT', 'NEEDS_REVIEW') THEN
      RAISE EXCEPTION 'Cannot delete finalized payroll snapshot (status=%)', OLD.status;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status IN ('APPROVED', 'PAYOUT_PENDING', 'PAID') THEN
    IF NEW.calculation_breakdown IS DISTINCT FROM OLD.calculation_breakdown
       OR NEW.source_snapshot IS DISTINCT FROM OLD.source_snapshot
       OR NEW.input_fingerprint IS DISTINCT FROM OLD.input_fingerprint
       OR NEW.gross_pay IS DISTINCT FROM OLD.gross_pay
       OR NEW.total_deductions IS DISTINCT FROM OLD.total_deductions
       OR NEW.net_pay IS DISTINCT FROM OLD.net_pay
       OR NEW.payroll_month IS DISTINCT FROM OLD.payroll_month
       OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
      RAISE EXCEPTION 'Payroll snapshot % is immutable in status %; create a new run_version revision instead.',
        OLD.id, OLD.status;
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_payroll_run_immutability ON public.payroll_runs;
CREATE TRIGGER trg_guard_payroll_run_immutability
  BEFORE UPDATE OR DELETE ON public.payroll_runs
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_payroll_run_immutability();

CREATE OR REPLACE FUNCTION public.prevent_payroll_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'payroll_audit_logs is append-only; UPDATE and DELETE are prohibited.';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_payroll_audit_log_mutation ON public.payroll_audit_logs;
CREATE TRIGGER trg_prevent_payroll_audit_log_mutation
  BEFORE UPDATE OR DELETE ON public.payroll_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_payroll_audit_log_mutation();

-- 6. Row-Level Security (Strict Org Isolation, Admin/HR Governance, Employee Published-Only Read)
ALTER TABLE public.payroll_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_audit_logs ENABLE ROW LEVEL SECURITY;

-- payroll_policies
DROP POLICY IF EXISTS "Org members can read active payroll policies" ON public.payroll_policies;
CREATE POLICY "Org members can read active payroll policies"
  ON public.payroll_policies FOR SELECT
  USING (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
  );

DROP POLICY IF EXISTS "Admin and HR manage payroll policies" ON public.payroll_policies;
CREATE POLICY "Admin and HR manage payroll policies"
  ON public.payroll_policies FOR ALL
  USING (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND public.current_user_role() IN ('admin', 'hr')
  )
  WITH CHECK (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND public.current_user_role() IN ('admin', 'hr')
  );

-- payroll_profiles (strictly Admin/HR only so raw UPI/bank fields are never exposed to employees)
DROP POLICY IF EXISTS "Admin and HR manage payroll profiles" ON public.payroll_profiles;
CREATE POLICY "Admin and HR manage payroll profiles"
  ON public.payroll_profiles FOR ALL
  USING (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND public.current_user_role() IN ('admin', 'hr')
  )
  WITH CHECK (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND public.current_user_role() IN ('admin', 'hr')
  );

-- payroll_runs
DROP POLICY IF EXISTS "Admin and HR manage org payroll runs" ON public.payroll_runs;
CREATE POLICY "Admin and HR manage org payroll runs"
  ON public.payroll_runs FOR ALL
  USING (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND public.current_user_role() IN ('admin', 'hr')
  )
  WITH CHECK (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND public.current_user_role() IN ('admin', 'hr')
  );

DROP POLICY IF EXISTS "Employees read own published payslips only" ON public.payroll_runs;
CREATE POLICY "Employees read own published payslips only"
  ON public.payroll_runs FOR SELECT
  USING (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND employee_id = (SELECT auth.uid())
    AND status IN ('PAYOUT_PENDING', 'PAID')
  );

-- payroll_audit_logs (Admin/HR append + read only)
DROP POLICY IF EXISTS "Admin and HR read payroll audit logs" ON public.payroll_audit_logs;
CREATE POLICY "Admin and HR read payroll audit logs"
  ON public.payroll_audit_logs FOR SELECT
  USING (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND public.current_user_role() IN ('admin', 'hr')
  );

DROP POLICY IF EXISTS "Admin and HR insert payroll audit logs" ON public.payroll_audit_logs;
CREATE POLICY "Admin and HR insert payroll audit logs"
  ON public.payroll_audit_logs FOR INSERT
  WITH CHECK (
    public.is_active_org_member()
    AND organization_id = public.current_org_id()
    AND public.current_user_role() IN ('admin', 'hr')
  );
