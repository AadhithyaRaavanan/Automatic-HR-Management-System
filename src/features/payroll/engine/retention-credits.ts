import { applyPayrollRounding } from "./calculator";
import { getTodayIsoInTimezone } from "./calendar";
import type { PayrollRoundingMode } from "./types";

export type RetentionLifecycleStatus =
  | "ACCRUING"
  | "ELIGIBLE"
  | "APPROVED_FOR_RELEASE"
  | "PAID"
  | "FORFEITED";

export type RetentionCreditStatus =
  | RetentionLifecycleStatus
  | "NOTICE_PERIOD"
  | "KT_COMPLETED"
  | "ELIGIBLE_FOR_PAYOUT";

export type RetentionLedgerEntryType =
  | "ACCRUAL"
  | "REVERSAL"
  | "RELEASE"
  | "FORFEIT"
  | "ADJUSTMENT";

export type RetentionSkipReason =
  | "intern"
  | "test_account"
  | "payroll_not_approved"
  | "missing_salary"
  | "zero_payable";

export interface RetentionLedgerEntry {
  id?: string;
  organization_id: string;
  employee_id: string;
  payroll_month: string;
  payroll_run_id?: string | null;
  run_version: number;
  entry_type: RetentionLedgerEntryType;
  basis_amount: number;
  rate: number;
  amount: number;
  policy_version: string;
  reason?: string | null;
  actor_id?: string | null;
  created_at?: string;
}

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
  notice_end_date?: string | null;
  relieving_date: string | null;
  kt_completed: boolean;
  kt_notes: string | null;
  kt_verified_by?: string | null;
  kt_verified_at?: string | null;
  approved_for_release_by?: string | null;
  approved_for_release_at?: string | null;
  status: RetentionCreditStatus;
  payout_released_at: string | null;
  payout_released_by?: string | null;
  payout_reference: string | null;
  forfeited_by?: string | null;
  forfeited_at?: string | null;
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
  heldBalance: number;
  forfeitedAmount: number;
  releasedAmount: number;
  latestMonthlyCredit: number;
  latestPayrollMonth: string | null;
  monthsCount: number;
  lifecycleStatus: RetentionLifecycleStatus;
  releaseCheck: {
    allowed: boolean;
    reasons: string[];
    noticeEndDate: string | null;
  };
  account: RetentionAccountRecord;
  ledger: RetentionLedgerEntry[];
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
  const designation = String(emp.designation || emp.job_title || "").trim();

  if (category === "intern" || role === "intern") return true;
  if (/\bintern\b/i.test(designation) || /\bintern\b/i.test(role)) return true;
  return false;
}

export function isTestAccountForRetentionCredits(emp: {
  full_name?: string | null;
  email?: string | null;
  is_test_account?: boolean | null;
  is_synthetic?: boolean | null;
}): boolean {
  if (emp.is_test_account || emp.is_synthetic) return true;
  const name = String(emp.full_name || "").trim();
  const email = String(emp.email || "").trim().toLowerCase();
  if (/^kpi\s*tasks?\s*test/i.test(name)) return true;
  if (email.startsWith("kpi-tasks-") || email.endsWith(".test")) return true;
  return false;
}

export function isApprovedPayrollRunStatus(status?: string | null): boolean {
  const norm = String(status || "").trim().toUpperCase();
  return norm === "APPROVED" || norm === "PAYOUT_PENDING" || norm === "PAID";
}

export function computeNoticeEndDate(
  noticeStartDate?: string | null,
  noticePeriodMonths: number = 2
): string | null {
  if (!noticeStartDate || !/^\d{4}-\d{2}-\d{2}$/.test(noticeStartDate)) return null;
  const [y, m, d] = noticeStartDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + Math.max(0, noticePeriodMonths), d, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(
    dt.getUTCDate()
  ).padStart(2, "0")}`;
}

export function formatDdMmYyyy(value?: string | null): string {
  if (!value) return "—";
  const iso = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return value;
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

export function computeRetentionCreditFromPayroll(params: {
  baseSalary: number;
  payableSalary: number;
  lopAmount?: number;
  creditPercentage?: number;
  isIntern?: boolean;
  isTestAccount?: boolean;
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

  if (params.isIntern || params.isTestAccount) {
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

  if (bd && typeof bd.proratedBaseSalary === "number" && Number.isFinite(bd.proratedBaseSalary)) {
    const lopAmount = Math.max(0, Number(bd.lopAmount ?? bd.unpaidDeduction ?? 0));
    const payableSalary = Math.max(0, Number(bd.proratedBaseSalary));
    return { baseSalary, payableSalary, lopAmount };
  }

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

export function computeRetentionBalanceFromLedger(
  ledger: RetentionLedgerEntry[] = []
): {
  heldBalance: number;
  grossAccrued: number;
  releasedAmount: number;
  forfeitedAmount: number;
} {
  let held = 0;
  let grossAccrued = 0;
  let released = 0;
  let forfeited = 0;

  for (const entry of ledger) {
    const amt = Number(entry.amount || 0);
    held += amt;
    if (
      entry.entry_type === "ACCRUAL" ||
      entry.entry_type === "REVERSAL" ||
      entry.entry_type === "ADJUSTMENT"
    ) {
      grossAccrued += amt;
    } else if (entry.entry_type === "RELEASE") {
      released += Math.abs(amt);
    } else if (entry.entry_type === "FORFEIT") {
      forfeited += Math.abs(amt);
    }
  }

  return {
    heldBalance: Number(held.toFixed(2)),
    grossAccrued: Number(grossAccrued.toFixed(2)),
    releasedAmount: Number(released.toFixed(2)),
    forfeitedAmount: Number(forfeited.toFixed(2)),
  };
}

export function canReleaseRetentionPayout(
  account: Partial<RetentionAccountRecord>,
  ledger: RetentionLedgerEntry[] = [],
  asOfDate: string = getTodayIsoInTimezone("Asia/Kolkata")
): {
  allowed: boolean;
  reasons: string[];
  noticeEndDate: string | null;
} {
  const { heldBalance, forfeitedAmount, releasedAmount } =
    computeRetentionBalanceFromLedger(ledger);
  const noticeMonths = Number(account.notice_period_months ?? 2);
  const noticeEndDate =
    account.notice_end_date ||
    computeNoticeEndDate(account.notice_start_date, noticeMonths);
  const reasons: string[] = [];

  if (account.status === "PAID" || releasedAmount > 0) {
    reasons.push("Retention credits have already been paid.");
  }
  if (account.status === "FORFEITED" || forfeitedAmount > 0) {
    reasons.push("Retention credits have been forfeited.");
  }
  if (heldBalance <= 0) {
    reasons.push("No positive held retention balance available.");
  }
  if (!account.kt_completed) {
    reasons.push("Knowledge Transfer (KT) must be verified and completed.");
  }
  if (!account.notice_start_date || !noticeEndDate) {
    reasons.push("Notice start date is required.");
  } else if (noticeEndDate > asOfDate) {
    reasons.push(`2-month notice period ends on ${formatDdMmYyyy(noticeEndDate)}.`);
  }
  if (!account.relieving_date) {
    reasons.push("Relieving date is required.");
  } else if (account.relieving_date > asOfDate) {
    reasons.push(`Relieving date (${formatDdMmYyyy(account.relieving_date)}) has not passed.`);
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    noticeEndDate,
  };
}

/**
 * Single centralized lifecycle status derivation:
 * ACCRUING -> ELIGIBLE -> APPROVED_FOR_RELEASE -> PAID | FORFEITED
 */
export function deriveRetentionLifecycleStatus(
  account: Partial<RetentionAccountRecord>,
  ledger: RetentionLedgerEntry[] = [],
  asOfDate: string = getTodayIsoInTimezone("Asia/Kolkata")
): RetentionLifecycleStatus {
  const { forfeitedAmount, releasedAmount } = computeRetentionBalanceFromLedger(ledger);

  if (account.status === "FORFEITED" || forfeitedAmount > 0) {
    return "FORFEITED";
  }
  if (account.status === "PAID" || Boolean(account.payout_released_at) || releasedAmount > 0) {
    return "PAID";
  }
  if (account.status === "APPROVED_FOR_RELEASE" || Boolean(account.approved_for_release_at)) {
    return "APPROVED_FOR_RELEASE";
  }
  if (canReleaseRetentionPayout(account, ledger, asOfDate).allowed) {
    return "ELIGIBLE";
  }
  return "ACCRUING";
}

export function resolveRetentionStatus(
  account: Partial<RetentionAccountRecord>,
  ledger: RetentionLedgerEntry[] = [],
  asOfDate?: string
): RetentionCreditStatus {
  return deriveRetentionLifecycleStatus(account, ledger, asOfDate);
}
