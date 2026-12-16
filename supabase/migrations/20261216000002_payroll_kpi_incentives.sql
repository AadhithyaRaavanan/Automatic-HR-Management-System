-- ============================================================================
-- Phase 8: Opt-in Additive KPI-to-Payroll Incentive Policy Support
-- Disabled by default per organization; contractual base salary is never reduced.
-- ============================================================================

ALTER TABLE public.payroll_policies
    ADD COLUMN IF NOT EXISTS kpi_incentive_config JSONB NOT NULL DEFAULT '{
        "enabled": false,
        "mode": "slab_bonus",
        "minScoreThreshold": 75,
        "maxIncentiveCap": 5000,
        "fixedBonusAmount": 1500,
        "percentOfMonthlySalary": 5,
        "eligibleCategories": ["full_time", "part_time", "intern"],
        "evaluationPeriod": "payroll_month",
        "incompleteKpiHandling": "flag_for_review",
        "slabs": [
            {"minScore": 90, "bonusAmount": 3000, "percentOfSalary": 10},
            {"minScore": 75, "bonusAmount": 1500, "percentOfSalary": 5}
        ]
    }'::jsonb;

ALTER TABLE public.payroll_runs
    ADD COLUMN IF NOT EXISTS kpi_incentive_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;

NOTIFY pgrst, 'reload schema';
