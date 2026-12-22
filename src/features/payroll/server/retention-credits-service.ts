import "server-only";

import { getTodayIsoInTimezone } from "@/features/payroll/engine/calendar";
import { isSyntheticInternalPayoutReference } from "@/features/payroll/mock-data";
import {
  canReleaseRetentionPayout,
  computeNoticeEndDate,
  computeRetentionBalanceFromLedger,
  computeRetentionCreditFromPayroll,
  deriveRetentionLifecycleStatus,
  extractPayableSalaryFromPayrollRun,
  isApprovedPayrollRunStatus,
  isInternForRetentionCredits,
  isTestAccountForRetentionCredits,
  type RetentionAccountRecord,
  type RetentionEmployeeSummary,
  type RetentionLedgerEntry,
  type RetentionLifecycleStatus,
  type RetentionSkipReason,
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

function normalizeLedgerRow(row: any): RetentionLedgerEntry {
  return {
    id: row.id,
    organization_id: row.organization_id,
    employee_id: row.employee_id,
    payroll_month: row.payroll_month,
    payroll_run_id: row.payroll_run_id || null,
    run_version: Number(row.run_version || 1),
    entry_type: row.entry_type,
    basis_amount: Number(row.basis_amount || 0),
    rate: Number(row.rate ?? 10),
    amount: Number(row.amount || 0),
    policy_version: String(row.policy_version || "2026.3.0"),
    reason: row.reason || null,
    actor_id: row.actor_id || null,
    created_at: row.created_at,
  };
}

export async function getRetentionCreditsOverview(params: {
  db: any;
  organizationId: string;
  callerUserId: string;
  callerEmail?: string | null;
  callerRole: string;
  monthKey?: string | null;
}): Promise<{
  isAdmin: boolean;
  isIntern: boolean;
  lookupError?: string;
  employees: RetentionEmployeeSummary[];
  summary: {
    accruedThisMonth: number;
    onHoldTotal: number;
    forfeitedTotal: number;
    totalAccruedOrg: number;
    eligibleEmployeesCount: number;
    readyForPayoutCount: number;
    readyForPayoutEmployees: Array<{ employeeId: string; fullName: string; heldBalance: number }>;
  };
  monthStatus: {
    monthKey: string;
    approvedCount: number;
    totalEligible: number;
    unapprovedCount: number;
  };
}> {
  const { db, organizationId, callerUserId, callerEmail, callerRole } = params;
  const isAdmin = String(callerRole || "").toLowerCase() === "admin";
  let targetOnlyId: string | null = isAdmin ? null : callerUserId;
  const todayIso = getTodayIsoInTimezone("Asia/Kolkata");
  const activeMonth =
    params.monthKey && MONTH_REGEX.test(params.monthKey)
      ? params.monthKey
      : todayIso.slice(0, 7);

  let rawEmployees = await loadOrgEmployeesForRetention(db, organizationId, targetOnlyId);

  if (!isAdmin && rawEmployees.length === 0 && callerEmail) {
    const allOrgEmployees = await loadOrgEmployeesForRetention(db, organizationId, null);
    const normalizedEmail = callerEmail.trim().toLowerCase();
    const matchedByEmail = allOrgEmployees.find(
      (e: any) => String(e.email || "").trim().toLowerCase() === normalizedEmail
    );
    if (matchedByEmail) {
      rawEmployees = [matchedByEmail];
      targetOnlyId = matchedByEmail.id;
    }
  }

  if (!isAdmin) {
    const selfEmp = rawEmployees.find((e: any) => e.id === callerUserId) || rawEmployees[0];
    if (!selfEmp) {
      console.warn("[retention-credits] Employee profile not found for self-service lookup", {
        organizationId,
        callerUserId,
        callerEmail,
      });
      return {
        isAdmin: false,
        isIntern: false,
        lookupError: "Employee profile not found in organization.",
        employees: [],
        summary: {
          accruedThisMonth: 0,
          onHoldTotal: 0,
          forfeitedTotal: 0,
          totalAccruedOrg: 0,
          eligibleEmployeesCount: 0,
          readyForPayoutCount: 0,
          readyForPayoutEmployees: [],
        },
        monthStatus: {
          monthKey: activeMonth,
          approvedCount: 0,
          totalEligible: 0,
          unapprovedCount: 0,
        },
      };
    }
    if (
      isInternForRetentionCredits(selfEmp) ||
      isTestAccountForRetentionCredits(selfEmp)
    ) {
      return {
        isAdmin: false,
        isIntern: true,
        employees: [],
        summary: {
          accruedThisMonth: 0,
          onHoldTotal: 0,
          forfeitedTotal: 0,
          totalAccruedOrg: 0,
          eligibleEmployeesCount: 0,
          readyForPayoutCount: 0,
          readyForPayoutEmployees: [],
        },
        monthStatus: {
          monthKey: activeMonth,
          approvedCount: 0,
          totalEligible: 0,
          unapprovedCount: 0,
        },
      };
    }
  }

  const nonExcludedEmployees = rawEmployees.filter(
    (e: any) => !isInternForRetentionCredits(e) && !isTestAccountForRetentionCredits(e)
  );
  const nonExcludedIds = new Set(nonExcludedEmployees.map((e: any) => e.id));

  let ledgerQuery = db
    .from("employee_retention_ledger")
    .select("*")
    .eq("organization_id", organizationId);
  if (targetOnlyId) {
    ledgerQuery = ledgerQuery.eq("employee_id", targetOnlyId);
  }
  ledgerQuery = ledgerQuery.order("created_at", { ascending: false });

  let accountsQuery = db
    .from("employee_retention_accounts")
    .select("*")
    .eq("organization_id", organizationId);
  if (targetOnlyId) {
    accountsQuery = accountsQuery.eq("employee_id", targetOnlyId);
  }

  let monthRunsQuery = db
    .from("payroll_runs")
    .select("employee_id, status")
    .eq("organization_id", organizationId)
    .eq("payroll_month", activeMonth);
  if (targetOnlyId) {
    monthRunsQuery = monthRunsQuery.eq("employee_id", targetOnlyId);
  }

  const [ledgerRes, accountsRes, monthRunsRes] = await Promise.all([
    ledgerQuery,
    accountsQuery,
    monthRunsQuery,
  ]);

  if (ledgerRes?.error) {
    throw new Error(ledgerRes.error.message || "Failed to load retention ledger.");
  }
  if (accountsRes?.error) {
    throw new Error(accountsRes.error.message || "Failed to load retention accounts.");
  }

  const ledgerByEmp = new Map<string, RetentionLedgerEntry[]>();
  for (const rawRow of Array.isArray(ledgerRes?.data) ? ledgerRes.data : []) {
    if (!nonExcludedIds.has(rawRow.employee_id)) continue;
    const list = ledgerByEmp.get(rawRow.employee_id) || [];
    list.push(normalizeLedgerRow(rawRow));
    ledgerByEmp.set(rawRow.employee_id, list);
  }

  const accountByEmp = new Map<string, RetentionAccountRecord>();
  for (const acc of Array.isArray(accountsRes?.data) ? accountsRes.data : []) {
    if (!nonExcludedIds.has(acc.employee_id)) continue;
    const noticeMonths = Number(acc.notice_period_months ?? 2);
    accountByEmp.set(acc.employee_id, {
      id: acc.id,
      organization_id: acc.organization_id,
      employee_id: acc.employee_id,
      notice_period_months: noticeMonths,
      notice_start_date: acc.notice_start_date || null,
      notice_end_date:
        acc.notice_end_date || computeNoticeEndDate(acc.notice_start_date, noticeMonths),
      relieving_date: acc.relieving_date || null,
      kt_completed: Boolean(acc.kt_completed),
      kt_notes: acc.kt_notes || null,
      kt_verified_by: acc.kt_verified_by || null,
      kt_verified_at: acc.kt_verified_at || null,
      approved_for_release_by: acc.approved_for_release_by || null,
      approved_for_release_at: acc.approved_for_release_at || null,
      status: (acc.status || "ACCRUING") as RetentionLifecycleStatus,
      payout_released_at: acc.payout_released_at || null,
      payout_released_by: acc.payout_released_by || null,
      payout_reference: acc.payout_reference || null,
      forfeited_by: acc.forfeited_by || null,
      forfeited_at: acc.forfeited_at || null,
      updated_by: acc.updated_by || null,
      created_at: acc.created_at,
      updated_at: acc.updated_at,
    });
  }

  // Include inactive/exited employees if they have retention ledger entries, non-zero balance, or notice/relieving records
  const eligibleEmployees = nonExcludedEmployees.filter((e: any) => {
    if (String(e.status).toLowerCase() !== "inactive") return true;
    const empLedger = ledgerByEmp.get(e.id) || [];
    if (empLedger.length > 0) return true;
    const bal = computeRetentionBalanceFromLedger(empLedger);
    if (bal.heldBalance > 0 || bal.grossAccrued > 0) return true;
    const acc = accountByEmp.get(e.id);
    return Boolean(acc && (acc.notice_start_date || acc.relieving_date || acc.kt_completed));
  });
  const eligibleIds = new Set(eligibleEmployees.map((e: any) => e.id));

  const summaries: RetentionEmployeeSummary[] = eligibleEmployees.map((emp: any) => {
    const ledger = ledgerByEmp.get(emp.id) || [];
    const existingAcc = accountByEmp.get(emp.id);
    const account: RetentionAccountRecord = existingAcc || {
      organization_id: organizationId,
      employee_id: emp.id,
      notice_period_months: 2,
      notice_start_date: null,
      notice_end_date: null,
      relieving_date: null,
      kt_completed: false,
      kt_notes: null,
      kt_verified_by: null,
      kt_verified_at: null,
      approved_for_release_by: null,
      approved_for_release_at: null,
      status: "ACCRUING",
      payout_released_at: null,
      payout_released_by: null,
      payout_reference: null,
      forfeited_by: null,
      forfeited_at: null,
    };

    const bal = computeRetentionBalanceFromLedger(ledger);
    const releaseCheck = canReleaseRetentionPayout(account, ledger, todayIso);
    const lifecycleStatus = deriveRetentionLifecycleStatus(account, ledger, todayIso);
    account.status = lifecycleStatus;

    const latestAccrual = ledger.find((e) => e.entry_type === "ACCRUAL") || null;
    const distinctMonths = new Set(
      ledger.filter((e) => e.entry_type === "ACCRUAL").map((e) => e.payroll_month)
    );

    return {
      employeeId: emp.id,
      fullName: emp.full_name,
      email: emp.email,
      department: emp.department,
      designation: emp.designation,
      employmentCategory: emp.employment_category,
      totalAccrued: bal.grossAccrued,
      heldBalance: bal.heldBalance,
      forfeitedAmount: bal.forfeitedAmount,
      releasedAmount: bal.releasedAmount,
      latestMonthlyCredit: latestAccrual ? Number(latestAccrual.amount || 0) : 0,
      latestPayrollMonth: latestAccrual ? latestAccrual.payroll_month : null,
      monthsCount: distinctMonths.size,
      lifecycleStatus,
      releaseCheck,
      account,
      ledger,
    };
  });

  let accruedThisMonth = 0;
  let onHoldTotal = 0;
  let forfeitedTotal = 0;
  let totalAccruedOrg = 0;
  const readyForPayoutEmployees: Array<{
    employeeId: string;
    fullName: string;
    heldBalance: number;
  }> = [];

  for (const s of summaries) {
    totalAccruedOrg += s.totalAccrued;
    forfeitedTotal += s.forfeitedAmount;
    if (
      s.lifecycleStatus === "ACCRUING" ||
      s.lifecycleStatus === "ELIGIBLE" ||
      s.lifecycleStatus === "APPROVED_FOR_RELEASE"
    ) {
      onHoldTotal += s.heldBalance;
    }
    if (s.lifecycleStatus === "ELIGIBLE" || s.lifecycleStatus === "APPROVED_FOR_RELEASE") {
      readyForPayoutEmployees.push({
        employeeId: s.employeeId,
        fullName: s.fullName,
        heldBalance: s.heldBalance,
      });
    }
    for (const entry of s.ledger) {
      if (
        entry.payroll_month === activeMonth &&
        (entry.entry_type === "ACCRUAL" ||
          entry.entry_type === "REVERSAL" ||
          entry.entry_type === "ADJUSTMENT")
      ) {
        accruedThisMonth += Number(entry.amount || 0);
      }
    }
  }

  const approvedMonthEmpIds = new Set<string>();
  for (const run of Array.isArray(monthRunsRes?.data) ? monthRunsRes.data : []) {
    if (eligibleIds.has(run.employee_id) && isApprovedPayrollRunStatus(run.status)) {
      approvedMonthEmpIds.add(run.employee_id);
    }
  }

  return {
    isAdmin,
    isIntern: false,
    employees: summaries,
    summary: {
      accruedThisMonth: Number(accruedThisMonth.toFixed(2)),
      onHoldTotal: Number(onHoldTotal.toFixed(2)),
      forfeitedTotal: Number(forfeitedTotal.toFixed(2)),
      totalAccruedOrg: Number(totalAccruedOrg.toFixed(2)),
      eligibleEmployeesCount: summaries.length,
      readyForPayoutCount: readyForPayoutEmployees.length,
      readyForPayoutEmployees,
    },
    monthStatus: {
      monthKey: activeMonth,
      approvedCount: approvedMonthEmpIds.size,
      totalEligible: summaries.length,
      unapprovedCount: Math.max(0, summaries.length - approvedMonthEmpIds.size),
    },
  };
}

export async function syncRetentionCreditsForMonth(params: {
  db: any;
  organizationId: string;
  payrollMonth: string;
  actorId?: string | null;
}): Promise<{
  payrollMonth: string;
  syncedCount: number;
  newlyAccruedCount: number;
  excludedInternsCount: number;
  excludedTestAccountsCount: number;
  synced: Array<{
    employeeId: string;
    fullName: string;
    creditAmount: number;
    basisAmount: number;
    runVersion: number;
    alreadySynced: boolean;
  }>;
  skipped: Array<{
    employeeId: string;
    fullName: string;
    reason: RetentionSkipReason;
  }>;
}> {
  const { db, organizationId, payrollMonth, actorId = null } = params;
  if (!MONTH_REGEX.test(payrollMonth)) {
    throw new Error("Valid payrollMonth (YYYY-MM) is required.");
  }

  const [employees, runsRes, existingLedgerRes] = await Promise.all([
    loadOrgEmployeesForRetention(db, organizationId),
    db
      .from("payroll_runs")
      .select(
        "id, employee_id, payroll_month, run_version, policy_version, status, net_pay, gross_pay, total_deductions, calculation_breakdown"
      )
      .eq("organization_id", organizationId)
      .eq("payroll_month", payrollMonth)
      .order("run_version", { ascending: false }),
    db
      .from("employee_retention_ledger")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("payroll_month", payrollMonth),
  ]);

  if (runsRes?.error) {
    throw new Error(runsRes.error.message || "Failed to load payroll runs for sync.");
  }
  if (existingLedgerRes?.error) {
    throw new Error(
      existingLedgerRes.error.message || "Failed to load existing retention ledger entries."
    );
  }

  const latestRunByEmp = new Map<string, any>();
  for (const r of Array.isArray(runsRes?.data) ? runsRes.data : []) {
    if (r?.employee_id && !latestRunByEmp.has(r.employee_id)) {
      latestRunByEmp.set(r.employee_id, r);
    }
  }

  const existingByEmp = new Map<string, RetentionLedgerEntry[]>();
  for (const row of Array.isArray(existingLedgerRes?.data) ? existingLedgerRes.data : []) {
    const list = existingByEmp.get(row.employee_id) || [];
    list.push(normalizeLedgerRow(row));
    existingByEmp.set(row.employee_id, list);
  }

  const synced: Array<{
    employeeId: string;
    fullName: string;
    creditAmount: number;
    basisAmount: number;
    runVersion: number;
    alreadySynced: boolean;
  }> = [];
  const skipped: Array<{
    employeeId: string;
    fullName: string;
    reason: RetentionSkipReason;
  }> = [];

  const ledgerToInsert: RetentionLedgerEntry[] = [];
  const accountsToEnsure: Array<{
    organization_id: string;
    employee_id: string;
    notice_period_months: number;
    status: string;
  }> = [];
  let excludedInternsCount = 0;
  let excludedTestAccountsCount = 0;
  let newlyAccruedCount = 0;

  for (const emp of employees) {
    if (String(emp.status).toLowerCase() === "inactive") continue;

    if (isInternForRetentionCredits(emp)) {
      excludedInternsCount += 1;
      skipped.push({ employeeId: emp.id, fullName: emp.full_name, reason: "intern" });
      continue;
    }

    if (isTestAccountForRetentionCredits(emp)) {
      excludedTestAccountsCount += 1;
      skipped.push({ employeeId: emp.id, fullName: emp.full_name, reason: "test_account" });
      continue;
    }

    const run = latestRunByEmp.get(emp.id);
    if (!run || !isApprovedPayrollRunStatus(run.status)) {
      skipped.push({
        employeeId: emp.id,
        fullName: emp.full_name,
        reason: "payroll_not_approved",
      });
      continue;
    }

    const { baseSalary, payableSalary, lopAmount } = extractPayableSalaryFromPayrollRun(run);
    if (baseSalary <= 0) {
      skipped.push({ employeeId: emp.id, fullName: emp.full_name, reason: "missing_salary" });
      continue;
    }
    if (payableSalary <= 0) {
      skipped.push({ employeeId: emp.id, fullName: emp.full_name, reason: "zero_payable" });
      continue;
    }

    const computed = computeRetentionCreditFromPayroll({
      baseSalary,
      payableSalary,
      lopAmount,
      creditPercentage: 10,
      isIntern: false,
      roundingMode: "nearest_integer",
    });

    const runVersion = Math.max(1, Number(run.run_version || 1));
    const policyVersion = String(run.policy_version || "2026.3.0");
    const empExisting = existingByEmp.get(emp.id) || [];
    const alreadyHasAccrualForVersion = empExisting.some(
      (e) =>
        e.organization_id === organizationId &&
        e.employee_id === emp.id &&
        e.payroll_month === payrollMonth &&
        e.run_version === runVersion &&
        e.entry_type === "ACCRUAL"
    );

    if (!alreadyHasAccrualForVersion) {
      const priorNetForMonth = empExisting
        .filter(
          (e) =>
            e.run_version < runVersion &&
            (e.entry_type === "ACCRUAL" || e.entry_type === "REVERSAL")
        )
        .reduce((sum, e) => sum + Number(e.amount || 0), 0);

      if (priorNetForMonth !== 0) {
        ledgerToInsert.push({
          organization_id: organizationId,
          employee_id: emp.id,
          payroll_month: payrollMonth,
          payroll_run_id: run.id,
          run_version: runVersion,
          entry_type: "REVERSAL",
          basis_amount: 0,
          rate: 10,
          amount: Number((-priorNetForMonth).toFixed(2)),
          policy_version: policyVersion,
          reason: `Reversed prior accrual for payroll revision v${runVersion}`,
          actor_id: actorId,
        });
      }

      ledgerToInsert.push({
        organization_id: organizationId,
        employee_id: emp.id,
        payroll_month: payrollMonth,
        payroll_run_id: run.id,
        run_version: runVersion,
        entry_type: "ACCRUAL",
        basis_amount: computed.payableSalarySnapshot,
        rate: computed.creditPercentage,
        amount: computed.creditAmount,
        policy_version: policyVersion,
        reason: `10% retention credit on approved ${payrollMonth} payable salary`,
        actor_id: actorId,
      });
      newlyAccruedCount += 1;
    }

    accountsToEnsure.push({
      organization_id: organizationId,
      employee_id: emp.id,
      notice_period_months: 2,
      status: "ACCRUING",
    });

    synced.push({
      employeeId: emp.id,
      fullName: emp.full_name,
      creditAmount: computed.creditAmount,
      basisAmount: computed.payableSalarySnapshot,
      runVersion,
      alreadySynced: alreadyHasAccrualForVersion,
    });
  }

  if (ledgerToInsert.length > 0) {
    const { error: upsertErr } = await db
      .from("employee_retention_ledger")
      .upsert(ledgerToInsert, {
        onConflict: "organization_id,employee_id,payroll_month,run_version,entry_type",
        ignoreDuplicates: true,
      });
    if (upsertErr) {
      throw new Error(upsertErr.message || "Failed to append retention ledger entries.");
    }
  }

  if (accountsToEnsure.length > 0) {
    try {
      await db
        .from("employee_retention_accounts")
        .upsert(accountsToEnsure, {
          onConflict: "organization_id,employee_id",
          ignoreDuplicates: true,
        });
    } catch {}
  }

  return {
    payrollMonth,
    syncedCount: synced.length,
    newlyAccruedCount,
    excludedInternsCount,
    excludedTestAccountsCount,
    synced,
    skipped,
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
  status?: RetentionLifecycleStatus;
  payoutReference?: string | null;
  reason?: string | null;
  adjustmentAmount?: number | null;
}): Promise<RetentionAccountRecord> {
  const { db, organizationId, employeeId, actorId } = params;
  const todayIso = getTodayIsoInTimezone("Asia/Kolkata");
  const nowIso = new Date().toISOString();

  const employees = await loadOrgEmployeesForRetention(db, organizationId, employeeId);
  const emp = employees[0];
  if (!emp) {
    throw new Error("Employee not found in this organization.");
  }
  if (isInternForRetentionCredits(emp) || isTestAccountForRetentionCredits(emp)) {
    throw new Error("Employee is excluded from retention credits.");
  }

  const [{ data: existingAcc }, { data: ledgerRows }] = await Promise.all([
    db
      .from("employee_retention_accounts")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("employee_id", employeeId)
      .maybeSingle(),
    db
      .from("employee_retention_ledger")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("employee_id", employeeId)
      .order("created_at", { ascending: false }),
  ]);

  const ledger: RetentionLedgerEntry[] = (Array.isArray(ledgerRows) ? ledgerRows : []).map(
    normalizeLedgerRow
  );

  // Handle manual ADJUSTMENT append-only ledger entry
  if (
    typeof params.adjustmentAmount === "number" &&
    Number.isFinite(params.adjustmentAmount) &&
    params.adjustmentAmount !== 0
  ) {
    const adjReason = String(params.reason || "").trim();
    if (adjReason.length < 3) {
      throw new Error("A reason (min 3 characters) is required for retention credit adjustments.");
    }
    const maxVersion = ledger
      .filter((e) => e.payroll_month === todayIso.slice(0, 7) && e.entry_type === "ADJUSTMENT")
      .reduce((m, e) => Math.max(m, e.run_version), 0);

    const adjEntry: RetentionLedgerEntry = {
      organization_id: organizationId,
      employee_id: employeeId,
      payroll_month: todayIso.slice(0, 7),
      payroll_run_id: null,
      run_version: maxVersion + 1,
      entry_type: "ADJUSTMENT",
      basis_amount: Math.abs(params.adjustmentAmount),
      rate: 100,
      amount: Number(params.adjustmentAmount.toFixed(2)),
      policy_version: "2026.3.0",
      reason: adjReason,
      actor_id: actorId,
    };

    const { error: adjErr } = await db
      .from("employee_retention_ledger")
      .insert(adjEntry);
    if (adjErr) {
      throw new Error(adjErr.message || "Failed to record retention credit adjustment.");
    }
    ledger.unshift(adjEntry);
  }

  const noticePeriodMonths =
    typeof params.noticePeriodMonths === "number" && params.noticePeriodMonths >= 0
      ? params.noticePeriodMonths
      : Number(existingAcc?.notice_period_months ?? 2);
  const noticeStartDate =
    params.noticeStartDate !== undefined
      ? params.noticeStartDate || null
      : existingAcc?.notice_start_date || null;
  const noticeEndDate = computeNoticeEndDate(noticeStartDate, noticePeriodMonths);
  const relievingDate =
    params.relievingDate !== undefined
      ? params.relievingDate || null
      : existingAcc?.relieving_date || null;

  let ktCompleted = Boolean(existingAcc?.kt_completed);
  let ktVerifiedBy: string | null = existingAcc?.kt_verified_by || null;
  let ktVerifiedAt: string | null = existingAcc?.kt_verified_at || null;
  if (params.ktCompleted !== undefined) {
    ktCompleted = Boolean(params.ktCompleted);
    if (ktCompleted) {
      ktVerifiedBy = actorId;
      ktVerifiedAt = nowIso;
    } else {
      ktVerifiedBy = null;
      ktVerifiedAt = null;
    }
  }

  const ktNotes =
    params.ktNotes !== undefined ? params.ktNotes || null : existingAcc?.kt_notes || null;
  const payoutReference =
    params.payoutReference !== undefined
      ? params.payoutReference?.trim() || null
      : existingAcc?.payout_reference || null;

  let approvedForReleaseBy: string | null = existingAcc?.approved_for_release_by || null;
  let approvedForReleaseAt: string | null = existingAcc?.approved_for_release_at || null;
  let payoutReleasedBy: string | null = existingAcc?.payout_released_by || null;
  let payoutReleasedAt: string | null = existingAcc?.payout_released_at || null;
  let forfeitedBy: string | null = existingAcc?.forfeited_by || null;
  let forfeitedAt: string | null = existingAcc?.forfeited_at || null;

  const currentBal = computeRetentionBalanceFromLedger(ledger);
  const nextAccCandidate: Partial<RetentionAccountRecord> = {
    notice_period_months: noticePeriodMonths,
    notice_start_date: noticeStartDate,
    notice_end_date: noticeEndDate,
    relieving_date: relievingDate,
    kt_completed: ktCompleted,
    approved_for_release_at: approvedForReleaseAt,
    payout_released_at: payoutReleasedAt,
    status: existingAcc?.status,
  };

  if (params.status === "APPROVED_FOR_RELEASE") {
    const check = canReleaseRetentionPayout(nextAccCandidate, ledger, todayIso);
    if (!check.allowed) {
      throw new Error(`Release blocked: ${check.reasons.join(" ")}`);
    }
    approvedForReleaseBy = actorId;
    approvedForReleaseAt = nowIso;
    nextAccCandidate.status = "APPROVED_FOR_RELEASE";
    nextAccCandidate.approved_for_release_at = nowIso;
  } else if (params.status === "PAID") {
    if (
      existingAcc?.approved_for_release_by &&
      actorId &&
      existingAcc.approved_for_release_by === actorId
    ) {
      throw new Error(
        "Separation of duties: a second approver must release payout after release approval."
      );
    }
    const check = canReleaseRetentionPayout(nextAccCandidate, ledger, todayIso);
    if (!check.allowed) {
      throw new Error(`Release blocked: ${check.reasons.join(" ")}`);
    }
    if (!payoutReference || payoutReference.length < 5 || isSyntheticInternalPayoutReference(payoutReference)) {
      throw new Error(
        "A valid bank/UTR payout reference (minimum 5 characters, non-placeholder) is required."
      );
    }

    const releaseReason = String(params.reason || "").trim();
    const releaseEntry: RetentionLedgerEntry = {
      organization_id: organizationId,
      employee_id: employeeId,
      payroll_month: todayIso.slice(0, 7),
      payroll_run_id: null,
      run_version: 1,
      entry_type: "RELEASE",
      basis_amount: currentBal.heldBalance,
      rate: 100,
      amount: Number((-currentBal.heldBalance).toFixed(2)),
      policy_version: "2026.3.0",
      reason: releaseReason
        ? `${releaseReason} · UTR ${payoutReference}`
        : `Cash payout released · UTR ${payoutReference}`,
      actor_id: actorId,
    };

    const { error: relErr } = await db
      .from("employee_retention_ledger")
      .upsert(releaseEntry, {
        onConflict: "organization_id,employee_id,payroll_month,run_version,entry_type",
        ignoreDuplicates: true,
      });
    if (relErr) {
      throw new Error(relErr.message || "Failed to record retention payout release entry.");
    }
    ledger.unshift(releaseEntry);

    approvedForReleaseBy = approvedForReleaseBy || actorId;
    approvedForReleaseAt = approvedForReleaseAt || nowIso;
    payoutReleasedBy = actorId;
    payoutReleasedAt = nowIso;
    nextAccCandidate.status = "PAID";
    nextAccCandidate.payout_released_at = nowIso;
  } else if (params.status === "FORFEITED") {
    const forfeitReason = String(params.reason || "").trim();
    if (forfeitReason.length < 3) {
      throw new Error("A reason is required to forfeit retention credits.");
    }
    if (currentBal.heldBalance > 0) {
      const forfeitEntry: RetentionLedgerEntry = {
        organization_id: organizationId,
        employee_id: employeeId,
        payroll_month: todayIso.slice(0, 7),
        payroll_run_id: null,
        run_version: 1,
        entry_type: "FORFEIT",
        basis_amount: currentBal.heldBalance,
        rate: 100,
        amount: Number((-currentBal.heldBalance).toFixed(2)),
        policy_version: "2026.3.0",
        reason: forfeitReason,
        actor_id: actorId,
      };
      const { error: forfErr } = await db
        .from("employee_retention_ledger")
        .upsert(forfeitEntry, {
          onConflict: "organization_id,employee_id,payroll_month,run_version,entry_type",
          ignoreDuplicates: true,
        });
      if (forfErr) {
        throw new Error(forfErr.message || "Failed to record retention forfeiture entry.");
      }
      ledger.unshift(forfeitEntry);
    }
    forfeitedBy = actorId;
    forfeitedAt = nowIso;
    nextAccCandidate.status = "FORFEITED";
  }

  const finalStatus = deriveRetentionLifecycleStatus(nextAccCandidate, ledger, todayIso);

  const payload = {
    organization_id: organizationId,
    employee_id: employeeId,
    notice_period_months: noticePeriodMonths,
    notice_start_date: noticeStartDate,
    notice_end_date: noticeEndDate,
    relieving_date: relievingDate,
    kt_completed: ktCompleted,
    kt_notes: ktNotes,
    kt_verified_by: ktVerifiedBy,
    kt_verified_at: ktVerifiedAt,
    approved_for_release_by: approvedForReleaseBy,
    approved_for_release_at: approvedForReleaseAt,
    status: finalStatus,
    payout_released_at: payoutReleasedAt,
    payout_released_by: payoutReleasedBy,
    payout_reference: payoutReference,
    forfeited_by: forfeitedBy,
    forfeited_at: forfeitedAt,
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

  // Record audit log entry cleanly (non-blocking if optional table absent)
  try {
    await db.from("payroll_audit_logs").insert({
      organization_id: organizationId,
      employee_id: employeeId,
      payroll_month: todayIso.slice(0, 7),
      actor_id: actorId,
      action:
        params.status === "PAID"
          ? "RETENTION_CREDIT_PAID"
          : params.status === "FORFEITED"
          ? "RETENTION_CREDIT_FORFEITED"
          : params.ktCompleted !== undefined
          ? "RETENTION_KT_UPDATED"
          : "RETENTION_ACCOUNT_UPDATED",
      from_status: existingAcc?.status || "ACCRUING",
      to_status: finalStatus,
      details: {
        kt_completed: ktCompleted,
        kt_verified_by: ktVerifiedBy,
        kt_verified_at: ktVerifiedAt,
        notice_start_date: noticeStartDate,
        notice_end_date: noticeEndDate,
        relieving_date: relievingDate,
        payout_reference: payoutReference,
        adjustment_amount: params.adjustmentAmount ?? null,
        reason: params.reason || null,
      },
    });
  } catch {}

  return savedAcc as RetentionAccountRecord;
}
