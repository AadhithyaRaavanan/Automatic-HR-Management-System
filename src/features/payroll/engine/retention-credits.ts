import { applyPayrollRounding } from "./calculator";
import type { PayrollRoundingMode } from "./types";

export type RetentionCreditStatus =
  | "ACCRUING"
  | "NOTICE_PERIOD"
  | "KT_COMPLETED"
  | "ELIGIBLE_FOR_PAYOUT"
  | "PAID"
  | "FORFEITED";

export interface RetentionCreditMonthlyRecord {
  id?: string;
  organization_id: string;
  employee_id: string;
  payroll_month: string;
  base_salary_snapshot: number;
  payable_salary_snapshot: number;
  lop_amount_snapshot: number;
  credit_percentage: number;
  credit_amount: number;
  status: RetentionCreditStatus;
  created_at?: string;
  updated_at?: string;
}

export interface RetentionAccountRecord {
  id?: string;
  organization_id: string;
  employee_id: string;
  notice_period_months: number;
  notice_start_date: string | null;
  relieving_date: string | null;
  kt_completed: boolean;
  kt_notes: string | null;
  status: RetentionCreditStatus;
  payout_released_at: string | null;
  payout_reference: string | null;
  updated_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface RetentionEmployeeSummary {
  employeeId: string;
  fullName: string;
  email: string;
  department: string | null;
  designation: string | null;
  employmentCategory: string;
  totalAccrued: number;
  latestMonthlyCredit: number;
  latestPayrollMonth: string | null;
  monthsCount: number;
  account: RetentionAccountRecord;
  ledger: RetentionCreditMonthlyRecord[];
}

export function isInternForRetentionCredits(emp: {
  employment_category?: string | null;
  employee_type?: string | null;
  role?: string | null;
  designation?: string | null;
  job_title?: string | null;
}): boolean {
  const category = String(emp.employment_category || emp.employee_type || "")
    .trim()
    .toLowerCase();
  const role = String(emp.role || "")
    .trim()
    .toLowerCase();
  const designation = String(emp.designation || emp.job_title || "")
    .trim()
    .toLowerCase();

  if (category === "intern" || role === "intern") return true;
  if (designation.includes("intern")) return true;
  return false;
}

export function computeRetentionCreditFromPayroll(params: {
  baseSalary: number;
  payableSalary: number;
  lopAmount?: number;
  creditPercentage?: number;
  isIntern?: boolean;
  roundingMode?: PayrollRoundingMode;
}): {
  eligible: boolean;
  baseSalarySnapshot: number;
  payableSalarySnapshot: number;
  lopAmountSnapshot: number;
  creditPercentage: number;
  creditAmount: number;
} {
  const pct =
    typeof params.creditPercentage === "number" && Number.isFinite(params.creditPercentage)
      ? params.creditPercentage
      : 10;

  if (params.isIntern) {
    return {
      eligible: false,
      baseSalarySnapshot: 0,
      payableSalarySnapshot: 0,
      lopAmountSnapshot: 0,
      creditPercentage: pct,
      creditAmount: 0,
    };
  }

  const baseSalarySnapshot = Math.max(0, Number(params.baseSalary || 0));
  const payableSalarySnapshot = Math.max(0, Number(params.payableSalary || 0));
  const lopAmountSnapshot =
    params.lopAmount !== undefined && Number.isFinite(Number(params.lopAmount))
      ? Math.max(0, Number(params.lopAmount))
      : Math.max(0, baseSalarySnapshot - payableSalarySnapshot);

  const creditAmount =
    payableSalarySnapshot > 0
      ? applyPayrollRounding(
          (payableSalarySnapshot * pct) / 100,
          params.roundingMode || "nearest_integer"
        )
      : 0;

  return {
    eligible: true,
    baseSalarySnapshot: Number(baseSalarySnapshot.toFixed(2)),
    payableSalarySnapshot: Number(payableSalarySnapshot.toFixed(2)),
    lopAmountSnapshot: Number(lopAmountSnapshot.toFixed(2)),
    creditPercentage: Number(pct.toFixed(2)),
    creditAmount,
  };
}

export function extractPayableSalaryFromPayrollRun(run: {
  net_pay?: number | null;
  gross_pay?: number | null;
  total_deductions?: number | null;
  calculation_breakdown?: any;
}): {
  baseSalary: number;
  payableSalary: number;
  lopAmount: number;
} {
  const bd =
    run?.calculation_breakdown && typeof run.calculation_breakdown === "object"
      ? run.calculation_breakdown
      : null;

  const baseSalary = Number(
    bd?.monthlySalary ?? bd?.proratedBaseBeforeUnpaid ?? run?.gross_pay ?? 0
  );

  if (
    bd &&
    typeof bd.proratedBaseBeforeUnpaid === "number" &&
    typeof bd.unpaidDeduction === "number"
  ) {
    const lopAmount = Math.max(0, Number(bd.unpaidDeduction || 0));
    const payableSalary = Math.max(0, Number(bd.proratedBaseBeforeUnpaid || 0) - lopAmount);
    return { baseSalary, payableSalary, lopAmount };
  }

  const payableSalary = Math.max(
    0,
    Number(run?.net_pay ?? bd?.netPay ?? run?.gross_pay ?? 0)
  );
  const lopAmount = Math.max(
    0,
    Number(bd?.unpaidDeduction ?? Math.max(0, baseSalary - payableSalary))
  );
  return { baseSalary, payableSalary, lopAmount };
}

export function resolveRetentionStatus(
  account: Partial<RetentionAccountRecord>
): RetentionCreditStatus {
  if (account.status === "PAID" || Boolean(account.payout_released_at)) {
    return "PAID";
  }
  if (account.status === "FORFEITED") {
    return "FORFEITED";
  }
  if (account.kt_completed && account.relieving_date) {
    return "ELIGIBLE_FOR_PAYOUT";
  }
  if (account.kt_completed) {
    return "KT_COMPLETED";
  }
  if (account.notice_start_date || account.relieving_date) {
    return "NOTICE_PERIOD";
  }
  return "ACCRUING";
}
