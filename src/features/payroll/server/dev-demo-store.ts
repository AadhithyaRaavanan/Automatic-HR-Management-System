import "server-only";

import { isDemoModeEnabled } from "@/lib/config/demo";
import {
  calculateEmployeePayroll,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine";
import type {
  PayrollAttendanceDayInput,
  PayrollCalculationInput,
  PayrollCalculationResult,
  PayrollHolidayInput,
  PayrollLeaveBalanceInput,
  PayrollLeaveRequestInput,
} from "@/features/payroll/engine";
import {
  computePayrollInputFingerprint,
  type PersistedPayrollRunRow,
} from "@/features/payroll/persistence";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";
import type { PayrollRunStatus } from "@/features/payroll/mock-data";

export function isLocalDevDemoPayrollAllowed(): boolean {
  return process.env.NODE_ENV === "development" && isDemoModeEnabled();
}

export const DEMO_PAYROLL_EMPLOYEES_SEED: Array<{
  employeeId: string;
  fullName: string;
  email: string;
  department: string;
  designation: string;
  joinedOn: string;
  monthlySalary: number;
  unpaidDaysCount: number;
  paidLeaveDaysCount: number;
}> = [
  {
    employeeId: "11111111-1111-4111-8111-000000000001",
    fullName: "KPI Tasks Test Employee",
    email: "kpi.employee@zenxea.com",
    department: "Operations",
    designation: "Operations Specialist",
    joinedOn: "2026-01-01",
    monthlySalary: 35000,
    unpaidDaysCount: 1.5,
    paidLeaveDaysCount: 0,
  },
  {
    employeeId: "11111111-1111-4111-8111-000000000002",
    fullName: "Aarav Sharma",
    email: "aarav.sharma@zenxea.com",
    department: "Engineering",
    designation: "Frontend Engineer",
    joinedOn: "2026-01-01",
    monthlySalary: 15000,
    unpaidDaysCount: 0,
    paidLeaveDaysCount: 1,
  },
  {
    employeeId: "11111111-1111-4111-8111-000000000003",
    fullName: "Priya Nair",
    email: "priya.nair@zenxea.com",
    department: "People & HR",
    designation: "HR Specialist",
    joinedOn: "2026-01-01",
    monthlySalary: 28000,
    unpaidDaysCount: 1,
    paidLeaveDaysCount: 1,
  },
  {
    employeeId: "11111111-1111-4111-8111-000000000004",
    fullName: "Rohan Verma",
    email: "rohan.verma@zenxea.com",
    department: "Operations",
    designation: "Operations Associate",
    joinedOn: "2026-01-01",
    monthlySalary: 18000,
    unpaidDaysCount: 0.5,
    paidLeaveDaysCount: 0,
  },
  {
    employeeId: "11111111-1111-4111-8111-000000000005",
    fullName: "Meera Krishnan",
    email: "meera.krishnan@zenxea.com",
    department: "Design",
    designation: "Product Designer",
    joinedOn: "2026-01-01",
    monthlySalary: 32000,
    unpaidDaysCount: 0,
    paidLeaveDaysCount: 2,
  },
];

interface DevDemoPayrollStore {
  salariesByEmployee: Record<string, { monthlySalary: number; updatedAt: string }>;
  runsByKey: Record<string, PersistedPayrollRunRow>;
  runsHistoryByKey: Record<string, PersistedPayrollRunRow[]>;
}

const globalForPayrollDemo = globalThis as unknown as {
  __zenxeaDevDemoPayrollStore?: DevDemoPayrollStore;
};

function getDemoStore(): DevDemoPayrollStore {
  if (!globalForPayrollDemo.__zenxeaDevDemoPayrollStore) {
    const salariesByEmployee: Record<string, { monthlySalary: number; updatedAt: string }> = {};
    for (const emp of DEMO_PAYROLL_EMPLOYEES_SEED) {
      salariesByEmployee[emp.employeeId] = {
        monthlySalary: emp.monthlySalary,
        updatedAt: "2026-12-01",
      };
    }
    globalForPayrollDemo.__zenxeaDevDemoPayrollStore = {
      salariesByEmployee,
      runsByKey: {},
      runsHistoryByKey: {},
    };
  }
  if (!globalForPayrollDemo.__zenxeaDevDemoPayrollStore.runsHistoryByKey) {
    globalForPayrollDemo.__zenxeaDevDemoPayrollStore.runsHistoryByKey = {};
  }
  return globalForPayrollDemo.__zenxeaDevDemoPayrollStore;
}

function recordDevDemoRunHistory(key: string, run: PersistedPayrollRunRow) {
  const store = getDemoStore();
  const list = store.runsHistoryByKey[key] ? [...store.runsHistoryByKey[key]] : [];
  const idx = list.findIndex((r) => r.id === run.id);
  if (idx >= 0) {
    list[idx] = run;
  } else {
    list.push(run);
  }
  store.runsHistoryByKey[key] = list;
}

export function listDevDemoPriorPaidRuns(
  employeeId: string,
  monthKey: string,
  excludeRunId?: string | null
): PersistedPayrollRunRow[] {
  const store = getDemoStore();
  const key = `${employeeId}:${monthKey}`;
  const list = store.runsHistoryByKey[key] || (store.runsByKey[key] ? [store.runsByKey[key]] : []);
  return list.filter((r) => r.status === "PAID" && (!excludeRunId || r.id !== excludeRunId));
}

export function listDevDemoRunHistory(
  employeeId: string,
  monthKey: string
): PersistedPayrollRunRow[] {
  const store = getDemoStore();
  const key = `${employeeId}:${monthKey}`;
  const list = store.runsHistoryByKey[key] || (store.runsByKey[key] ? [store.runsByKey[key]] : []);
  return [...list].sort((a, b) => Number(b.run_version || 0) - Number(a.run_version || 0));
}

export function getDevDemoRunById(runId: string): PersistedPayrollRunRow | null {
  const store = getDemoStore();
  const fromCurrent = Object.values(store.runsByKey).find((r) => r.id === runId);
  if (fromCurrent) return fromCurrent;
  const fromHistory = Object.values(store.runsHistoryByKey)
    .flat()
    .find((r) => r.id === runId);
  return fromHistory || null;
}

export function isDuplicateDevDemoUtr(utrReference: string, excludeRunId?: string | null): boolean {
  const normalized = utrReference.trim().toLowerCase();
  if (!normalized) return false;
  const store = getDemoStore();
  const allRuns = [
    ...Object.values(store.runsByKey),
    ...Object.values(store.runsHistoryByKey).flat(),
  ];
  return allRuns.some(
    (r) =>
      r.id !== excludeRunId &&
      typeof r.payout_reference === "string" &&
      r.payout_reference.trim().toLowerCase() === normalized
  );
}

export function isDemoEmployeeId(employeeId: string): boolean {
  return DEMO_PAYROLL_EMPLOYEES_SEED.some((e) => e.employeeId === employeeId);
}

export function listDevDemoDirectoryEmployees(): DirectoryPayrollEmployee[] {
  const store = getDemoStore();
  return DEMO_PAYROLL_EMPLOYEES_SEED.map((emp) => {
    const saved = store.salariesByEmployee[emp.employeeId];
    return {
      employeeId: emp.employeeId,
      fullName: emp.fullName,
      email: emp.email,
      department: emp.department,
      designation: emp.designation,
      joinedOn: emp.joinedOn,
      status: "active",
      profile: {
        id: `demo-prof-${emp.employeeId.slice(-6)}`,
        monthlySalary: saved ? saved.monthlySalary : emp.monthlySalary,
        paymentMethod: "net_banking",
        netBankingRail: "IMPS",
        upiId: "",
        upiIdMasked: "",
        bankName: "",
        accountHolder: emp.fullName,
        maskedAccount: "",
        ifsc: "",
        payoutLinkEmail: emp.email,
        payoutLinkPhone: "",
        payoutLinkContactMasked: "",
        updatedAt: saved ? saved.updatedAt : "2026-12-01",
      },
    };
  });
}

export function updateDevDemoSalaryProfile(params: {
  employeeId: string;
  monthlySalary: number;
}): DirectoryPayrollEmployee["profile"] {
  const store = getDemoStore();
  const today = new Date().toISOString().slice(0, 10);
  store.salariesByEmployee[params.employeeId] = {
    monthlySalary: params.monthlySalary,
    updatedAt: today,
  };
  const found = listDevDemoDirectoryEmployees().find(
    (e) => e.employeeId === params.employeeId
  );
  if (found) return found.profile;
  return {
    id: `demo-prof-${params.employeeId.slice(-6)}`,
    monthlySalary: params.monthlySalary,
    paymentMethod: "net_banking",
    netBankingRail: "IMPS",
    upiId: "",
    upiIdMasked: "",
    bankName: "",
    accountHolder: "",
    maskedAccount: "",
    ifsc: "",
    payoutLinkEmail: "",
    payoutLinkPhone: "",
    payoutLinkContactMasked: "",
    updatedAt: today,
  };
}

export function buildDevDemoCalculationInput(params: {
  employeeId: string;
  monthKey: string;
}): PayrollCalculationInput {
  const seed =
    DEMO_PAYROLL_EMPLOYEES_SEED.find((e) => e.employeeId === params.employeeId) || {
      employeeId: params.employeeId,
      fullName: "Employee",
      email: "employee@zenxea.com",
      department: "General",
      designation: "Team Member",
      joinedOn: "2026-01-01",
      monthlySalary: 0,
      unpaidDaysCount: 0,
      paidLeaveDaysCount: 0,
    };

  const store = getDemoStore();
  const monthlySalary =
    store.salariesByEmployee[params.employeeId]?.monthlySalary ?? seed.monthlySalary;

  const holidays: PayrollHolidayInput[] = [];
  const cal = resolvePayrollMonthCalendar({
    monthKey: params.monthKey,
    employee: { id: seed.employeeId, full_name: seed.fullName, joined_on: seed.joinedOn },
    holidays,
    policy: { divisorMode: "30_days", roundingMode: "nearest_integer", weeklyOffDays: [0] },
  });

  const attendanceDays: PayrollAttendanceDayInput[] = [];
  const leaveRequests: PayrollLeaveRequestInput[] = [];

  let unpaidRemaining = seed.unpaidDaysCount;
  let paidLeaveRemaining = seed.paidLeaveDaysCount;

  const evalDates = cal.evaluationWindowEnd
    ? cal.eligibleWorkingDates.filter((d) => d <= cal.evaluationWindowEnd!)
    : [];

  for (let idx = 0; idx < evalDates.length; idx++) {
    const date = evalDates[idx];
    if (paidLeaveRemaining >= 1) {
      leaveRequests.push({
        id: `demo-lr-${seed.employeeId.slice(-4)}-${idx}`,
        leave_type_code: "CL",
        is_paid: true,
        start_date: date,
        end_date: date,
        day_part: "full",
        total_days: 1,
        status: "approved",
      });
      paidLeaveRemaining -= 1;
      continue;
    }

    if (unpaidRemaining >= 1) {
      attendanceDays.push({
        id: `demo-att-${seed.employeeId.slice(-4)}-${idx}`,
        work_date: date,
        status: "absent",
        total_minutes: 0,
        locked: true,
      });
      unpaidRemaining -= 1;
      continue;
    }

    if (unpaidRemaining >= 0.5) {
      attendanceDays.push({
        id: `demo-att-${seed.employeeId.slice(-4)}-${idx}`,
        work_date: date,
        status: "half_day",
        total_minutes: 240,
        locked: true,
      });
      unpaidRemaining = 0;
      continue;
    }

    attendanceDays.push({
      id: `demo-att-${seed.employeeId.slice(-4)}-${idx}`,
      work_date: date,
      status: "present",
      total_minutes: 480,
      locked: true,
    });
  }

  const leaveBalances: PayrollLeaveBalanceInput[] = [
    { id: "demo-bal-cl", leave_type_code: "CL", allocated: 6, used: seed.paidLeaveDaysCount },
    { id: "demo-bal-sl", leave_type_code: "SL", allocated: 6, used: 0 },
    { id: "demo-bal-el", leave_type_code: "EL", allocated: 12, used: 0 },
  ];

  return {
    monthKey: params.monthKey,
    employee: {
      id: seed.employeeId,
      full_name: seed.fullName,
      email: seed.email,
      joined_on: seed.joinedOn,
      status: "active",
      timezone: "Asia/Kolkata",
    },
    salaryProfile:
      monthlySalary > 0
        ? {
            id: `demo-prof-${seed.employeeId.slice(-6)}`,
            employee_id: seed.employeeId,
            monthly_salary: monthlySalary,
          }
        : null,
    attendanceDays,
    regularizations: [],
    leaveRequests,
    leaveBalances,
    holidays,
    policy: {
      policyVersion: "2026.2.0",
      divisorMode: "scheduled_working_days",
      roundingMode: "nearest_integer",
      timezone: "Asia/Kolkata",
      weeklyOffDays: [0],
    },
  };
}

export function getOrComputeDevDemoRunState(params: {
  organizationId: string;
  employeeId: string;
  monthKey: string;
}) {
  const store = getDemoStore();
  const key = `${params.employeeId}:${params.monthKey}`;
  const input = buildDevDemoCalculationInput({
    employeeId: params.employeeId,
    monthKey: params.monthKey,
  });
  const liveCalculation = calculateEmployeePayroll(input);
  const fingerprint = computePayrollInputFingerprint(input);
  const existingRun = store.runsByKey[key] || null;
  const isStale = existingRun ? existingRun.input_fingerprint !== fingerprint : false;

  return {
    run: existingRun,
    liveCalculation,
    isStale,
    fingerprint,
    input,
  };
}

export function upsertDevDemoRun(params: {
  organizationId: string;
  employeeId: string;
  monthKey: string;
  actorId: string;
}): {
  ok: true;
  run: PersistedPayrollRunRow;
  liveCalculation: PayrollCalculationResult;
} | { ok: false; code: string; error: string } {
  const store = getDemoStore();
  const key = `${params.employeeId}:${params.monthKey}`;
  const existing = store.runsByKey[key];
  if (
    existing &&
    (existing.status === "APPROVED" ||
      existing.status === "PAYOUT_PENDING" ||
      existing.status === "PAID")
  ) {
    return {
      ok: false,
      code: "SNAPSHOT_IMMUTABLE",
      error: `Payroll snapshot v${existing.run_version} is ${existing.status} and cannot be overwritten. Create a revision instead.`,
    };
  }

  const { liveCalculation, fingerprint } = getOrComputeDevDemoRunState(params);
  const status: PayrollRunStatus = liveCalculation.hasBlockingExceptions ? "NEEDS_REVIEW" : "DRAFT";
  const nowIso = new Date().toISOString();
  const saved: PersistedPayrollRunRow = {
    id: existing?.id || `demo-run-${params.employeeId.slice(-6)}-${params.monthKey}`,
    organization_id: params.organizationId,
    employee_id: params.employeeId,
    payroll_month: params.monthKey,
    run_version: existing?.run_version || 1,
    status,
    policy_version: liveCalculation.policyVersion,
    input_fingerprint: fingerprint,
    calculation_breakdown: liveCalculation,
    source_snapshot: liveCalculation.sourceIds,
    exceptions: liveCalculation.exceptions,
    has_blocking_exceptions: liveCalculation.hasBlockingExceptions,
    actual_worked_days: liveCalculation.actualWorkedDays,
    paid_leave_days: liveCalculation.paidLeaveDays,
    unpaid_days: liveCalculation.unpaidDays,
    payable_working_days: liveCalculation.payableWorkingDays,
    gross_pay: liveCalculation.grossPay,
    total_deductions: liveCalculation.totalDeductions,
    net_pay: liveCalculation.netPay,
    payment_method: "net_banking",
    masked_payment_destination: "Bank on file",
    payout_idempotency_key: null,
    payout_reference: null,
    approved_by: null,
    approved_at: null,
    paid_at: null,
    supersedes_run_id: null,
    revision_reason: null,
    created_by: params.actorId,
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
  };
  store.runsByKey[key] = saved;
  recordDevDemoRunHistory(key, saved);
  return { ok: true, run: saved, liveCalculation };
}

export function transitionDevDemoRunStatus(params: {
  runId: string;
  nextStatus: PayrollRunStatus;
  actorId: string | null;
  revisionReason?: string;
  paymentReference?: string;
}): PersistedPayrollRunRow | null {
  const store = getDemoStore();
  const entry = Object.entries(store.runsByKey).find(([, r]) => r.id === params.runId);
  if (!entry) return null;
  const [key, existing] = entry;
  const nowIso = new Date().toISOString();
  const updated: PersistedPayrollRunRow = {
    ...existing,
    status: params.nextStatus,
    approved_by: params.nextStatus === "APPROVED" ? params.actorId : existing.approved_by,
    approved_at: params.nextStatus === "APPROVED" ? nowIso : existing.approved_at,
    paid_at: params.nextStatus === "PAID" ? nowIso : existing.paid_at,
    payout_reference: params.paymentReference || existing.payout_reference,
    revision_reason: params.revisionReason || existing.revision_reason,
    updated_at: nowIso,
  };
  store.runsByKey[key] = updated;
  recordDevDemoRunHistory(key, updated);
  return updated;
}

export function createDevDemoRevision(params: {
  organizationId: string;
  employeeId: string;
  monthKey: string;
  actorId: string;
  revisionReason: string;
}): {
  run: PersistedPayrollRunRow;
  liveCalculation: PayrollCalculationResult;
} {
  const store = getDemoStore();
  const key = `${params.employeeId}:${params.monthKey}`;
  const existing = store.runsByKey[key];
  const { liveCalculation, fingerprint } = getOrComputeDevDemoRunState(params);
  const nowIso = new Date().toISOString();
  const nextVer = (existing?.run_version || 1) + 1;
  const saved: PersistedPayrollRunRow = {
    id: `demo-run-${params.employeeId.slice(-6)}-${params.monthKey}-v${nextVer}`,
    organization_id: params.organizationId,
    employee_id: params.employeeId,
    payroll_month: params.monthKey,
    run_version: nextVer,
    status: liveCalculation.hasBlockingExceptions ? "NEEDS_REVIEW" : "DRAFT",
    policy_version: liveCalculation.policyVersion,
    input_fingerprint: fingerprint,
    calculation_breakdown: liveCalculation,
    source_snapshot: liveCalculation.sourceIds,
    exceptions: liveCalculation.exceptions,
    has_blocking_exceptions: liveCalculation.hasBlockingExceptions,
    actual_worked_days: liveCalculation.actualWorkedDays,
    paid_leave_days: liveCalculation.paidLeaveDays,
    unpaid_days: liveCalculation.unpaidDays,
    payable_working_days: liveCalculation.payableWorkingDays,
    gross_pay: liveCalculation.grossPay,
    total_deductions: liveCalculation.totalDeductions,
    net_pay: liveCalculation.netPay,
    payment_method: "net_banking",
    masked_payment_destination: "Bank on file",
    payout_idempotency_key: null,
    payout_reference: null,
    approved_by: null,
    approved_at: null,
    paid_at: null,
    supersedes_run_id: existing?.id || null,
    revision_reason: params.revisionReason,
    created_by: params.actorId,
    created_at: nowIso,
    updated_at: nowIso,
  };
  store.runsByKey[key] = saved;
  recordDevDemoRunHistory(key, saved);
  return { run: saved, liveCalculation };
}
