-- Payroll & Payouts Hardening Migration (H9, M9, M11, M14 / H7)

-- 0. H9: Ensure employees.exit_date column exists for leaver proration
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS exit_date date;

-- 1. M9: Enforce unique UTR/payout_reference per organization on PAID runs
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_runs_org_payout_reference_paid
  ON public.payroll_runs (organization_id, payout_reference)
  WHERE payout_reference IS NOT NULL AND status = 'PAID';

-- 2. M11: Webhook event deduplication table for payout reconciliation replay protection
CREATE TABLE IF NOT EXISTS public.payout_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  payroll_run_id uuid REFERENCES public.payroll_runs(id) ON DELETE SET NULL,
  provider_status text,
  signed_timestamp timestamptz,
  payload_hash text,
  processed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_payout_webhook_events_org_processed
  ON public.payout_webhook_events (organization_id, processed_at DESC);

ALTER TABLE public.payout_webhook_events ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'payout_webhook_events'
      AND policyname = 'payout_webhook_events_admin_select'
  ) THEN
    CREATE POLICY payout_webhook_events_admin_select
      ON public.payout_webhook_events
      FOR SELECT
      USING (
        EXISTS (
          SELECT 1 FROM public.organization_members om
          WHERE om.organization_id = payout_webhook_events.organization_id
            AND om.user_id = auth.uid()
            AND om.role IN ('admin', 'hr')
        )
      );
  END IF;
END $$;

-- 3. M14 / H7: Atomic CAS status transition + audit log RPC
CREATE OR REPLACE FUNCTION public.transition_payroll_run_status(
  p_run_id uuid,
  p_organization_id uuid,
  p_expected_status text,
  p_to_status text,
  p_actor_id uuid DEFAULT NULL,
  p_payout_idempotency_key text DEFAULT NULL,
  p_payout_reference text DEFAULT NULL,
  p_approved_by uuid DEFAULT NULL,
  p_approved_at timestamptz DEFAULT NULL,
  p_paid_at timestamptz DEFAULT NULL,
  p_audit_action text DEFAULT 'PAYROLL_STATUS_TRANSITION',
  p_audit_details jsonb DEFAULT '{}'::jsonb
)
RETURNS public.payroll_runs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated public.payroll_runs;
BEGIN
  UPDATE public.payroll_runs
  SET
    status = p_to_status,
    payout_idempotency_key = COALESCE(p_payout_idempotency_key, payout_idempotency_key),
    payout_reference = COALESCE(p_payout_reference, payout_reference),
    approved_by = COALESCE(p_approved_by, approved_by),
    approved_at = COALESCE(p_approved_at, approved_at),
    paid_at = COALESCE(p_paid_at, paid_at),
    updated_at = now()
  WHERE id = p_run_id
    AND organization_id = p_organization_id
    AND status = p_expected_status
  RETURNING * INTO v_updated;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CAS_CONFLICT: Payroll run % not found or status is no longer %', p_run_id, p_expected_status
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.payroll_audit_logs (
    organization_id,
    payroll_run_id,
    employee_id,
    payroll_month,
    actor_id,
    action,
    from_status,
    to_status,
    details
  ) VALUES (
    p_organization_id,
    v_updated.id,
    v_updated.employee_id,
    v_updated.payroll_month,
    p_actor_id,
    COALESCE(NULLIF(trim(p_audit_action), ''), 'PAYROLL_STATUS_TRANSITION'),
    p_expected_status,
    p_to_status,
    COALESCE(p_audit_details, '{}'::jsonb)
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.transition_payroll_run_status(
  uuid, uuid, text, text, uuid, text, text, uuid, timestamptz, timestamptz, text, jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transition_payroll_run_status(
  uuid, uuid, text, text, uuid, text, text, uuid, timestamptz, timestamptz, text, jsonb
) TO service_role;
