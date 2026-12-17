-- Allow PostgreSQL FK `ON DELETE SET NULL` cascading from deleted employees, payroll_runs,
-- or auth.users to unlink nullable references on `public.payroll_audit_logs` without
-- weakening append-only protection against unauthorized manual UPDATE or DELETE statements.

ALTER TABLE public.payroll_audit_logs
  DROP CONSTRAINT IF EXISTS payroll_audit_logs_actor_id_fkey;

ALTER TABLE public.payroll_audit_logs
  ADD CONSTRAINT payroll_audit_logs_actor_id_fkey
  FOREIGN KEY (actor_id)
  REFERENCES auth.users(id)
  ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.prevent_payroll_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.organization_id IS NOT DISTINCT FROM OLD.organization_id
     AND NEW.payroll_month IS NOT DISTINCT FROM OLD.payroll_month
     AND NEW.action IS NOT DISTINCT FROM OLD.action
     AND NEW.from_status IS NOT DISTINCT FROM OLD.from_status
     AND NEW.to_status IS NOT DISTINCT FROM OLD.to_status
     AND NEW.details IS NOT DISTINCT FROM OLD.details
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND (
       (NEW.employee_id IS NULL AND OLD.employee_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = OLD.employee_id))
       OR NEW.employee_id IS NOT DISTINCT FROM OLD.employee_id
     )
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

  RAISE EXCEPTION 'payroll_audit_logs is append-only; UPDATE and DELETE are prohibited.';
END;
$$;

NOTIFY pgrst, 'reload schema';
