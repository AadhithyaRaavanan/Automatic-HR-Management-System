-- Retention Credits (10% of actual payable/earned salary after LOP, excluding interns)
-- Separate from regular monthly net_pay; paid out as cash after 2-month notice & KT completion.

CREATE TABLE IF NOT EXISTS public.employee_retention_credits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  payroll_month text NOT NULL CHECK (payroll_month ~ '^\d{4}-\d{2}$'),
  base_salary_snapshot numeric(12,2) NOT NULL DEFAULT 0,
  payable_salary_snapshot numeric(12,2) NOT NULL DEFAULT 0,
  lop_amount_snapshot numeric(12,2) NOT NULL DEFAULT 0,
  credit_percentage numeric(5,2) NOT NULL DEFAULT 10.00,
  credit_amount numeric(12,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'ACCRUING'
    CHECK (status IN (
      'ACCRUING',
      'NOTICE_PERIOD',
      'KT_COMPLETED',
      'ELIGIBLE_FOR_PAYOUT',
      'PAID',
      'FORFEITED'
    )),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, employee_id, payroll_month)
);

CREATE INDEX IF NOT EXISTS idx_employee_retention_credits_org_month
  ON public.employee_retention_credits(organization_id, payroll_month);

CREATE INDEX IF NOT EXISTS idx_employee_retention_credits_emp_month
  ON public.employee_retention_credits(organization_id, employee_id, payroll_month DESC);

CREATE TABLE IF NOT EXISTS public.employee_retention_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  notice_period_months integer NOT NULL DEFAULT 2 CHECK (notice_period_months >= 0),
  notice_start_date date,
  relieving_date date,
  kt_completed boolean NOT NULL DEFAULT false,
  kt_notes text,
  status text NOT NULL DEFAULT 'ACCRUING'
    CHECK (status IN (
      'ACCRUING',
      'NOTICE_PERIOD',
      'KT_COMPLETED',
      'ELIGIBLE_FOR_PAYOUT',
      'PAID',
      'FORFEITED'
    )),
  payout_released_at timestamptz,
  payout_reference text,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, employee_id)
);

CREATE INDEX IF NOT EXISTS idx_employee_retention_accounts_org_emp
  ON public.employee_retention_accounts(organization_id, employee_id);

-- Row-Level Security
ALTER TABLE public.employee_retention_credits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_retention_accounts ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_retention_credits TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_retention_accounts TO authenticated;

-- Admin: full SELECT/INSERT/UPDATE within organization
DROP POLICY IF EXISTS "Admin manage retention credits" ON public.employee_retention_credits;
CREATE POLICY "Admin manage retention credits"
  ON public.employee_retention_credits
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

-- Eligible non-intern employee: read-only SELECT on own rows
DROP POLICY IF EXISTS "Employee read own retention credits" ON public.employee_retention_credits;
CREATE POLICY "Employee read own retention credits"
  ON public.employee_retention_credits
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

-- Admin: full SELECT/INSERT/UPDATE within organization on accounts
DROP POLICY IF EXISTS "Admin manage retention accounts" ON public.employee_retention_accounts;
CREATE POLICY "Admin manage retention accounts"
  ON public.employee_retention_accounts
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

-- Eligible non-intern employee: read-only SELECT on own account
DROP POLICY IF EXISTS "Employee read own retention account" ON public.employee_retention_accounts;
CREATE POLICY "Employee read own retention account"
  ON public.employee_retention_accounts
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
