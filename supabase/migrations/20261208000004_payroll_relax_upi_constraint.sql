-- ============================================================================
-- Allow selecting 'upi' payment method label cleanly without requiring a raw
-- UPI ID string in payroll_profiles (bank/UPI credentials are stored separately).
-- Additive & idempotent.
-- ============================================================================

ALTER TABLE public.payroll_profiles
  DROP CONSTRAINT IF EXISTS chk_payroll_profile_upi_required;
