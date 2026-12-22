import "server-only";

import { calculateEmployeePayroll } from "@/features/payroll/engine/calculator";
import {
  DEFAULT_KPI_INCENTIVE_CONFIG,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine/calendar";
import type {
  KpiEvaluationPeriod,
  KpiIncentiveConfig,
  KpiIncentiveMode,
  KpiIncompleteHandling,
  PayrollAttendanceDayInput,
  PayrollCalculationInput,
  PayrollCalculationResult,
  PayrollEmployeeInput,
  PayrollException,
  PayrollHolidayInput,
  PayrollKpiSnapshotInput,
  PayrollLeaveBalanceInput,
  PayrollLeaveRequestInput,
  PayrollMonthOverviewRow,
  PayrollOverviewStatus,
  PayrollPolicyConfig,
  PayrollRegularizationInput,
  PayrollSalaryProfileInput,
} from "@/features/payroll/engine/types";
import { normalizeLeaveCategoryCode } from "@/features/leave/zenxea-leave-engine";
import {
  NetBankingRailType,
  PaymentMethodType,
  groupPayrollExceptionsForDisplay,
  isPayslipPublishedToEmployee,
  isSupportedNetBankingRail,
  isSupportedPaymentMethod,
  maskBankAccount,
  maskPayoutLinkContact,
  maskUpiId,
  normalizePayrollDepartmentLabel,
} from "@/features/payroll/mock-data";

export interface PayrollActionableException extends PayrollException {
  sourceHref: string;
  sourceLabel: string;
}

export interface DirectoryPayrollEmployee {
  employeeId: string;
  fullName: string;
  email: string;
  department: string;
  designation: string;
  joinedOn: string;
  exitDate?: string | null;
  status: string;
  profile: {
    id: string | null;
    monthlySalary: number;
    paymentMethod: PaymentMethodType;
    netBankingRail?: NetBankingRailType;
    upiId: string;
    upiIdMasked: string;
    bankName: string;
    accountHolder: string;
    maskedAccount: string;
    ifsc: string;
    payoutLinkEmail?: string;
    payoutLinkPhone?: string;
    payoutLinkContactMasked?: string;
    updatedAt: string;
  };
}

export function isMissingPayrollTableError(error: unknown): boolean {
  const err = error as { code?: string; message?: string } | null;
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  return (
    code === "PGRST205" ||
    code === "42P01" ||
    /could not find the table|relation .* does not exist|schema cache/i.test(msg)
  );
}

export function resolveEmployeeJoinedOn(
  empRow: any,
  onbRow?: any
): string {
  const isoRegex = /^\d{4}-\d{2}-\d{2}$/;
  const candidates = [
    empRow?.joined_on,
    empRow?.joining_date,
    onbRow?.joining_date,
    onbRow?.date_of_joining,
    empRow?.created_at ? String(empRow.created_at).slice(0, 10) : null,
  ];
  for (const raw of candidates) {
    const val = typeof raw === "string" ? raw.trim().slice(0, 10) : "";
    if (isoRegex.test(val)) return val;
  }
  return "2026-01-01";
}

export function extractOnboardingSalaryAmount(source: {
  employee?: any;
  onboarding?: any;
  auditLog?: any;
}): number {
  const candidates = [
    source.employee?.monthly_salary,
    source.employee?.fixed_salary,
    source.employee?.salary,
    source.employee?.salary_inr,
    source.onboarding?.monthly_salary,
    source.onboarding?.fixed_salary,
    source.onboarding?.salary,
    source.onboarding?.salary_inr,
    source.auditLog?.new_data?.salary_inr,
    source.auditLog?.new_data?.monthly_salary,
    source.auditLog?.new_data?.salary,
  ];
  for (const val of candidates) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) {
      return Math.round(num);
    }
  }
  return 0;
}

export async function syncEmployeePayrollSalaryProfile(params: {
  db: any;
  organizationId: string;
  employeeId: string;
  monthlySalary: number;
  effectiveFrom?: string | null;
  actorId?: string | null;
  onboarding?: any | null;
  preserveExistingPositive?: boolean;
}): Promise<{ synced: boolean; profile: any | null }> {
  const {
    db,
    organizationId,
    employeeId,
    effectiveFrom,
    actorId,
    onboarding,
    preserveExistingPositive = false,
  } = params;
  const salary = Math.round(Number(params.monthlySalary || 0));
  if (!organizationId || !employeeId || !Number.isFinite(salary) || salary <= 0) {
    return { synced: false, profile: null };
  }

  try {
    const existingRes = await db
      .from("payroll_profiles")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("employee_id", employeeId)
      .maybeSingle();

    if (existingRes?.error && isMissingPayrollTableError(existingRes.error)) {
      return { synced: false, profile: null };
    }

    const existing = existingRes?.data || null;
    if (preserveExistingPositive && existing && Number(existing.monthly_salary || 0) > 0) {
      return { synced: false, profile: existing };
    }

    const storedBankAcct = String(
      existing?.masked_account ||
        existing?.account_number_last4 ||
        onboarding?.bank_account_number ||
        ""
    ).trim();
    const storedBankName = String(existing?.bank_name || onboarding?.bank_name || "").trim();
    const storedHolder = String(
      existing?.account_holder || onboarding?.bank_account_holder || ""
    ).trim();
    const storedIfsc = String(existing?.ifsc_code || onboarding?.bank_ifsc || "")
      .trim()
      .toUpperCase();

    const paymentMethod: PaymentMethodType = isSupportedPaymentMethod(existing?.payment_method)
      ? existing.payment_method
      : storedBankAcct
      ? "net_banking"
      : "upi";

    let upiId = String(existing?.upi_id || "").trim();

    const currentMonthStart = `${new Date().toISOString().slice(0, 7)}-01`;
    const effectiveDate =
      typeof effectiveFrom === "string" && /^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom.slice(0, 10))
        ? effectiveFrom.slice(0, 10)
        : currentMonthStart;

    const payload: Record<string, any> = {
      organization_id: organizationId,
      employee_id: employeeId,
      monthly_salary: salary,
      payment_method: paymentMethod,
      upi_id: paymentMethod === "upi" ? upiId || null : upiId || null,
      upi_id_masked:
        existing?.upi_id_masked ||
        (paymentMethod === "upi" ? (upiId ? maskUpiId(upiId) : null) : null),
      bank_name: storedBankName || null,
      account_holder: storedHolder || null,
      account_number_last4: storedBankAcct
        ? storedBankAcct.replace(/\D/g, "").slice(-4) || null
        : existing?.account_number_last4 || null,
      masked_account: storedBankAcct
        ? maskBankAccount(storedBankAcct)
        : existing?.masked_account || null,
      ifsc_code: storedIfsc || null,
      effective_from: existing?.effective_from || effectiveDate,
      updated_by: actorId || existing?.updated_by || null,
      updated_at: new Date().toISOString(),
    };

    const upsertRes = await db
      .from("payroll_profiles")
      .upsert(payload, { onConflict: "organization_id,employee_id" })
      .select("*")
      .maybeSingle();

    if (upsertRes?.error) {
      return { synced: false, profile: existing };
    }
    return { synced: true, profile: upsertRes?.data || payload };
  } catch {
    return { synced: false, profile: null };
  }
}

export async function syncMissingPayrollProfilesFromOnboarding(params: {
  db: any;
  organizationId: string;
  actorId?: string | null;
}): Promise<{ syncedCount: number; syncedEmployeeIds: string[] }> {
  const { db, organizationId, actorId } = params;
  const dir = await listOrgPayrollDirectory(db, organizationId);
  const syncedIds = dir.employees
    .filter((e) => e.profile.monthlySalary > 0)
    .map((e) => e.employeeId);
  // listOrgPayrollDirectory automatically hydrates & persists missing profiles from onboarding/audit_logs
  return {
    syncedCount: syncedIds.length,
    syncedEmployeeIds: syncedIds,
  };
}

export function normalizeKpiIncentiveConfig(raw: any): KpiIncentiveConfig {
  const src = raw && typeof raw === "object" ? raw : {};
  const mode: KpiIncentiveMode = ["fixed_bonus", "percent_of_salary", "slab_bonus"].includes(
    String(src.mode || "")
  )
    ? (String(src.mode) as KpiIncentiveMode)
    : DEFAULT_KPI_INCENTIVE_CONFIG.mode;
  const evaluationPeriod: KpiEvaluationPeriod =
    src.evaluationPeriod === "previous_month" ? "previous_month" : "payroll_month";
  const incompleteKpiHandling: KpiIncompleteHandling =
    src.incompleteKpiHandling === "skip_incentive" ? "skip_incentive" : "flag_for_review";
  const minThresholdRaw = Number(src.minScoreThreshold);
  const minScoreThreshold =
    Number.isFinite(minThresholdRaw) && minThresholdRaw >= 0 && minThresholdRaw <= 100
      ? minThresholdRaw
      : DEFAULT_KPI_INCENTIVE_CONFIG.minScoreThreshold;
  const capRaw =
    src.maxIncentiveCap === null || src.maxIncentiveCap === "" || src.maxIncentiveCap === undefined
      ? null
      : Number(src.maxIncentiveCap);
  const maxIncentiveCap =
    capRaw !== null && Number.isFinite(capRaw) && capRaw >= 0 ? Math.round(capRaw) : null;
  const pctCapRaw =
    src.maxPercentOfPayableSalary === null ||
    src.maxPercentOfPayableSalary === "" ||
    src.maxPercentOfPayableSalary === undefined
      ? null
      : Number(src.maxPercentOfPayableSalary);
  const maxPercentOfPayableSalary =
    pctCapRaw !== null && Number.isFinite(pctCapRaw) && pctCapRaw >= 0 && pctCapRaw <= 100
      ? pctCapRaw
      : null;
  const prorateByAttendance =
    src.prorateByAttendance === undefined ? true : Boolean(src.prorateByAttendance);
  const fixedRaw = Number(src.fixedBonusAmount);
  const fixedBonusAmount =
    Number.isFinite(fixedRaw) && fixedRaw >= 0
      ? Math.round(fixedRaw)
      : DEFAULT_KPI_INCENTIVE_CONFIG.fixedBonusAmount;
  const pctRaw = Number(src.percentOfMonthlySalary);
  const percentOfMonthlySalary =
    Number.isFinite(pctRaw) && pctRaw >= 0 && pctRaw <= 100
      ? pctRaw
      : DEFAULT_KPI_INCENTIVE_CONFIG.percentOfMonthlySalary;
  const eligibleCategories = Array.isArray(src.eligibleCategories)
    ? src.eligibleCategories
        .map((c: unknown) => String(c || "").trim().toLowerCase())
        .filter((c: string) => Boolean(c) && c !== "intern")
    : DEFAULT_KPI_INCENTIVE_CONFIG.eligibleCategories;
  const slabs = Array.isArray(src.slabs)
    ? src.slabs
        .map((s: any) => ({
          minScore: Number(s?.minScore || 0),
          ...(typeof s?.bonusAmount === "number" && Number.isFinite(s.bonusAmount)
            ? { bonusAmount: Math.max(0, s.bonusAmount) }
            : {}),
          ...(typeof s?.percentOfSalary === "number" && Number.isFinite(s.percentOfSalary)
            ? { percentOfSalary: Math.max(0, s.percentOfSalary) }
            : {}),
        }))
        .filter((s: any) => Number.isFinite(s.minScore) && s.minScore >= 0 && s.minScore <= 100)
    : DEFAULT_KPI_INCENTIVE_CONFIG.slabs;

  return {
    enabled: Boolean(src.enabled),
    mode,
    minScoreThreshold,
    maxIncentiveCap,
    maxPercentOfPayableSalary,
    prorateByAttendance,
    fixedBonusAmount,
    percentOfMonthlySalary,
    eligibleCategories,
    evaluationPeriod,
    incompleteKpiHandling,
    slabs,
  };
}

function getPreviousMonthKey(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  if (!y || !m) return monthKey;
  if (m === 1) return `${y - 1}-12`;
  return `${y}-${String(m - 1).padStart(2, "0")}`;
}

export async function loadActivePayrollPolicy(
  db: any,
  organizationId: string
): Promise<Partial<PayrollPolicyConfig>> {
  try {
    let { data, error } = await db
      .from("payroll_policies")
      .select(
        "policy_version, divisor_mode, custom_divisor_days, effective_from, rounding_mode, timezone, weekly_off_days, saturday_rule, weekly_off_work_rule, kpi_incentive_config"
      )
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .order("effective_from", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (
      error &&
      /column .* (does not exist|schema cache)/i.test(String(error.message || ""))
    ) {
      const fallback = await db
        .from("payroll_policies")
        .select("policy_version, divisor_mode, effective_from, rounding_mode, timezone, weekly_off_days")
        .eq("organization_id", organizationId)
        .eq("is_active", true)
        .order("effective_from", { ascending: false })
        .limit(1)
        .maybeSingle();
      data = fallback.data;
      error = fallback.error;
    }

    if (error || !data) return {};
    const rawPolicyVersion = String(data.policy_version || "").trim();
    const isLegacyPolicy = !rawPolicyVersion || rawPolicyVersion < "2026.3.0";
    const resolvedDivisorMode =
      isLegacyPolicy && (data.divisor_mode === "30_days" || data.divisor_mode === "24_days")
        ? "scheduled_working_days"
        : data.divisor_mode || "scheduled_working_days";
    return {
      policyVersion: isLegacyPolicy ? "2026.3.0" : rawPolicyVersion,
      divisorMode: resolvedDivisorMode,
      customDivisorDays:
        typeof data.custom_divisor_days === "number" && data.custom_divisor_days > 0
          ? data.custom_divisor_days
          : null,
      effectiveFrom: data.effective_from || null,
      roundingMode: data.rounding_mode,
      timezone: data.timezone,
      weeklyOffDays: Array.isArray(data.weekly_off_days) ? data.weekly_off_days : [0],
      saturdayRule: data.saturday_rule || "working",
      weeklyOffWorkRule: data.weekly_off_work_rule || "exclude_from_payable",
      ...(data.kpi_incentive_config
        ? { kpiIncentiveConfig: normalizeKpiIncentiveConfig(data.kpi_incentive_config) }
        : {}),
    };
  } catch {
    return {};
  }
}

export function resolveMonthlySalaryFromBreakdown(breakdown: any): number {
  if (!breakdown || typeof breakdown !== "object") return 0;
  const direct = Number(breakdown.monthlySalary ?? breakdown.monthly_salary ?? 0);
  if (Number.isFinite(direct) && direct > 0) {
    return Math.round(direct);
  }
  const dailyRate = Number(breakdown.dailyRate || 0);
  const divisorDays = Number(breakdown.divisorDays || 0);
  if (Number.isFinite(dailyRate) && dailyRate > 0 && Number.isFinite(divisorDays) && divisorDays > 0) {
    return Math.round(dailyRate * divisorDays);
  }
  return 0;
}

export async function listOrgPayrollDirectory(
  db: any,
  organizationId: string
): Promise<{
  employees: DirectoryPayrollEmployee[];
  migrationPending: boolean;
}> {
  let { data: empRows, error: empErr } = await db
    .from("employees")
    .select(
      "id, full_name, email, joined_on, exit_date, status, departments:department_id(name), job_titles:job_title_id(title_name)"
    )
    .eq("organization_id", organizationId)
    .order("full_name", { ascending: true });

  if (
    empErr &&
    /column .* does not exist|could not find|relationship|schema cache/i.test(
      String(empErr.message || "")
    )
  ) {
    const noExitRes = await db
      .from("employees")
      .select(
        "id, full_name, email, joined_on, status, departments:department_id(name), job_titles:job_title_id(title_name)"
      )
      .eq("organization_id", organizationId)
      .order("full_name", { ascending: true });
    empRows = noExitRes.data;
    empErr = noExitRes.error;

    if (
      empErr &&
      /column .* does not exist|could not find|relationship|schema cache/i.test(
        String(empErr.message || "")
      )
    ) {
      const fallbackRes = await db
        .from("employees")
        .select("id, full_name, email, joined_on, status")
        .eq("organization_id", organizationId)
        .order("full_name", { ascending: true });
      empRows = fallbackRes.data;
      empErr = fallbackRes.error;
    }
  }

  if (empErr) {
    throw new Error(empErr.message || "Failed to load organization employees.");
  }

  let profileRows: any[] = [];
  let onboardingRows: any[] = [];
  let runRows: any[] = [];
  let migrationPending = false;
  try {
    const [profRes, onbRes, runsRes] = await Promise.all([
      db
        .from("payroll_profiles")
        .select("*")
        .eq("organization_id", organizationId)
        .order("updated_at", { ascending: true }),
      (empRows || []).length > 0
        ? Promise.resolve(
            db
              .from("onboarding_profiles")
              .select("user_id, bank_name, bank_account_holder, bank_account_number, bank_ifsc, phone, personal_email")
              .in(
                "user_id",
                (empRows || []).map((e: any) => e.id).filter(Boolean)
              )
          ).catch(() => ({ data: [] }))
        : Promise.resolve({ data: [] }),
      (empRows || []).length > 0
        ? Promise.resolve(
            db
              .from("payroll_runs")
              .select("employee_id, status, calculation_breakdown, payroll_month, run_version, updated_at")
              .eq("organization_id", organizationId)
              .order("payroll_month", { ascending: false })
              .order("run_version", { ascending: false })
          ).catch(() => ({ data: [] }))
        : Promise.resolve({ data: [] }),
    ]);
    if (profRes?.error) {
      if (isMissingPayrollTableError(profRes.error)) {
        migrationPending = true;
      } else {
        throw new Error(profRes.error.message || "Failed to load employee salary profiles.");
      }
    } else if (Array.isArray(profRes?.data)) {
      profileRows = profRes.data;
    }
    if (Array.isArray(onbRes?.data)) {
      onboardingRows = onbRes.data;
    }
    if (runsRes?.error) {
      if (isMissingPayrollTableError(runsRes.error)) {
        migrationPending = true;
      } else {
        throw new Error(runsRes.error.message || "Failed to load payroll runs.");
      }
    } else if (Array.isArray(runsRes?.data)) {
      runRows = runsRes.data;
    }
  } catch (err: any) {
    if (isMissingPayrollTableError(err)) {
      migrationPending = true;
    } else {
      throw err;
    }
  }

  const profileByEmpId = new Map<string, any>();
  for (const p of profileRows) {
    profileByEmpId.set(p.employee_id, p);
  }
  const onboardingByEmpId = new Map<string, any>();
  for (const o of onboardingRows) {
    if (o?.user_id) onboardingByEmpId.set(o.user_id, o);
  }
  const latestRunSalaryByEmpId = new Map<string, { monthlySalary: number; updatedAt: string }>();
  for (const r of runRows) {
    if (!r?.employee_id || latestRunSalaryByEmpId.has(r.employee_id)) continue;
    const runStatus = String(r?.status || "").trim().toUpperCase();
    if (runStatus !== "PAYOUT_PENDING" && runStatus !== "PAID") continue;
    const derived = resolveMonthlySalaryFromBreakdown(r.calculation_breakdown);
    if (derived > 0) {
      latestRunSalaryByEmpId.set(r.employee_id, {
        monthlySalary: derived,
        updatedAt: r.updated_at ? String(r.updated_at).slice(0, 10) : "From latest run",
      });
    }
  }

  // Fallback & auto-hydration: for employees missing a positive payroll_profiles salary,
  // check onboarding/employee/audit_logs salary_inr and persist into payroll_profiles idempotently.
  const missingSalaryEmpIds = (empRows || [])
    .filter((e: any) => Number(profileByEmpId.get(e.id)?.monthly_salary || 0) <= 0)
    .map((e: any) => e.id)
    .filter(Boolean);

  const auditSalaryByEmpId = new Map<string, any>();
  if (missingSalaryEmpIds.length > 0 && !migrationPending) {
    try {
      const auditRes = await db
        .from("audit_logs")
        .select("record_id, new_data, created_at")
        .eq("organization_id", organizationId)
        .eq("table_name", "employees")
        .in("record_id", missingSalaryEmpIds)
        .order("created_at", { ascending: false });
      if (Array.isArray(auditRes?.data)) {
        for (const a of auditRes.data) {
          if (a?.record_id && !auditSalaryByEmpId.has(a.record_id)) {
            const sal = extractOnboardingSalaryAmount({ auditLog: a });
            if (sal > 0) {
              auditSalaryByEmpId.set(a.record_id, a);
            }
          }
        }
      }
    } catch {
      // audit_logs fallback is best-effort
    }
  }

  // Note: read path does NOT write to payroll_profiles; onboarding/audit_logs fallback is resolved in-memory below.

  const employees: DirectoryPayrollEmployee[] = (empRows || []).map((e: any) => {
    const prof = profileByEmpId.get(e.id);
    const onb = onboardingByEmpId.get(e.id);
    const auditLog = auditSalaryByEmpId.get(e.id);
    const storedBankAcct = String(prof?.masked_account || onb?.bank_account_number || "");
    const storedBankName = String(prof?.bank_name || onb?.bank_name || "");
    const storedIfsc = String(prof?.ifsc_code || onb?.bank_ifsc || "");
    const storedHolder = String(prof?.account_holder || onb?.bank_account_holder || e.full_name || "");

    const paymentMethod: PaymentMethodType = isSupportedPaymentMethod(prof?.payment_method)
      ? prof.payment_method
      : storedBankAcct
      ? "net_banking"
      : "upi";
    const netBankingRail: NetBankingRailType = isSupportedNetBankingRail(prof?.net_banking_rail)
      ? prof.net_banking_rail
      : "IMPS";
    const rawUpi = String(prof?.upi_id || "");
    const payoutLinkEmail = String(prof?.payout_link_email || onb?.personal_email || e.email || "");
    const payoutLinkPhone = String(prof?.payout_link_phone || onb?.phone || "");
    const payoutLinkContactMasked =
      prof?.payout_link_contact_masked ||
      maskPayoutLinkContact({ email: payoutLinkEmail, phone: payoutLinkPhone });

    const deptObj = Array.isArray(e.departments) ? e.departments[0] : e.departments;
    const jobTitleObj = Array.isArray(e.job_titles) ? e.job_titles[0] : e.job_titles;
    const profileSalary = Number(prof?.monthly_salary || 0);
    const onboardingFallbackSalary =
      profileSalary > 0
        ? 0
        : extractOnboardingSalaryAmount({ employee: e, onboarding: onb, auditLog });
    const runFallback =
      profileSalary > 0 || onboardingFallbackSalary > 0
        ? null
        : latestRunSalaryByEmpId.get(e.id);
    const resolvedMonthlySalary =
      profileSalary > 0
        ? profileSalary
        : onboardingFallbackSalary > 0
        ? onboardingFallbackSalary
        : runFallback?.monthlySalary || 0;

    return {
      employeeId: e.id,
      fullName: e.full_name || e.email || "Employee",
      email: e.email || "",
      department: normalizePayrollDepartmentLabel(deptObj?.name),
      designation: jobTitleObj?.title_name || "Team Member",
      joinedOn: resolveEmployeeJoinedOn(e, onb),
      exitDate: e.exit_date ? String(e.exit_date).slice(0, 10) : null,
      status: e.status || "active",
      profile: {
        id: prof?.id || null,
        monthlySalary: resolvedMonthlySalary,
        paymentMethod,
        netBankingRail,
        upiId: rawUpi,
        upiIdMasked: prof?.upi_id_masked || (rawUpi ? maskUpiId(rawUpi) : ""),
        bankName: storedBankName,
        accountHolder: storedHolder,
        maskedAccount: storedBankAcct ? maskBankAccount(storedBankAcct) : "",
        ifsc: storedIfsc,
        payoutLinkEmail,
        payoutLinkPhone,
        payoutLinkContactMasked,
        updatedAt: prof?.updated_at
          ? String(prof.updated_at).slice(0, 10)
          : runFallback?.updatedAt || "Not configured",
      },
    };
  });

  return { employees, migrationPending };
}

export async function loadEmployeePayrollInput(params: {
  db: any;
  organizationId: string;
  employeeId: string;
  monthKey: string;
  kpiOverride?: {
    amount?: number | null;
    reason?: string | null;
    actorId?: string | null;
    clear?: boolean;
  } | null;
}): Promise<{
  input: PayrollCalculationInput;
  paymentMethod: PaymentMethodType | null;
  maskedPaymentDestination: string | null;
}> {
  const { db, organizationId, employeeId, monthKey } = params;

  // Month bounds depend only on monthKey, allowing all Supabase queries to run in parallel
  const tempCal = resolvePayrollMonthCalendar({
    monthKey,
    employee: { id: employeeId, full_name: "Employee", joined_on: "2025-01-01" },
    holidays: [],
  });

  const [
    empRes,
    policy,
    profRes,
    onbRes,
    attRes,
    regRes,
    leaveReqRes,
    balRes,
    holRes,
    dayOffRes,
  ] = await Promise.all([
    Promise.resolve().then(async () => {
      const extWithTitle = await db
        .from("employees")
        .select(
          "id, full_name, email, joined_on, exit_date, status, timezone, expected_office_days, employment_category, job_titles:job_title_id(title_name)"
        )
        .eq("id", employeeId)
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (!extWithTitle?.error) return extWithTitle;
      const extWithTitleNoExit = await db
        .from("employees")
        .select(
          "id, full_name, email, joined_on, status, timezone, expected_office_days, employment_category, job_titles:job_title_id(title_name)"
        )
        .eq("id", employeeId)
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (!extWithTitleNoExit?.error) return extWithTitleNoExit;
      const ext = await db
        .from("employees")
        .select("id, full_name, email, joined_on, status, timezone, expected_office_days, employment_category")
        .eq("id", employeeId)
        .eq("organization_id", organizationId)
        .maybeSingle();
      if (
        ext?.error &&
        /column .* does not exist|schema cache/i.test(String(ext.error.message || ""))
      ) {
        return db
          .from("employees")
          .select("id, full_name, email, joined_on, status, timezone")
          .eq("id", employeeId)
          .eq("organization_id", organizationId)
          .maybeSingle();
      }
      return ext;
    }),
    loadActivePayrollPolicy(db, organizationId),
    Promise.resolve().then(() =>
      db
        .from("payroll_profiles")
        .select("*")
        .eq("organization_id", organizationId)
        .eq("employee_id", employeeId)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle()
    ),
    Promise.resolve()
      .then(() =>
        db
          .from("onboarding_profiles")
          .select("bank_name, bank_account_holder, bank_account_number, bank_ifsc, phone, personal_email")
          .eq("user_id", employeeId)
          .maybeSingle()
      )
      .catch(() => ({ data: null })),
    Promise.resolve().then(() =>
      db
        .from("attendance_days")
        .select("work_date, status, total_minutes, locked")
        .eq("organization_id", organizationId)
        .eq("employee_id", employeeId)
        .gte("work_date", tempCal.monthStart)
        .lte("work_date", tempCal.monthEnd)
    ),
    Promise.resolve()
      .then(() =>
        db
          .from("regularization_requests")
          .select("id, work_date, status, requested_in, requested_out")
          .eq("organization_id", organizationId)
          .eq("employee_id", employeeId)
          .gte("work_date", tempCal.monthStart)
          .lte("work_date", tempCal.monthEnd)
      )
      .catch((err: any) => ({ data: null, error: err })),
    Promise.resolve()
      .then(() =>
        db
          .from("leave_requests")
          .select(
            "id, start_date, end_date, day_part, total_days, status, leave_types:leave_type_id(code, is_paid)"
          )
          .eq("organization_id", organizationId)
          .eq("employee_id", employeeId)
          .lte("start_date", tempCal.monthEnd)
          .gte("end_date", tempCal.monthStart)
      )
      .catch((err: any) => ({ data: null, error: err })),
    Promise.resolve()
      .then(() =>
        db
          .from("leave_balances")
          .select(
            "id, allocated, used, carried_forward, adjusted, period_start, period_end, leave_types:leave_type_id(code)"
          )
          .eq("organization_id", organizationId)
          .eq("employee_id", employeeId)
          .lte("period_start", tempCal.monthEnd)
          .gte("period_end", tempCal.monthStart)
      )
      .catch((err: any) => ({ data: null, error: err })),
    Promise.resolve()
      .then(() =>
        db
          .from("holidays")
          .select("id, date, name, is_active")
          .eq("organization_id", organizationId)
          .eq("is_active", true)
          .gte("date", tempCal.monthStart)
          .lte("date", tempCal.monthEnd)
      )
      .catch((err: any) => ({ data: null, error: err })),
    Promise.resolve()
      .then(() =>
        db
          .from("company_days_off")
          .select("id, date, title")
          .eq("organization_id", organizationId)
          .gte("date", tempCal.monthStart)
          .lte("date", tempCal.monthEnd)
      )
      .catch((err: any) => ({ data: null, error: err })),
  ]);

  const queryErrors: Array<[string, any]> = [
    ["attendance_days", attRes?.error],
    ["regularization_requests", regRes?.error],
    ["leave_requests", leaveReqRes?.error],
    ["leave_balances", balRes?.error],
    ["holidays", holRes?.error],
    ["company_days_off", dayOffRes?.error],
  ];
  for (const [tableName, qErr] of queryErrors) {
    if (qErr && !isMissingPayrollTableError(qErr)) {
      throw new Error(`Failed to load ${tableName}: ${qErr.message || "database error"}`);
    }
  }

  const empRow = empRes?.data;
  const empErr = empRes?.error;
  if (empErr || !empRow) {
    throw new Error("Target employee not found in this organization.");
  }

  const profRowInitial = profRes?.data;
  const onbRow = onbRes?.data;
  const employee: PayrollEmployeeInput = {
    id: empRow.id,
    full_name: empRow.full_name,
    email: empRow.email,
    joined_on: resolveEmployeeJoinedOn(empRow, onbRow),
    exit_date: empRow.exit_date ? String(empRow.exit_date).slice(0, 10) : null,
    status: empRow.status,
    timezone: empRow.timezone,
    expected_office_days: Array.isArray(empRow.expected_office_days)
      ? empRow.expected_office_days
      : null,
    employment_category: empRow.employment_category ?? null,
    designation: empRow.job_titles?.title_name ?? empRow.designation ?? null,
  };

  let salaryProfile: PayrollSalaryProfileInput | null = null;
  let paymentMethod: PaymentMethodType | null = null;
  let maskedPaymentDestination: string | null = null;

  const profErr = profRes?.error;
  if (
    profErr &&
    profErr.code !== "42P01" &&
    !String(profErr.message || "").toLowerCase().includes("does not exist")
  ) {
    throw new Error(`Failed to load employee salary profile: ${profErr.message || "database error"}`);
  }

  let profRow = profRowInitial;
  if (!profRow || Number(profRow.monthly_salary || 0) <= 0) {
    let auditRow: any = null;
    try {
      const auditRes = await db
        .from("audit_logs")
        .select("record_id, new_data, created_at")
        .eq("organization_id", organizationId)
        .eq("table_name", "employees")
        .eq("record_id", employeeId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      auditRow = auditRes?.data || null;
    } catch {
      auditRow = null;
    }
    const fallbackSal = extractOnboardingSalaryAmount({
      employee: empRow,
      onboarding: onbRow,
      auditLog: auditRow,
    });
    if (fallbackSal > 0) {
      salaryProfile = {
        id: profRow?.id || `onb-${employeeId}`,
        employee_id: employeeId,
        monthly_salary: fallbackSal,
        earnings: [],
        fixed_deductions: [],
        effective_from: empRow.joined_on || null,
        effective_to: null,
      };
    }
  }
  if (profRow) {
    const rawMonthlySalary = Number(profRow.monthly_salary || 0);
    if (rawMonthlySalary > 0) {
      salaryProfile = {
        id: profRow.id,
        employee_id: profRow.employee_id,
        monthly_salary: rawMonthlySalary,
        earnings: Array.isArray(profRow.earnings_components)
          ? profRow.earnings_components
          : [],
        fixed_deductions: Array.isArray(profRow.fixed_deductions)
          ? profRow.fixed_deductions
          : [],
        effective_from: profRow.effective_from,
        effective_to: profRow.effective_to,
      };
    }
    const storedBankAcct = profRow.masked_account || profRow.account_number_last4 || onbRow?.bank_account_number || "";
    const storedBankName = profRow.bank_name || onbRow?.bank_name || "Bank";
    paymentMethod = isSupportedPaymentMethod(profRow.payment_method)
      ? profRow.payment_method
      : storedBankAcct
      ? "net_banking"
      : "upi";
    const rail: NetBankingRailType = isSupportedNetBankingRail(profRow.net_banking_rail)
      ? profRow.net_banking_rail
      : "IMPS";
    if (paymentMethod === "upi") {
      maskedPaymentDestination =
        profRow.upi_id_masked ||
        (profRow.upi_id ? maskUpiId(profRow.upi_id) : "UPI");
    } else if (paymentMethod === "payout_link") {
      const hasContact = Boolean(
        profRow.payout_link_contact_masked ||
          profRow.payout_link_email ||
          profRow.payout_link_phone
      );
      if (hasContact) {
        const contactMasked =
          profRow.payout_link_contact_masked ||
          maskPayoutLinkContact({
            email: profRow.payout_link_email || onbRow?.personal_email || empRow.email,
            phone: profRow.payout_link_phone || onbRow?.phone,
          });
        maskedPaymentDestination = `Automated Payout Link (${contactMasked})`;
      } else {
        maskedPaymentDestination = "Automated Payout Link";
      }
    } else {
      maskedPaymentDestination = storedBankAcct
        ? `NetBanking (${storedBankName} • ${maskBankAccount(storedBankAcct)})`
        : "NetBanking";
    }
  }

  const evalCal = resolvePayrollMonthCalendar({
    monthKey,
    employee,
    holidays: [],
    policy,
  });
  const cutoffEnd = evalCal.evaluationWindowEnd;

  const attRows = (attRes?.data || []).filter(
    (a: any) => Boolean(cutoffEnd) && String(a.work_date || "") <= cutoffEnd!
  );
  const openSessionDates = new Set<string>();
  if (evalCal.isOpenPeriod && evalCal.asOfDate) {
    try {
      const openSessRes = await db
        .from("attendance_sessions")
        .select("work_date")
        .eq("organization_id", organizationId)
        .eq("employee_id", employeeId)
        .eq("work_date", evalCal.asOfDate)
        .is("check_out_at", null);
      for (const s of Array.isArray(openSessRes?.data) ? openSessRes.data : []) {
        if (s?.work_date) openSessionDates.add(String(s.work_date).slice(0, 10));
      }
    } catch {}
  }
  const attendanceDays: PayrollAttendanceDayInput[] = attRows.map((a: any) => {
    const workDate = String(a.work_date || "").slice(0, 10);
    const statusLower = String(a.status || "").trim().toLowerCase();
    return {
      id: `${employeeId}:${workDate}`,
      work_date: workDate,
      status: a.status,
      total_minutes: Number(a.total_minutes || 0),
      locked: Boolean(a.locked),
      has_open_session:
        openSessionDates.has(workDate) ||
        statusLower === "checked_in" ||
        statusLower === "in_progress" ||
        statusLower === "active",
    };
  });

  const regRows = (regRes?.data || []).filter(
    (r: any) => Boolean(cutoffEnd) && String(r.work_date || "") <= cutoffEnd!
  );
  const regularizations: PayrollRegularizationInput[] = regRows.map((r: any) => {
    let requestedMinutes: number | undefined =
      typeof r.requested_minutes === "number" && Number.isFinite(r.requested_minutes)
        ? r.requested_minutes
        : undefined;
    if (requestedMinutes === undefined && r.requested_in && r.requested_out) {
      const inMs = Date.parse(String(r.requested_in));
      const outMs = Date.parse(String(r.requested_out));
      if (Number.isFinite(inMs) && Number.isFinite(outMs) && outMs > inMs) {
        requestedMinutes = Math.round((outMs - inMs) / 60000);
      }
    }
    return {
      id: r.id,
      work_date: r.work_date,
      status: r.status,
      ...(requestedMinutes !== undefined ? { requested_minutes: requestedMinutes } : {}),
      ...(r.resolved_status ? { resolved_status: r.resolved_status } : {}),
    };
  });

  const leaveReqRows = leaveReqRes?.data;
  const seenLeaveIds = new Set<string>();
  const seenLeaveFingerprints = new Set<string>();
  const leaveRequests: PayrollLeaveRequestInput[] = [];
  for (const lr of Array.isArray(leaveReqRows) ? leaveReqRows : []) {
    if (!cutoffEnd) continue;
    const statusLower = String(lr?.status || "").trim().toLowerCase();
    if (
      statusLower === "cancelled" ||
      statusLower === "canceled" ||
      statusLower === "rejected" ||
      statusLower === "withdrawn" ||
      statusLower === "revoked" ||
      statusLower === "declined"
    ) {
      continue;
    }
    const rawStart = String(lr?.start_date || "").slice(0, 10);
    const rawEnd = String(lr?.end_date || rawStart).slice(0, 10);
    if (!rawStart || rawStart > cutoffEnd || rawEnd < evalCal.monthStart) {
      continue;
    }
    const clampedStart = rawStart < evalCal.monthStart ? evalCal.monthStart : rawStart;
    const clampedEnd = rawEnd > cutoffEnd ? cutoffEnd : rawEnd;
    const leaveId = String(lr?.id || "").trim();
    if (leaveId && seenLeaveIds.has(leaveId)) continue;
    const code = String(lr?.leave_types?.code || "LEAVE").trim();
    const dayPart = lr?.day_part || "full";
    const fp = `${clampedStart}|${clampedEnd}|${dayPart}|${code}|${statusLower}`;
    if (seenLeaveFingerprints.has(fp)) continue;
    if (leaveId) seenLeaveIds.add(leaveId);
    seenLeaveFingerprints.add(fp);

    leaveRequests.push({
      id: lr.id,
      leave_type_code: code,
      is_paid: lr.leave_types?.is_paid ?? true,
      start_date: clampedStart,
      end_date: clampedEnd,
      day_part: dayPart,
      total_days: Number(lr.total_days || 0),
      status: lr.status,
    });
  }

  const balRows = balRes?.data;
  // Compute approved leave days in this month per category so we derive prior_used_before_month
  // cleanly without double-counting current-month approved leaves already stored in leave_balances.used.
  const currentMonthApprovedByCat = new Map<string, number>();
  for (const lr of leaveRequests) {
    if (String(lr.status).toLowerCase() !== "approved") continue;
    const cat = normalizeLeaveCategoryCode(lr.leave_type_code);
    currentMonthApprovedByCat.set(
      cat,
      (currentMonthApprovedByCat.get(cat) || 0) + (lr.total_days || 0)
    );
  }

  const leaveBalances: PayrollLeaveBalanceInput[] = (balRows || []).map((b: any) => {
    const code = normalizeLeaveCategoryCode(b.leave_types?.code);
    const totalUsed = Number(b.used || 0);
    const inMonthApproved = currentMonthApprovedByCat.get(code) || 0;
    return {
      id: b.id,
      leave_type_code: code,
      allocated: Number(b.allocated || 0),
      used: totalUsed,
      carried_forward: Number(b.carried_forward || 0),
      adjusted: Number(b.adjusted || 0),
      prior_used_before_month: Math.max(0, totalUsed - inMonthApproved),
    };
  });

  const holRows = holRes?.data;
  const dayOffRows = dayOffRes?.data;

  const holidays: PayrollHolidayInput[] = [
    ...(holRows || []).map((h: any) => ({
      id: h.id,
      date: h.date,
      name: h.name,
      is_active: h.is_active !== false,
      is_paid: true,
    })),
    ...(dayOffRows || []).map((d: any) => ({
      id: d.id,
      date: d.date,
      name: d.title,
      is_active: true,
      is_paid: true,
    })),
  ];

  let kpiSnapshot: PayrollKpiSnapshotInput | null = null;
  if (policy.kpiIncentiveConfig?.enabled) {
    const evalMonthKey =
      policy.kpiIncentiveConfig.evaluationPeriod === "previous_month"
        ? getPreviousMonthKey(monthKey)
        : monthKey;
    const evalCal = resolvePayrollMonthCalendar({
      monthKey: evalMonthKey,
      employee,
      holidays: [],
      policy,
    });
    const evalFrom = evalCal.monthStart;
    const evalTo = evalCal.evaluationWindowEnd || evalCal.monthEnd;
    const empCategory = empRow.employment_category || "full_time";

    let overallScore: number | null = null;
    let dataStatus: "complete" | "partial" | "insufficient" | "unavailable" = "unavailable";
    let unavailableSources: string[] = [];

    try {
      const { computeKpi } = await import("@/features/kpi/compute");
      const kpiRes = await computeKpi(
        employeeId,
        evalFrom,
        evalTo,
        empCategory,
        organizationId,
        { allowLocalFallback: false }
      );
      overallScore =
        typeof kpiRes.overallScore === "number" && Number.isFinite(kpiRes.overallScore)
          ? kpiRes.overallScore
          : null;
      dataStatus =
        kpiRes.dataStatus === "unavailable"
          ? "unavailable"
          : overallScore !== null
          ? "complete"
          : kpiRes.dataPointsCount > 0
          ? "partial"
          : "insufficient";
      unavailableSources = kpiRes.sourceErrors || [];
    } catch {
      overallScore = null;
      dataStatus = "unavailable";
    }

    let resolvedOverrideAmount: number | null = null;
    let resolvedOverrideReason: string | null = null;
    let resolvedOverrideActorId: string | null = null;

    if (params.kpiOverride && !params.kpiOverride.clear) {
      if (
        typeof params.kpiOverride.amount === "number" &&
        Number.isFinite(params.kpiOverride.amount) &&
        params.kpiOverride.amount >= 0
      ) {
        resolvedOverrideAmount = params.kpiOverride.amount;
        resolvedOverrideReason = params.kpiOverride.reason || "HR/Admin override";
        resolvedOverrideActorId = params.kpiOverride.actorId || null;
      }
    } else if (!params.kpiOverride?.clear) {
      try {
        const { data: draftRun } = await db
          .from("payroll_runs")
          .select("status, calculation_breakdown")
          .eq("organization_id", organizationId)
          .eq("employee_id", employeeId)
          .eq("payroll_month", monthKey)
          .order("run_version", { ascending: false })
          .limit(1)
          .maybeSingle();
        const draftStatus = String(draftRun?.status || "").toUpperCase();
        const prevKpi = draftRun?.calculation_breakdown?.kpiIncentive;
        if (
          (draftStatus === "DRAFT" || draftStatus === "NEEDS_REVIEW") &&
          prevKpi?.isOverridden &&
          typeof prevKpi?.incentiveAmount === "number" &&
          prevKpi.incentiveAmount >= 0
        ) {
          resolvedOverrideAmount = prevKpi.incentiveAmount;
          resolvedOverrideReason = prevKpi.overrideReason || "Preserved draft override";
        }
      } catch {}
    }

    kpiSnapshot = {
      employeeId,
      employmentCategory: empCategory,
      evaluationMonthKey: evalMonthKey,
      periodFrom: evalFrom,
      periodTo: evalTo,
      overallScore,
      dataStatus,
      unavailableSources,
      manualOverrideAmount: resolvedOverrideAmount,
      manualOverrideReason: resolvedOverrideReason,
      manualOverrideActorId: resolvedOverrideActorId,
    };
  }

  return {
    input: {
      monthKey,
      employee,
      salaryProfile,
      attendanceDays,
      regularizations,
      leaveRequests,
      leaveBalances,
      holidays,
      policy,
      ...(kpiSnapshot ? { kpiSnapshot } : {}),
    },
    paymentMethod,
    maskedPaymentDestination,
  };
}

export function enrichPayrollExceptions(
  exceptions: PayrollException[],
  monthKey: string,
  employeeId: string
): PayrollActionableException[] {
  return exceptions.map((exc) => {
    if (exc.code === "MISSING_SALARY_PROFILE") {
      return {
        ...exc,
        sourceHref: `/payroll?tab=profiles&employee_id=${encodeURIComponent(employeeId)}`,
        sourceLabel: "Configure Salary Profile",
      };
    }
    if (exc.code === "PENDING_LEAVE" || exc.code === "CONFLICTING_LEAVE") {
      return {
        ...exc,
        sourceHref: `/hr/leave?employee_id=${encodeURIComponent(employeeId)}`,
        sourceLabel: "Review Leave Request",
      };
    }
    if (exc.code === "MISSING_ATTENDANCE" || exc.code === "CONFLICTING_ATTENDANCE") {
      const dateParam = exc.date ? `&date=${encodeURIComponent(exc.date)}` : "";
      return {
        ...exc,
        sourceHref: `/attendance?employee_id=${encodeURIComponent(employeeId)}${dateParam}`,
        sourceLabel: "Fix Attendance Record",
      };
    }
    if (exc.code === "KPI_DATA_INCOMPLETE") {
      return {
        ...exc,
        sourceHref: `/kpi?employee_id=${encodeURIComponent(employeeId)}`,
        sourceLabel: "Review KPI Score",
      };
    }
    return {
      ...exc,
      sourceHref: `/payroll?month=${encodeURIComponent(monthKey)}`,
      sourceLabel: "Review Payroll Policy",
    };
  });
}

export function summarizePayrollOverviewRow(params: {
  employee: DirectoryPayrollEmployee;
  monthKey: string;
  run?: any | null;
  calculation?: PayrollCalculationResult | null;
}): PayrollMonthOverviewRow {
  const { employee, monthKey, run, calculation } = params;
  const breakdown: PayrollCalculationResult | null =
    calculation ||
    (run?.calculation_breakdown && typeof run.calculation_breakdown === "object"
      ? (run.calculation_breakdown as PayrollCalculationResult)
      : null);

  const missingSalary = !(employee.profile.monthlySalary > 0);

  const rawExceptionsBeforeFilter: PayrollException[] = Array.isArray(calculation?.exceptions)
    ? calculation.exceptions
    : Array.isArray(run?.exceptions)
    ? run.exceptions
    : Array.isArray(breakdown?.exceptions)
    ? breakdown.exceptions
    : [];

  const rawExceptions = missingSalary
    ? rawExceptionsBeforeFilter
    : rawExceptionsBeforeFilter.filter((exc) => exc?.code !== "MISSING_SALARY_PROFILE");

  const hadOnlyMissingSalaryBlocker =
    !missingSalary &&
    rawExceptionsBeforeFilter.some((exc) => exc?.code === "MISSING_SALARY_PROFILE") &&
    rawExceptions.length === 0;

  const actionable = enrichPayrollExceptions(rawExceptions, monthKey, employee.employeeId);
  const grouped = groupPayrollExceptionsForDisplay(actionable, employee.fullName);

  const unresolvedDays = Number(breakdown?.unresolvedDays ?? 0);
  const unpaidDays = Number(
    calculation ? calculation.unpaidDays : run?.unpaid_days ?? breakdown?.unpaidDays ?? 0
  );
  const payableDays = Number(
    calculation
      ? calculation.payableWorkingDays
      : run?.payable_working_days ?? breakdown?.payableWorkingDays ?? 0
  );
  const scheduledDays = Number(breakdown?.calendar?.scheduledWorkingDays ?? 0);
  const eligibleDays = Number(
    breakdown?.calendar?.eligibleWorkingDays ?? scheduledDays
  );
  const netPay = missingSalary
    ? 0
    : Number(
        typeof calculation?.netPay === "number" && Number.isFinite(calculation.netPay)
          ? calculation.netPay
          : run && (Number(run.net_pay || 0) > 0 || !hadOnlyMissingSalaryBlocker)
          ? run.net_pay ?? 0
          : breakdown?.netPay ?? 0
      );

  const isFinalizedStatus = Boolean(
    run?.status === "PAID" ||
      run?.status === "APPROVED" ||
      (run && isPayslipPublishedToEmployee(run))
  );
  const hasExplicitZeroEligibleDays = Boolean(
    breakdown?.calendar && breakdown.calendar.eligibleWorkingDays === 0
  );
  const zeroNetPayBlocker =
    !missingSalary &&
    !isFinalizedStatus &&
    !hasExplicitZeroEligibleDays &&
    netPay <= 0 &&
    !(Number(run?.net_pay || 0) > 0);

  const issueCount =
    missingSalary || zeroNetPayBlocker
      ? Math.max(1, grouped.length)
      : grouped.length;

  const isOpenPeriod = Boolean(
    breakdown?.calendar &&
      (breakdown.calendar.isOpenPeriod ||
        breakdown.calendar.isFuturePeriod ||
        breakdown.calendar.monthEnd >= breakdown.calendar.asOfDate)
  );

  const hasBlocker =
    missingSalary ||
    zeroNetPayBlocker ||
    grouped.length > 0 ||
    (!hadOnlyMissingSalaryBlocker &&
      (run?.status === "NEEDS_REVIEW" ||
        Boolean(run?.has_blocking_exceptions) ||
        Boolean(calculation?.hasBlockingExceptions ?? breakdown?.hasBlockingExceptions)));

  let status: PayrollOverviewStatus = "Draft";
  if (run?.status === "PAID") {
    status = "Paid";
  } else if (run && isPayslipPublishedToEmployee(run)) {
    status = "Published";
  } else if (run?.status === "APPROVED") {
    status = "Approved";
  } else if (hasBlocker) {
    status = "Blocked";
  } else if (isOpenPeriod) {
    status = "Preview";
  } else {
    status = "Draft";
  }

  let primaryIssue = "Ready";
  if (missingSalary) {
    primaryIssue = "Missing salary profile";
  } else if (grouped.length > 0) {
    primaryIssue = grouped[0].summary;
  } else if (zeroNetPayBlocker) {
    primaryIssue = "Zero net pay — review required";
  } else if (unresolvedDays > 0) {
    primaryIssue = `${unresolvedDays}d unresolved attendance`;
  }

  const needsReview =
    hasBlocker || missingSalary || zeroNetPayBlocker || unresolvedDays > 0 || issueCount > 0;

  return {
    employeeId: employee.employeeId,
    fullName: employee.fullName,
    department: employee.department,
    designation: employee.designation,
    status,
    issueCount,
    primaryIssue,
    payableDays,
    scheduledDays,
    eligibleDays,
    netPay,
    unresolvedDays,
    unpaidDays,
    needsReview,
  };
}

export async function buildPayrollMonthOverview(params: {
  db: any;
  organizationId: string;
  monthKey: string;
  employeesOverride?: DirectoryPayrollEmployee[];
  includeInactive?: boolean;
}): Promise<{ rows: PayrollMonthOverviewRow[]; migrationPending: boolean }> {
  const { db, organizationId, monthKey } = params;

  let employees = params.employeesOverride;
  let migrationPending = false;
  if (!employees) {
    const dir = await listOrgPayrollDirectory(db, organizationId);
    employees = dir.employees;
    migrationPending = dir.migrationPending;
  }

  if (employees.length === 0) {
    return { rows: [], migrationPending };
  }

  const tempCal = resolvePayrollMonthCalendar({
    monthKey,
    employee: { id: "org", full_name: "Org", joined_on: `${monthKey}-01` },
    holidays: [],
  });

  const [activePolicy, holRes, dayOffRes] = await Promise.all([
    loadActivePayrollPolicy(db, organizationId).catch(() => ({} as Partial<PayrollPolicyConfig>)),
    Promise.resolve()
      .then(() =>
        db
          .from("holidays")
          .select("id, date, name, is_active")
          .eq("organization_id", organizationId)
          .eq("is_active", true)
          .gte("date", tempCal.monthStart)
          .lte("date", tempCal.monthEnd)
      )
      .catch(() => ({ data: [] })),
    Promise.resolve()
      .then(() =>
        db
          .from("company_days_off")
          .select("id, date, title")
          .eq("organization_id", organizationId)
          .gte("date", tempCal.monthStart)
          .lte("date", tempCal.monthEnd)
      )
      .catch(() => ({ data: [] })),
  ]);

  const monthHolidays: PayrollHolidayInput[] = [
    ...((holRes?.data as any[]) || []).map((h: any) => ({
      id: h.id,
      date: h.date,
      name: h.name,
      is_active: h.is_active !== false,
      is_paid: true,
    })),
    ...((dayOffRes?.data as any[]) || []).map((d: any) => ({
      id: d.id,
      date: d.date,
      name: d.title,
      is_active: true,
      is_paid: true,
    })),
  ];

  const expectedMonthCal = resolvePayrollMonthCalendar({
    monthKey,
    employee: { id: "org", full_name: "Org", joined_on: `${monthKey}-01` },
    holidays: monthHolidays,
    policy: activePolicy,
  });
  const expectedDivisorMode = activePolicy.divisorMode || "scheduled_working_days";

  const latestRunByEmp = new Map<string, any>();
  const { data: runRows, error: runErr } = await db
    .from("payroll_runs")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("payroll_month", monthKey)
    .order("run_version", { ascending: false });

  if (runErr) {
    if (isMissingPayrollTableError(runErr)) {
      migrationPending = true;
    } else {
      throw new Error(runErr.message || "Failed to load payroll runs for month overview.");
    }
  } else if (Array.isArray(runRows)) {
    for (const row of runRows) {
      if (row?.employee_id && !latestRunByEmp.has(row.employee_id)) {
        latestRunByEmp.set(row.employee_id, row);
      }
    }
  }

  // Include active employees plus inactive/exited employees with activity in this month
  const activeOrMonthEmployees = params.includeInactive
    ? employees
    : employees.filter(
        (emp) =>
          String(emp.status).toLowerCase() !== "inactive" ||
          latestRunByEmp.has(emp.employeeId) ||
          Boolean(emp.exitDate && emp.exitDate >= tempCal.monthStart)
      );

  const rows: PayrollMonthOverviewRow[] = [];
  const CHUNK_SIZE = 6;
  for (let i = 0; i < activeOrMonthEmployees.length; i += CHUNK_SIZE) {
    const chunk = activeOrMonthEmployees.slice(i, i + CHUNK_SIZE);
    const chunkRows = await Promise.all(
      chunk.map(async (emp) => {
        const persistedRun = latestRunByEmp.get(emp.employeeId) || null;
        const isFinalizedRun = Boolean(
          persistedRun &&
            ["APPROVED", "PAYOUT_PENDING", "PAID"].includes(
              String(persistedRun.status || "").toUpperCase()
            )
        );
        const persistedBd = persistedRun?.calculation_breakdown as
          | PayrollCalculationResult
          | undefined;

        if (isFinalizedRun && persistedBd) {
          return summarizePayrollOverviewRow({
            employee: emp,
            monthKey,
            run: persistedRun,
            calculation: undefined,
          });
        }

        try {
          const loaded = await loadEmployeePayrollInput({
            db,
            organizationId,
            employeeId: emp.employeeId,
            monthKey,
          });
          const calculation = calculateEmployeePayroll(loaded.input);

          return summarizePayrollOverviewRow({
            employee: emp,
            monthKey,
            run: Number.isFinite(calculation.netPay) ? null : persistedRun,
            calculation,
          });
        } catch (err: any) {
          return {
            employeeId: emp.employeeId,
            fullName: emp.fullName,
            department: emp.department,
            designation: emp.designation,
            status: "Blocked" as const,
            issueCount: 1,
            primaryIssue: err?.message || "Failed to load payroll inputs",
            payableDays: 0,
            scheduledDays: expectedMonthCal.scheduledWorkingDays,
            eligibleDays: expectedMonthCal.eligibleWorkingDays,
            netPay: 0,
            unresolvedDays: 0,
            unpaidDays: 0,
            needsReview: true,
          };
        }
      })
    );
    rows.push(...chunkRows);
  }

  return { rows, migrationPending };
}
