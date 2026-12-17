import "server-only";

import {
  computeRetentionCreditFromPayroll,
  extractPayableSalaryFromPayrollRun,
  isInternForRetentionCredits,
  resolveRetentionStatus,
  type RetentionAccountRecord,
  type RetentionCreditMonthlyRecord,
  type RetentionCreditStatus,
  type RetentionEmployeeSummary,
} from "@/features/payroll/engine/retention-credits";

const MONTH_REGEX = /^\d{4}-\d{2}$/;

async function loadOrgEmployeesForRetention(
  db: any,
  organizationId: string,
  targetEmployeeId?: string | null
) {
  let query = db
    .from("employees")
    .select(
      "id, full_name, email, status, employment_category, department_id, departments:department_id(name), job_titles:job_title_id(title_name)"
    )
    .eq("organization_id", organizationId);

  if (targetEmployeeId) {
    query = query.eq("id", targetEmployeeId);
  }

  let res = await query.order("full_name", { ascending: true });
  if (res?.error) {
    let fallbackQuery = db
      .from("employees")
      .select("id, full_name, email, status, employment_category")
      .eq("organization_id", organizationId);
    if (targetEmployeeId) {
      fallbackQuery = fallbackQuery.eq("id", targetEmployeeId);
    }
    res = await fallbackQuery.order("full_name", { ascending: true });
  }

  if (res?.error) {
    throw new Error(res.error.message || "Failed to load organization employees.");
  }

  return (Array.isArray(res?.data) ? res.data : []).map((row: any) => ({
    id: String(row.id),
    full_name: String(row.full_name || "Employee"),
    email: String(row.email || ""),
    status: String(row.status || "active"),
    employment_category: String(row.employment_category || "full_time"),
    department: row.departments?.name ? String(row.departments.name) : null,
    designation: row.job_titles?.title_name ? String(row.job_titles.title_name) : null,
  }));
}

export async function getRetentionCreditsOverview(params: {
  db: any;
  organizationId: string;
  callerUserId: string;
  callerRole: string;
}): Promise<{
  isAdmin: boolean;
  isIntern: boolean;
  employees: RetentionEmployeeSummary[];
  summary: {
    totalAccruedOrg: number;
    eligibleEmployeesCount: number;
    readyForPayoutCount: number;
  };
}> {
  const { db, organizationId, callerUserId, callerRole } = params;
  const isAdmin = String(callerRole || "").toLowerCase() === "admin";
  const targetOnlyId = isAdmin ? null : callerUserId;

  const rawEmployees = await loadOrgEmployeesForRetention(db, organizationId, targetOnlyId);

  if (!isAdmin) {
    const selfEmp = rawEmployees.find((e: any) => e.id === callerUserId) || rawEmployees[0];
    if (!selfEmp || isInternForRetentionCredits(selfEmp)) {
      return {
        isAdmin: false,
        isIntern: true,
        employees: [],
        summary: {
          totalAccruedOrg: 0,
          eligibleEmployeesCount: 0,
          readyForPayoutCount: 0,
        },
      };
    }
  }

  const eligibleEmployees = rawEmployees.filter(
    (e: any) => !isInternForRetentionCredits(e) && String(e.status).toLowerCase() !== "inactive"
  );
  const eligibleIds = new Set(eligibleEmployees.map((e: any) => e.id));

  let creditsQuery = db
    .from("employee_retention_credits")
    .select("*")
    .eq("organization_id", organizationId);
  if (targetOnlyId) {
    creditsQuery = creditsQuery.eq("employee_id", targetOnlyId);
  }
  creditsQuery = creditsQuery.order("payroll_month", { ascending: false });

  let accountsQuery = db
    .from("employee_retention_accounts")
    .select("*")
    .eq("organization_id", organizationId);
  if (targetOnlyId) {
    accountsQuery = accountsQuery.eq("employee_id", targetOnlyId);
  }

  const [creditsRes, accountsRes] = await Promise.all([creditsQuery, accountsQuery]);

  if (creditsRes?.error) {
    throw new Error(creditsRes.error.message || "Failed to load retention credits.");
  }
  if (accountsRes?.error) {
    throw new Error(accountsRes.error.message || "Failed to load retention accounts.");
  }

  const creditsByEmp = new Map<string, RetentionCreditMonthlyRecord[]>();
  for (const row of Array.isArray(creditsRes?.data) ? creditsRes.data : []) {
    if (!eligibleIds.has(row.employee_id)) continue;
    const list = creditsByEmp.get(row.employee_id) || [];
    list.push({
      id: row.id,
      organization_id: row.organization_id,
      employee_id: row.employee_id,
      payroll_month: row.payroll_month,
      base_salary_snapshot: Number(row.base_salary_snapshot || 0),
      payable_salary_snapshot: Number(row.payable_salary_snapshot || 0),
      lop_amount_snapshot: Number(row.lop_amount_snapshot || 0),
      credit_percentage: Number(row.credit_percentage ?? 10),
      credit_amount: Number(row.credit_amount || 0),
      status: (row.status || "ACCRUING") as RetentionCreditStatus,
      created_at: row.created_at,
      updated_at: row.updated_at,
    });
    creditsByEmp.set(row.employee_id, list);
  }

  const accountByEmp = new Map<string, RetentionAccountRecord>();
  for (const acc of Array.isArray(accountsRes?.data) ? accountsRes.data : []) {
    if (!eligibleIds.has(acc.employee_id)) continue;
    accountByEmp.set(acc.employee_id, {
      id: acc.id,
      organization_id: acc.organization_id,
      employee_id: acc.employee_id,
      notice_period_months: Number(acc.notice_period_months ?? 2),
      notice_start_date: acc.notice_start_date || null,
      relieving_date: acc.relieving_date || null,
      kt_completed: Boolean(acc.kt_completed),
      kt_notes: acc.kt_notes || null,
      status: (acc.status || "ACCRUING") as RetentionCreditStatus,
      payout_released_at: acc.payout_released_at || null,
      payout_reference: acc.payout_reference || null,
      updated_by: acc.updated_by || null,
      created_at: acc.created_at,
      updated_at: acc.updated_at,
    });
  }

  const summaries: RetentionEmployeeSummary[] = eligibleEmployees.map((emp: any) => {
    const ledger = creditsByEmp.get(emp.id) || [];
    const existingAcc = accountByEmp.get(emp.id);
    const account: RetentionAccountRecord = existingAcc || {
      organization_id: organizationId,
      employee_id: emp.id,
      notice_period_months: 2,
      notice_start_date: null,
      relieving_date: null,
      kt_completed: false,
      kt_notes: null,
      status: "ACCRUING",
      payout_released_at: null,
      payout_reference: null,
    };

    const totalAccrued = ledger.reduce((sum, r) => sum + Number(r.credit_amount || 0), 0);
    const latest = ledger[0] || null;

    return {
      employeeId: emp.id,
      fullName: emp.full_name,
      email: emp.email,
      department: emp.department,
      designation: emp.designation,
      employmentCategory: emp.employment_category,
      totalAccrued: Number(totalAccrued.toFixed(2)),
      latestMonthlyCredit: latest ? Number(latest.credit_amount || 0) : 0,
      latestPayrollMonth: latest ? latest.payroll_month : null,
      monthsCount: ledger.length,
      account,
      ledger,
    };
  });

  const totalAccruedOrg = summaries.reduce((sum, s) => sum + s.totalAccrued, 0);
  const readyForPayoutCount = summaries.filter(
    (s) => s.account.status === "ELIGIBLE_FOR_PAYOUT" || s.account.status === "KT_COMPLETED"
  ).length;

  return {
    isAdmin,
    isIntern: false,
    employees: summaries,
    summary: {
      totalAccruedOrg: Number(totalAccruedOrg.toFixed(2)),
      eligibleEmployeesCount: summaries.length,
      readyForPayoutCount,
    },
  };
}

export async function syncRetentionCreditsForMonth(params: {
  db: any;
  organizationId: string;
  payrollMonth: string;
}): Promise<{
  payrollMonth: string;
  syncedCount: number;
  excludedInternsCount: number;
  records: RetentionCreditMonthlyRecord[];
}> {
  const { db, organizationId, payrollMonth } = params;
  if (!MONTH_REGEX.test(payrollMonth)) {
    throw new Error("Valid payrollMonth (YYYY-MM) is required.");
  }

  const [employees, runsRes, accountsRes] = await Promise.all([
    loadOrgEmployeesForRetention(db, organizationId),
    db
      .from("payroll_runs")
      .select(
        "id, employee_id, payroll_month, run_version, status, net_pay, gross_pay, total_deductions, calculation_breakdown"
      )
      .eq("organization_id", organizationId)
      .eq("payroll_month", payrollMonth)
      .order("run_version", { ascending: false }),
    db
      .from("employee_retention_accounts")
      .select("employee_id, status")
      .eq("organization_id", organizationId),
  ]);

  if (runsRes?.error) {
    throw new Error(runsRes.error.message || "Failed to load payroll runs for sync.");
  }

  const empById = new Map<string, any>();
  for (const e of employees) empById.set(e.id, e);

  const accountStatusByEmp = new Map<string, RetentionCreditStatus>();
  for (const a of Array.isArray(accountsRes?.data) ? accountsRes.data : []) {
    accountStatusByEmp.set(a.employee_id, (a.status || "ACCRUING") as RetentionCreditStatus);
  }

  const latestRunByEmp = new Map<string, any>();
  for (const r of Array.isArray(runsRes?.data) ? runsRes.data : []) {
    if (r?.employee_id && !latestRunByEmp.has(r.employee_id)) {
      latestRunByEmp.set(r.employee_id, r);
    }
  }

  let excludedInternsCount = 0;
  const upsertPayloads: RetentionCreditMonthlyRecord[] = [];
  const nowIso = new Date().toISOString();

  for (const [empId, run] of Array.from(latestRunByEmp.entries())) {
    const emp = empById.get(empId);
    if (!emp) continue;

    if (isInternForRetentionCredits(emp)) {
      excludedInternsCount += 1;
      continue;
    }

    const { baseSalary, payableSalary, lopAmount } = extractPayableSalaryFromPayrollRun(run);
    const computed = computeRetentionCreditFromPayroll({
      baseSalary,
      payableSalary,
      lopAmount,
      creditPercentage: 10,
      isIntern: false,
      roundingMode: "nearest_integer",
    });

    if (!computed.eligible) continue;

    const status = accountStatusByEmp.get(empId) || "ACCRUING";
    upsertPayloads.push({
      organization_id: organizationId,
      employee_id: empId,
      payroll_month: payrollMonth,
      base_salary_snapshot: computed.baseSalarySnapshot,
      payable_salary_snapshot: computed.payableSalarySnapshot,
      lop_amount_snapshot: computed.lopAmountSnapshot,
      credit_percentage: computed.creditPercentage,
      credit_amount: computed.creditAmount,
      status,
      updated_at: nowIso,
    });
  }

  if (upsertPayloads.length > 0) {
    const { error: upsertErr } = await db
      .from("employee_retention_credits")
      .upsert(upsertPayloads, {
        onConflict: "organization_id,employee_id,payroll_month",
      });
    if (upsertErr) {
      throw new Error(upsertErr.message || "Failed to upsert retention credits.");
    }
  }

  return {
    payrollMonth,
    syncedCount: upsertPayloads.length,
    excludedInternsCount,
    records: upsertPayloads,
  };
}

export async function updateRetentionAccountForEmployee(params: {
  db: any;
  organizationId: string;
  employeeId: string;
  actorId: string;
  noticePeriodMonths?: number;
  noticeStartDate?: string | null;
  relievingDate?: string | null;
  ktCompleted?: boolean;
  ktNotes?: string | null;
  status?: RetentionCreditStatus;
  payoutReference?: string | null;
}): Promise<RetentionAccountRecord> {
  const { db, organizationId, employeeId, actorId } = params;

  const employees = await loadOrgEmployeesForRetention(db, organizationId, employeeId);
  const emp = employees[0];
  if (!emp) {
    throw new Error("Employee not found in this organization.");
  }
  if (isInternForRetentionCredits(emp)) {
    throw new Error("Interns are excluded from retention credits.");
  }

  const { data: existingAcc } = await db
    .from("employee_retention_accounts")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("employee_id", employeeId)
    .maybeSingle();

  const noticeStartDate =
    params.noticeStartDate !== undefined
      ? params.noticeStartDate || null
      : existingAcc?.notice_start_date || null;
  const relievingDate =
    params.relievingDate !== undefined
      ? params.relievingDate || null
      : existingAcc?.relieving_date || null;
  const ktCompleted =
    params.ktCompleted !== undefined
      ? Boolean(params.ktCompleted)
      : Boolean(existingAcc?.kt_completed);
  const ktNotes =
    params.ktNotes !== undefined ? params.ktNotes || null : existingAcc?.kt_notes || null;
  const noticePeriodMonths =
    typeof params.noticePeriodMonths === "number" && params.noticePeriodMonths >= 0
      ? params.noticePeriodMonths
      : Number(existingAcc?.notice_period_months ?? 2);
  const payoutReference =
    params.payoutReference !== undefined
      ? params.payoutReference || null
      : existingAcc?.payout_reference || null;

  let nextStatus: RetentionCreditStatus;
  let payoutReleasedAt: string | null = existingAcc?.payout_released_at || null;

  if (params.status === "PAID") {
    if (!payoutReference || payoutReference.trim().length < 3) {
      throw new Error("Payout reference is required to release retention credit payout.");
    }
    nextStatus = "PAID";
    payoutReleasedAt = payoutReleasedAt || new Date().toISOString();
  } else if (params.status === "FORFEITED") {
    nextStatus = "FORFEITED";
  } else {
    nextStatus = resolveRetentionStatus({
      notice_start_date: noticeStartDate,
      relieving_date: relievingDate,
      kt_completed: ktCompleted,
      status: params.status || existingAcc?.status,
      payout_released_at: payoutReleasedAt,
    });
  }

  const nowIso = new Date().toISOString();
  const payload = {
    organization_id: organizationId,
    employee_id: employeeId,
    notice_period_months: noticePeriodMonths,
    notice_start_date: noticeStartDate,
    relieving_date: relievingDate,
    kt_completed: ktCompleted,
    kt_notes: ktNotes,
    status: nextStatus,
    payout_released_at: payoutReleasedAt,
    payout_reference: payoutReference,
    updated_by: actorId,
    updated_at: nowIso,
  };

  const { data: savedAcc, error: accErr } = await db
    .from("employee_retention_accounts")
    .upsert(payload, { onConflict: "organization_id,employee_id" })
    .select("*")
    .single();

  if (accErr) {
    throw new Error(accErr.message || "Failed to update retention credit account.");
  }

  await db
    .from("employee_retention_credits")
    .update({ status: nextStatus, updated_at: nowIso })
    .eq("organization_id", organizationId)
    .eq("employee_id", employeeId);

  return savedAcc as RetentionAccountRecord;
}
