import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";
import { NextRequest } from "next/server";

import { calculateEmployeePayroll } from "@/features/payroll/engine/calculator";
import { resolvePayrollMonthCalendar } from "@/features/payroll/engine/calendar";
import {
  canReleaseRetentionPayout,
  computeNoticeEndDate,
  computeRetentionBalanceFromLedger,
  computeRetentionCreditFromPayroll,
  deriveRetentionLifecycleStatus,
  extractPayableSalaryFromPayrollRun,
  formatDdMmYyyy,
  isApprovedPayrollRunStatus,
  isInternForRetentionCredits,
  isTestAccountForRetentionCredits,
} from "@/features/payroll/engine/retention-credits";
import {
  getRetentionCreditsOverview,
  syncRetentionCreditsForMonth,
  updateRetentionAccountForEmployee,
} from "@/features/payroll/server/retention-credits-service";

const mockAuthState = vi.hoisted(() => ({
  role: "employee" as "admin" | "employee",
  userId: "emp-1",
  organizationId: "org-1",
}));

vi.mock("@/features/auth/tenant-context", () => ({
  resolveTenantCaller: vi.fn(async (_req: any, opts?: any) => {
    if (opts?.allowedRoles && !opts.allowedRoles.includes(mockAuthState.role)) {
      const { NextResponse } = await import("next/server");
      return {
        response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
      };
    }
    return {
      context: {
        userId: mockAuthState.userId,
        email: `${mockAuthState.userId}@zenxea.com`,
        role: mockAuthState.role,
        organizationId: mockAuthState.organizationId,
        departmentId: null,
      },
    };
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({}),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

import { POST as syncPost } from "@/app/api/payroll/retention-credits/sync/route";
import { PATCH as accountPatch } from "@/app/api/payroll/retention-credits/[employeeId]/route";
import { RetentionCreditsTab } from "@/features/payroll/components/retention-credits-tab";

function createInMemorySupabase(seed: {
  employees: any[];
  payroll_runs: any[];
  employee_retention_ledger?: any[];
  employee_retention_accounts?: any[];
  payroll_audit_logs?: any[];
}) {
  const db: Record<string, any[]> = {
    employees: [...seed.employees],
    payroll_runs: [...seed.payroll_runs],
    employee_retention_ledger: [...(seed.employee_retention_ledger ?? [])],
    employee_retention_accounts: [...(seed.employee_retention_accounts ?? [])],
    payroll_audit_logs: [...(seed.payroll_audit_logs ?? [])],
  };

  let seq = 1;

  function makeBuilder(table: string) {
    const filters: Array<(row: any) => boolean> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitNum: number | null = null;
    let singleMode = false;
    let maybeSingleMode = false;

    const executeSelect = () => {
      let rows = [...(db[table] ?? [])];
      for (const fn of filters) rows = rows.filter(fn);
      if (orderCol) {
        const col = orderCol;
        rows.sort((a, b) => {
          const av = a[col] ?? "";
          const bv = b[col] ?? "";
          if (av < bv) return orderAsc ? -1 : 1;
          if (av > bv) return orderAsc ? 1 : -1;
          return 0;
        });
      }
      if (limitNum !== null) rows = rows.slice(0, limitNum);
      if (singleMode) {
        return { data: rows[0] ?? null, error: rows[0] ? null : { message: "Not found" } };
      }
      if (maybeSingleMode) {
        return { data: rows[0] ?? null, error: null };
      }
      return { data: rows, error: null };
    };

    const builder: any = {
      select() {
        return builder;
      },
      eq(col: string, val: any) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: any[]) {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = opts?.ascending ?? true;
        return builder;
      },
      limit(n: number) {
        limitNum = n;
        return builder;
      },
      single() {
        singleMode = true;
        return Promise.resolve(executeSelect());
      },
      maybeSingle() {
        maybeSingleMode = true;
        return Promise.resolve(executeSelect());
      },
      then(resolve: any) {
        return Promise.resolve(executeSelect()).then(resolve);
      },
      insert(payload: any) {
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted: any[] = [];
        for (const item of items) {
          if (table === "employee_retention_ledger") {
            const dup = db[table].some(
              (r) =>
                r.organization_id === item.organization_id &&
                r.employee_id === item.employee_id &&
                r.payroll_month === item.payroll_month &&
                r.run_version === item.run_version &&
                r.entry_type === item.entry_type
            );
            if (dup) {
              return Promise.resolve({
                data: null,
                error: { code: "23505", message: "duplicate key value violates unique constraint" },
              });
            }
          }
          const row = {
            id: item.id ?? `${table}-${seq++}`,
            created_at: item.created_at ?? "2026-12-01T10:00:00.000Z",
            ...item,
          };
          db[table].push(row);
          inserted.push(row);
        }
        return {
          select: () => ({
            single: () => Promise.resolve({ data: inserted[0], error: null }),
          }),
          then: (resolve: any) => Promise.resolve({ data: inserted, error: null }).then(resolve),
        };
      },
      upsert(payload: any, opts?: { onConflict?: string }) {
        const items = Array.isArray(payload) ? payload : [payload];
        const conflictCols = (opts?.onConflict ?? "id").split(",").map((s) => s.trim());
        const upserted: any[] = [];

        for (const item of items) {
          const idx = db[table].findIndex((existing) =>
            conflictCols.every((c) => existing[c] === item[c])
          );
          if (idx >= 0) {
            db[table][idx] = { ...db[table][idx], ...item };
            upserted.push(db[table][idx]);
          } else {
            const row = {
              id: item.id ?? `${table}-${seq++}`,
              created_at: item.created_at ?? "2026-12-01T10:00:00.000Z",
              ...item,
            };
            db[table].push(row);
            upserted.push(row);
          }
        }
        return {
          select: () => ({
            single: () => Promise.resolve({ data: upserted[0], error: null }),
          }),
          then: (resolve: any) => Promise.resolve({ data: upserted, error: null }).then(resolve),
        };
      },
    };
    return builder;
  }

  return {
    db,
    from: (table: string) => makeBuilder(table),
  };
}

describe("Retention Credits engine, service & RBAC", () => {
  it("accrues ₹1,800 on ₹20,000 fixed salary with ₹2,000 LOP (₹18,000 payable) and keeps regular netPay untouched", () => {
    const res = computeRetentionCreditFromPayroll({
      baseSalary: 20000,
      payableSalary: 18000,
      lopAmount: 2000,
      isIntern: false,
      roundingMode: "nearest_integer",
    });

    expect(res.eligible).toBe(true);
    expect(res.baseSalarySnapshot).toBe(20000);
    expect(res.payableSalarySnapshot).toBe(18000);
    expect(res.lopAmountSnapshot).toBe(2000);
    expect(res.creditAmount).toBe(1800);

    // Regular monthly payroll netPay must NOT include the 10% retention credit
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-1", full_name: "Mahesh", joined_on: "2026-11-01" },
      holidays: [],
      asOfDate: "2026-12-01",
    });
    const payrollCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-1", full_name: "Mahesh", joined_on: "2026-11-01" },
      salaryProfile: {
        id: "prof-1",
        employee_id: "emp-1",
        monthly_salary: 20000,
        earnings: [],
        fixed_deductions: [],
      },
      attendanceDays: cal.eligibleWorkingDates.map((d) => ({
        id: `att-${d}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      holidays: [],
      leaveBalances: [],
      policy: {
        organization_id: "org-1",
        policy_version: "2026.3.0",
        divisor_mode: "scheduled_working_days",
        rounding_mode: "nearest_integer",
        weekly_off_days: [0],
      },
      asOfDate: "2026-12-01",
    });

    expect(payrollCalc.netPay).toBe(20000);
  });

  it("prorates mid-month joiner payable salary and accrues 10% of prorated payable", () => {
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-join", full_name: "Mid Joiner", joined_on: "2026-11-16" },
      holidays: [],
      asOfDate: "2026-12-01",
    });

    const payrollCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-join", full_name: "Mid Joiner", joined_on: "2026-11-16" },
      salaryProfile: {
        id: "prof-join",
        employee_id: "emp-join",
        monthly_salary: 25000,
        earnings: [],
        fixed_deductions: [],
      },
      attendanceDays: cal.eligibleWorkingDates.map((d) => ({
        id: `att-${d}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      holidays: [],
      leaveBalances: [],
      policy: {
        organization_id: "org-1",
        policy_version: "2026.3.0",
        divisor_mode: "scheduled_working_days",
        rounding_mode: "nearest_integer",
        weekly_off_days: [0],
      },
      asOfDate: "2026-12-01",
    });

    expect(payrollCalc.netPay).toBeLessThan(25000);
    const credit = computeRetentionCreditFromPayroll({
      baseSalary: 25000,
      payableSalary: payrollCalc.netPay,
      lopAmount: payrollCalc.unpaidDeductionAmount,
      isIntern: false,
    });
    expect(credit.creditAmount).toBe(Math.round(payrollCalc.netPay * 0.1));
  });

  it("identifies interns and test accounts cleanly and only allows approved payroll statuses", () => {
    expect(isInternForRetentionCredits({ employment_category: "intern" })).toBe(true);
    expect(isInternForRetentionCredits({ designation: "Tech Intern" })).toBe(true);
    expect(isInternForRetentionCredits({ designation: "Software Engineer" })).toBe(false);

    expect(isTestAccountForRetentionCredits({ full_name: "KPI Tasks Test Employee" })).toBe(true);
    expect(isTestAccountForRetentionCredits({ email: "kpi-tasks-admin@zenxea.com" })).toBe(true);
    expect(isTestAccountForRetentionCredits({ email: "qa@example.test" })).toBe(true);
    expect(isTestAccountForRetentionCredits({ full_name: "Mahesh waran", email: "mahesh@zenxea.com" })).toBe(false);

    expect(isApprovedPayrollRunStatus("DRAFT")).toBe(false);
    expect(isApprovedPayrollRunStatus("NEEDS_REVIEW")).toBe(false);
    expect(isApprovedPayrollRunStatus("APPROVED")).toBe(true);
    expect(isApprovedPayrollRunStatus("PAYOUT_PENDING")).toBe(true);
    expect(isApprovedPayrollRunStatus("PAID")).toBe(true);
  });

  it("syncs ONLY approved runs, excludes interns & test accounts with explicit skip reasons, and handles revisions idempotently", async () => {
    const supabase = createInMemorySupabase({
      employees: [
        {
          id: "emp-1",
          organization_id: "org-1",
          full_name: "Mahesh waran",
          email: "mahesh@zenxea.com",
          designation: "Developer",
          department: "Engineering",
          employment_category: "full_time",
          status: "active",
        },
        {
          id: "emp-intern",
          organization_id: "org-1",
          full_name: "Riya Kumari",
          email: "riya@zenxea.com",
          designation: "Tech Intern",
          department: "Engineering",
          employment_category: "intern",
          status: "active",
        },
        {
          id: "emp-test",
          organization_id: "org-1",
          full_name: "KPI Tasks Test Employee",
          email: "kpi-tasks-emp@zenxea.com",
          designation: "Tester",
          department: "QA",
          employment_category: "full_time",
          status: "active",
        },
        {
          id: "emp-draft",
          organization_id: "org-1",
          full_name: "Akash Kumar",
          email: "akash@zenxea.com",
          designation: "Designer",
          department: "Design",
          employment_category: "full_time",
          status: "active",
        },
      ],
      payroll_runs: [
        {
          id: "run-1",
          organization_id: "org-1",
          employee_id: "emp-1",
          payroll_month: "2026-11",
          status: "APPROVED",
          run_version: 1,
          gross_pay: 20000,
          lop_deduction: 2000,
          net_pay: 18000,
          calculation_breakdown: { baseMonthlySalary: 20000, unpaidDeductionAmount: 2000, netPay: 18000 },
        },
        {
          id: "run-draft",
          organization_id: "org-1",
          employee_id: "emp-draft",
          payroll_month: "2026-11",
          status: "DRAFT",
          run_version: 1,
          gross_pay: 15000,
          lop_deduction: 0,
          net_pay: 15000,
          calculation_breakdown: { baseMonthlySalary: 15000, netPay: 15000 },
        },
      ],
    });

    const first = await syncRetentionCreditsForMonth({
      db: supabase as any,
      organizationId: "org-1",
      payrollMonth: "2026-11",
      actorId: "admin-1",
    });
    expect(first.syncedCount).toBe(1);
    expect(first.newlyAccruedCount).toBe(1);
    expect(first.synced[0]).toMatchObject({
      employeeId: "emp-1",
      creditAmount: 1800,
      basisAmount: 18000,
      runVersion: 1,
      alreadySynced: false,
    });
    expect(first.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ employeeId: "emp-intern", reason: "intern" }),
        expect.objectContaining({ employeeId: "emp-test", reason: "test_account" }),
        expect.objectContaining({ employeeId: "emp-draft", reason: "payroll_not_approved" }),
      ])
    );

    // Re-sync same version: idempotent, 0 duplicate ledger rows
    const second = await syncRetentionCreditsForMonth({
      db: supabase as any,
      organizationId: "org-1",
      payrollMonth: "2026-11",
      actorId: "admin-1",
    });
    expect(second.syncedCount).toBe(1);
    expect(second.newlyAccruedCount).toBe(0);
    expect(second.synced[0].alreadySynced).toBe(true);
    expect(supabase.db.employee_retention_ledger).toHaveLength(1);

    // Revise payroll run to v2 (net_pay 20000): appends REVERSAL (-1800) + ACCRUAL (+2000)
    supabase.db.payroll_runs[0].run_version = 2;
    supabase.db.payroll_runs[0].net_pay = 20000;
    supabase.db.payroll_runs[0].calculation_breakdown = {
      baseMonthlySalary: 20000,
      unpaidDeductionAmount: 0,
      netPay: 20000,
    };

    const third = await syncRetentionCreditsForMonth({
      db: supabase as any,
      organizationId: "org-1",
      payrollMonth: "2026-11",
      actorId: "admin-1",
    });
    expect(third.newlyAccruedCount).toBe(1);
    expect(third.synced[0].creditAmount).toBe(2000);
    expect(supabase.db.employee_retention_ledger.map((r) => r.entry_type)).toEqual([
      "ACCRUAL",
      "REVERSAL",
      "ACCRUAL",
    ]);

    const balances = computeRetentionBalanceFromLedger(supabase.db.employee_retention_ledger as any);
    expect(balances.heldBalance).toBe(2000);
    expect(balances.grossAccrued).toBe(2000);
    expect(supabase.db.employee_retention_accounts).toHaveLength(1);

    const overviewAfterSync = await getRetentionCreditsOverview({
      db: supabase as any,
      organizationId: "org-1",
      callerUserId: "admin-1",
      callerRole: "admin",
      monthKey: "2026-11",
    });
    expect(overviewAfterSync.summary.accruedThisMonth).toBe(2000);
    expect(overviewAfterSync.monthStatus.approvedCount).toBe(1);
    const maheshRow = overviewAfterSync.employees.find((e) => e.employeeId === "emp-1");
    expect(maheshRow?.heldBalance).toBe(2000);
    expect(maheshRow?.ledger).toHaveLength(3);
  });

  it("blocks payout release until KT + 2-month notice + relieving date + valid UTR are satisfied, and enforces balance === ledger sum", async () => {
    expect(computeNoticeEndDate("2026-10-01", 2)).toBe("2026-12-01");
    expect(formatDdMmYyyy("2026-12-01")).toBe("01/12/2026");

    const blocked = canReleaseRetentionPayout({
      account: {
        id: "acc-1",
        organization_id: "org-1",
        employee_id: "emp-1",
        notice_period_months: 2,
        notice_start_date: "2026-11-15",
        notice_end_date: "2027-01-15",
        relieving_date: "2027-01-15",
        kt_completed: false,
        kt_notes: null,
        kt_verified_by: null,
        kt_verified_at: null,
        status: "NOTICE_PERIOD",
        approved_for_release_by: null,
        approved_for_release_at: null,
        payout_reference: null,
        payout_released_by: null,
        payout_released_at: null,
        forfeited_by: null,
        forfeited_at: null,
        forfeited_reason: null,
        updated_at: "2026-12-01T00:00:00Z",
      },
      heldBalance: 3600,
      today: "2026-12-15",
    });

    expect(blocked.allowed).toBe(false);
    expect(blocked.reasons.length).toBeGreaterThanOrEqual(2);

    const supabase = createInMemorySupabase({
      employees: [
        {
          id: "emp-1",
          organization_id: "org-1",
          full_name: "Mahesh waran",
          email: "mahesh@zenxea.com",
          designation: "Developer",
          department: "Engineering",
          employment_category: "full_time",
          status: "active",
        },
      ],
      payroll_runs: [],
      employee_retention_ledger: [
        {
          id: "led-1",
          organization_id: "org-1",
          employee_id: "emp-1",
          payroll_month: "2026-10",
          payroll_run_id: "run-10",
          run_version: 1,
          entry_type: "ACCRUAL",
          basis_amount: 18000,
          rate: 10,
          amount: 1800,
          policy_version: "2026.1.0",
          reason: "Approved payroll accrual",
          actor_id: "admin-1",
          created_at: "2026-10-31T10:00:00Z",
        },
        {
          id: "led-2",
          organization_id: "org-1",
          employee_id: "emp-1",
          payroll_month: "2026-11",
          payroll_run_id: "run-11",
          run_version: 1,
          entry_type: "ACCRUAL",
          basis_amount: 18000,
          rate: 10,
          amount: 1800,
          policy_version: "2026.1.0",
          reason: "Approved payroll accrual",
          actor_id: "admin-1",
          created_at: "2026-11-30T10:00:00Z",
        },
      ],
      employee_retention_accounts: [
        {
          id: "acc-1",
          organization_id: "org-1",
          employee_id: "emp-1",
          notice_period_months: 2,
          notice_start_date: "2026-10-01",
          notice_end_date: "2026-12-01",
          relieving_date: "2026-12-01",
          kt_completed: true,
          status: "ELIGIBLE_FOR_PAYOUT",
        },
      ],
    });

    // Placeholder UTR should fail
    await expect(
      updateRetentionAccountForEmployee({
        db: supabase as any,
        organizationId: "org-1",
        employeeId: "emp-1",
        status: "PAID",
        payoutReference: "N/A",
        actorId: "admin-1",
      })
    ).rejects.toThrow(/UTR|reference/i);

    // Valid UTR releases payout & inserts RELEASE ledger entry + audit log
    const updated = await updateRetentionAccountForEmployee({
      db: supabase as any,
      organizationId: "org-1",
      employeeId: "emp-1",
      status: "PAID",
      payoutReference: "UTR-HDFC-20261215-999",
      actorId: "admin-1",
    });
    expect(updated.status).toBe("PAID");
    expect(updated.payout_reference).toBe("UTR-HDFC-20261215-999");

    const bal = computeRetentionBalanceFromLedger(supabase.db.employee_retention_ledger as any);
    expect(bal.grossAccrued).toBe(3600);
    expect(bal.releasedAmount).toBe(3600);
    expect(bal.heldBalance).toBe(0);
    expect(supabase.db.payroll_audit_logs.length).toBeGreaterThanOrEqual(1);

    const overview = await getRetentionCreditsOverview({
      db: supabase as any,
      organizationId: "org-1",
      callerEmployeeId: "admin-1",
      isAdmin: true,
      monthKey: "2026-11",
    });
    expect(overview.employees[0].lifecycleStatus).toBe("PAID");
    expect(overview.employees[0].heldBalance).toBe(0);
    expect(overview.summary.totalAccruedOrg).toBe(bal.grossAccrued);
    expect(overview.summary.onHoldTotal).toBe(0);
    expect(overview.summary.forfeitedTotal).toBe(bal.forfeitedAmount);
  });

  it("extractPayableSalaryFromPayrollRun extracts payable & LOP cleanly", () => {
    const info = extractPayableSalaryFromPayrollRun({
      gross_pay: 20000,
      lop_deduction: 2000,
      net_pay: 18000,
      calculation_breakdown: { baseMonthlySalary: 20000, unpaidDeductionAmount: 2000, netPay: 18000 },
    });
    expect(info.baseSalary).toBe(20000);
    expect(info.payableSalary).toBe(18000);
    expect(info.lopAmount).toBe(2000);
  });

  it("blocks non-admin employee from calling POST /sync or PATCH /[employeeId] (403 Forbidden)", async () => {
    mockAuthState.role = "employee";
    const syncRes = await syncPost(
      new NextRequest("http://localhost:3000/api/payroll/retention-credits/sync", {
        method: "POST",
        body: JSON.stringify({ payrollMonth: "2026-11" }),
      })
    );
    expect(syncRes.status).toBe(403);

    const patchRes = await accountPatch(
      new NextRequest("http://localhost:3000/api/payroll/retention-credits/emp-1", {
        method: "PATCH",
        body: JSON.stringify({ kt_completed: true }),
      }),
      { params: Promise.resolve({ employeeId: "emp-1" }) }
    );
    expect(patchRes.status).toBe(403);
  });

  it("allows non-intern employee to read their own balance & ledger (including email fallback) while hiding for interns", async () => {
    const supabase = createInMemorySupabase({
      employees: [
        {
          id: "emp-mahesh",
          organization_id: "org-1",
          full_name: "Mahesh waran",
          email: "mahesh@zenxea.com",
          designation: "Developer",
          department: "Engineering",
          employment_category: "full_time",
          status: "active",
        },
        {
          id: "emp-riya",
          organization_id: "org-1",
          full_name: "Riya",
          email: "riya@zenxea.com",
          designation: "Tech Intern",
          department: "Engineering",
          employment_category: "intern",
          status: "active",
        },
      ],
      payroll_runs: [],
      employee_retention_ledger: [
        {
          id: "led-m1",
          organization_id: "org-1",
          employee_id: "emp-mahesh",
          payroll_month: "2026-11",
          payroll_run_id: "run-1",
          run_version: 1,
          entry_type: "ACCRUAL",
          basis_amount: 18000,
          rate: 10,
          amount: 1800,
          policy_version: "2026.3.0",
          reason: "Approved payroll accrual",
          actor_id: "admin-1",
          created_at: "2026-11-30T10:00:00Z",
        },
      ],
    });

    // Direct ID match
    const selfById = await getRetentionCreditsOverview({
      db: supabase as any,
      organizationId: "org-1",
      callerUserId: "emp-mahesh",
      callerEmail: "mahesh@zenxea.com",
      callerRole: "employee",
      monthKey: "2026-11",
    });
    expect(selfById.isAdmin).toBe(false);
    expect(selfById.isIntern).toBe(false);
    expect(selfById.employees).toHaveLength(1);
    expect(selfById.employees[0].heldBalance).toBe(1800);
    expect(selfById.employees[0].ledger).toHaveLength(1);

    // Email fallback when auth.uid differs from employees.id (case-insensitive + whitespace trimmed)
    const selfByEmail = await getRetentionCreditsOverview({
      db: supabase as any,
      organizationId: "org-1",
      callerUserId: "auth-uuid-different",
      callerEmail: "  Mahesh@Zenxea.com  ",
      callerRole: "employee",
      monthKey: "2026-11",
    });
    expect(selfByEmail.isIntern).toBe(false);
    expect(selfByEmail.employees[0].employeeId).toBe("emp-mahesh");
    expect(selfByEmail.employees[0].heldBalance).toBe(1800);

    // Missing employee returns lookupError instead of silently claiming isIntern: true
    const missingEmp = await getRetentionCreditsOverview({
      db: supabase as any,
      organizationId: "org-1",
      callerUserId: "unknown-id",
      callerEmail: "nobody@zenxea.com",
      callerRole: "employee",
      monthKey: "2026-11",
    });
    expect(missingEmp.isIntern).toBe(false);
    expect(missingEmp.lookupError).toMatch(/not found/i);

    // Intern remains excluded
    const internOverview = await getRetentionCreditsOverview({
      db: supabase as any,
      organizationId: "org-1",
      callerUserId: "emp-riya",
      callerEmail: "riya@zenxea.com",
      callerRole: "employee",
      monthKey: "2026-11",
    });
    expect(internOverview.isIntern).toBe(true);
    expect(internOverview.employees).toHaveLength(0);
  });
});

describe("RetentionCreditsTab UI", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/payroll?tab=retention_credits&month=2026-11");
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
  });

  it("renders Admin view with 4 summary cards, Ready for Payout names, dd/mm/yyyy dates, policy disclaimer, and structured Sync Report", async () => {
    const overviewPayload = {
      isAdmin: true,
      isIntern: false,
      employees: [
        {
          employeeId: "emp-1",
          fullName: "Mahesh waran",
          designation: "Software Engineer",
          department: "Engineering",
          isIntern: false,
          totalAccrued: 3600,
          heldBalance: 3600,
          releasedAmount: 0,
          forfeitedAmount: 0,
          latestMonthlyCredit: 1800,
          latestPayrollMonth: "2026-11",
          monthsCount: 2,
          lifecycleStatus: "APPROVED_FOR_RELEASE",
          releaseCheck: {
            allowed: true,
            reasons: [],
            noticeEndDate: "2026-12-01",
          },
          account: {
            id: "acc-1",
            organization_id: "org-1",
            employee_id: "emp-1",
            notice_period_months: 2,
            notice_start_date: "2026-10-01",
            notice_end_date: "2026-12-01",
            relieving_date: "2026-12-01",
            kt_completed: true,
            kt_notes: "Signed off",
            kt_verified_by: "admin-1",
            kt_verified_at: "2026-11-30T10:00:00Z",
            status: "ELIGIBLE_FOR_PAYOUT",
            approved_for_release_by: null,
            approved_for_release_at: null,
            payout_reference: null,
            payout_released_by: null,
            payout_released_at: null,
            forfeited_by: null,
            forfeited_at: null,
            forfeited_reason: null,
            updated_at: "2026-12-01T10:00:00Z",
          },
          ledger: [],
        },
      ],
      summary: {
        accruedThisMonth: 1800,
        onHoldTotal: 3600,
        forfeitedTotal: 0,
        totalAccruedOrg: 3600,
        eligibleEmployeesCount: 1,
        readyForPayoutCount: 1,
        readyForPayoutEmployees: [
          { employeeId: "emp-1", fullName: "Mahesh waran", heldBalance: 3600 },
        ],
      },
    };

    const syncPayload = {
      success: true,
      payrollMonth: "2026-11",
      syncedCount: 0,
      newlyAccruedCount: 0,
      excludedInternsCount: 1,
      excludedTestAccountsCount: 1,
      synced: [],
      skipped: [
        { employeeId: "emp-2", fullName: "Riya Kumari", reason: "intern" },
        { employeeId: "emp-3", fullName: "Akash Kumar", reason: "payroll_not_approved" },
      ],
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/sync")) {
        return new Response(JSON.stringify(syncPayload), { status: 200 });
      }
      return new Response(JSON.stringify(overviewPayload), { status: 200 });
    }) as any;

    render(
      <RetentionCreditsTab
        organizationId="org-1"
        userRole="admin"
        selectedMonthKey="2026-11"
      />
    );

    await waitFor(() => {
      expect(screen.getByText("Mahesh waran")).toBeInTheDocument();
    });

    expect(screen.getByText(/Policy note:/i)).toBeInTheDocument();
    expect(screen.getByText(/founder\/management eligibility/i)).toBeInTheDocument();
    expect(screen.getByText(/Mahesh waran \(₹3,600\)/)).toBeInTheDocument();
    expect(screen.getByText(/Notice End: 01\/12\/2026/)).toBeInTheDocument();

    // Trigger Sync Month and check honest skipped report + timestamp
    fireEvent.click(screen.getByRole("button", { name: /Sync Month/i }));

    await waitFor(() => {
      expect(screen.getByText(/Sync Report for 2026-11/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Last synced at/i)).toBeInTheDocument();
    expect(screen.getByText(/Intern \(excluded\):/i)).toBeInTheDocument();
    expect(screen.getByText(/Payroll not approved:/i)).toBeInTheDocument();
  });

  it("persists dd/mm/yyyy Notice Start Date in table immediately and shows unapproved payroll callout", async () => {
    let savedNoticeStart: string | null = null;
    let savedNoticeEnd: string | null = null;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body || "{}"));
        savedNoticeStart = body.notice_start_date ?? null;
        savedNoticeEnd = savedNoticeStart ? "2027-02-01" : null;
        return new Response(
          JSON.stringify({
            success: true,
            account: {
              employee_id: "emp-1",
              notice_period_months: 2,
              notice_start_date: savedNoticeStart,
              notice_end_date: savedNoticeEnd,
              kt_completed: false,
            },
          }),
          { status: 200 }
        );
      }

      return new Response(
        JSON.stringify({
          isAdmin: true,
          isIntern: false,
          employees: [
            {
              employeeId: "emp-1",
              fullName: "Mahesh waran",
              designation: "Developer",
              department: "Engineering",
              totalAccrued: 0,
              heldBalance: 0,
              releasedAmount: 0,
              forfeitedAmount: 0,
              latestMonthlyCredit: 0,
              latestPayrollMonth: null,
              monthsCount: 0,
              lifecycleStatus: "ACCRUING",
              releaseCheck: { allowed: false, reasons: ["No held balance"], noticeEndDate: savedNoticeEnd },
              account: {
                id: "acc-1",
                organization_id: "org-1",
                employee_id: "emp-1",
                notice_period_months: 2,
                notice_start_date: savedNoticeStart,
                notice_end_date: savedNoticeEnd,
                relieving_date: null,
                kt_completed: false,
                kt_notes: null,
                kt_verified_by: null,
                kt_verified_at: null,
                status: "ACCRUING",
                approved_for_release_by: null,
                approved_for_release_at: null,
                payout_reference: null,
                payout_released_by: null,
                payout_released_at: null,
                forfeited_by: null,
                forfeited_at: null,
              },
              ledger: [],
            },
          ],
          summary: {
            accruedThisMonth: 0,
            onHoldTotal: 0,
            forfeitedTotal: 0,
            totalAccruedOrg: 0,
            eligibleEmployeesCount: 1,
            readyForPayoutCount: 0,
            readyForPayoutEmployees: [],
          },
          monthStatus: {
            monthKey: "2026-12",
            approvedCount: 0,
            totalEligible: 1,
            unapprovedCount: 1,
          },
        }),
        { status: 200 }
      );
    }) as any;

    render(
      <RetentionCreditsTab
        organizationId="org-1"
        userRole="admin"
        selectedMonthKey="2026-12"
      />
    );

    await waitFor(() => {
      expect(screen.getByText("Mahesh waran")).toBeInTheDocument();
    });

    expect(screen.getByText(/No approved/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Go to Period Calculation & Apply/i })).toHaveAttribute(
      "href",
      "/payroll?tab=runs&month=2026-12"
    );

    const noticeInput = screen.getByLabelText("Notice start date for Mahesh waran");
    fireEvent.change(noticeInput, { target: { value: "01/12/2026" } });
    fireEvent.blur(noticeInput);

    await waitFor(() => {
      expect(screen.getByText(/Notice End: 01\/02\/2027/)).toBeInTheDocument();
    });
    expect(screen.getByLabelText("Notice start date for Mahesh waran")).toHaveValue("01/12/2026");
  });

  it("renders Employee read-only view with ledger entries and hides admin controls", async () => {
    const payload = {
      isAdmin: false,
      isIntern: false,
      employees: [
        {
          employeeId: "emp-1",
          fullName: "Mahesh waran",
          designation: "Developer",
          department: "Engineering",
          isIntern: false,
          totalAccrued: 1800,
          heldBalance: 1800,
          releasedAmount: 0,
          forfeitedAmount: 0,
          latestMonthlyCredit: 1800,
          latestPayrollMonth: "2026-11",
          monthsCount: 1,
          lifecycleStatus: "ACCRUING",
          releaseCheck: { allowed: false, reasons: ["Notice not started"], noticeEndDate: null },
          account: {
            id: "acc-1",
            organization_id: "org-1",
            employee_id: "emp-1",
            notice_period_months: 2,
            notice_start_date: null,
            notice_end_date: null,
            relieving_date: null,
            kt_completed: false,
            kt_notes: null,
            kt_verified_by: null,
            kt_verified_at: null,
            status: "ACCRUING",
            approved_for_release_by: null,
            approved_for_release_at: null,
            payout_reference: null,
            payout_released_by: null,
            payout_released_at: null,
            forfeited_by: null,
            forfeited_at: null,
            forfeited_reason: null,
            updated_at: "2026-11-30T10:00:00Z",
          },
          ledger: [
            {
              id: "led-1",
              organization_id: "org-1",
              employee_id: "emp-1",
              payroll_month: "2026-11",
              payroll_run_id: "run-1",
              run_version: 1,
              entry_type: "ACCRUAL",
              basis_amount: 18000,
              rate: 10,
              amount: 1800,
              policy_version: "2026.1.0",
              reason: "Approved payroll accrual",
              actor_id: "admin-1",
              created_at: "2026-11-30T10:00:00Z",
            },
          ],
        },
      ],
      summary: {
        accruedThisMonth: 1800,
        onHoldTotal: 1800,
        forfeitedTotal: 0,
        totalAccruedOrg: 1800,
        eligibleEmployeesCount: 1,
        readyForPayoutCount: 0,
        readyForPayoutEmployees: [],
      },
    };

    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify(payload), { status: 200 })
    ) as any;

    render(
      <RetentionCreditsTab
        organizationId="org-1"
        userRole="employee"
        selectedMonthKey="2026-11"
      />
    );

    await waitFor(() => {
      expect(screen.getByText("My Retention Credits")).toBeInTheDocument();
    });

    expect(screen.getByText("ACCRUAL")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sync Month/i })).not.toBeInTheDocument();
  });

  it("updates Pending KT to KT Done immediately in the row UI after Confirm KT Completion", async () => {
    const baseEmp = {
      employeeId: "emp-1",
      fullName: "Aadhithya Raavanan",
      designation: "Founder",
      department: "Management",
      totalAccrued: 0,
      heldBalance: 0,
      releasedAmount: 0,
      forfeitedAmount: 0,
      latestMonthlyCredit: 0,
      latestPayrollMonth: null,
      monthsCount: 0,
      lifecycleStatus: "ACCRUING",
      releaseCheck: { allowed: false, reasons: ["No held balance"], noticeEndDate: null },
      account: {
        id: "acc-1",
        organization_id: "org-1",
        employee_id: "emp-1",
        notice_period_months: 2,
        notice_start_date: null,
        notice_end_date: null,
        relieving_date: null,
        kt_completed: false,
        kt_notes: null,
        kt_verified_by: null,
        kt_verified_at: null,
        status: "ACCRUING",
        approved_for_release_by: null,
        approved_for_release_at: null,
        payout_reference: null,
        payout_released_by: null,
        payout_released_at: null,
        forfeited_by: null,
        forfeited_at: null,
      },
      ledger: [],
    };
    const baseSummary = {
      accruedThisMonth: 0,
      onHoldTotal: 0,
      forfeitedTotal: 0,
      totalAccruedOrg: 0,
      eligibleEmployeesCount: 1,
      readyForPayoutCount: 0,
      readyForPayoutEmployees: [],
    };
    const baseMonthStatus = {
      monthKey: "2026-11",
      approvedCount: 0,
      totalEligible: 1,
      unapprovedCount: 1,
    };

    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        const updatedEmp = {
          ...baseEmp,
          account: {
            ...baseEmp.account,
            kt_completed: true,
            kt_verified_by: "admin-1",
            kt_verified_at: "2026-12-17T11:55:00Z",
          },
        };
        return new Response(
          JSON.stringify({
            success: true,
            account: updatedEmp.account,
            overview: {
              isAdmin: true,
              isIntern: false,
              employees: [updatedEmp],
              summary: baseSummary,
              monthStatus: baseMonthStatus,
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          isAdmin: true,
          isIntern: false,
          employees: [baseEmp],
          summary: baseSummary,
          monthStatus: baseMonthStatus,
        }),
        { status: 200 }
      );
    }) as any;

    render(
      <RetentionCreditsTab
        organizationId="org-1"
        userRole="admin"
        selectedMonthKey="2026-11"
      />
    );

    await waitFor(() => {
      expect(screen.getByText("Aadhithya Raavanan")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Pending KT/i }));
    await waitFor(() => {
      expect(screen.getByText(/Confirm KT Completion — Aadhithya Raavanan/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /^Confirm$/i }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /KT Done/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /Pending KT/i })).not.toBeInTheDocument();
  });

  it("updates filter dropdowns (KT Pending, Digital Marketing), syncs URL, shows inline date Save/validation, and renders error banner on non-2xx API responses", async () => {
    const makeEmp = (id: string, fullName: string, department: string, ktCompleted: boolean, heldBalance: number) => ({
      employeeId: id,
      fullName,
      designation: "Specialist",
      department,
      totalAccrued: heldBalance,
      heldBalance,
      releasedAmount: 0,
      forfeitedAmount: 0,
      latestMonthlyCredit: heldBalance,
      latestPayrollMonth: heldBalance > 0 ? "2026-11" : null,
      monthsCount: heldBalance > 0 ? 1 : 0,
      lifecycleStatus: "ACCRUING",
      releaseCheck: { allowed: false, reasons: ["KT incomplete"], noticeEndDate: null },
      account: {
        id: `acc-${id}`,
        organization_id: "org-1",
        employee_id: id,
        notice_period_months: 2,
        notice_start_date: null,
        notice_end_date: null,
        relieving_date: null,
        kt_completed: ktCompleted,
        kt_notes: null,
        kt_verified_by: null,
        kt_verified_at: null,
        status: "ACCRUING",
        approved_for_release_by: null,
        approved_for_release_at: null,
        payout_reference: null,
        payout_released_by: null,
        payout_released_at: null,
        forfeited_by: null,
        forfeited_at: null,
      },
      ledger: [],
    });

    const emp1 = makeEmp("emp-1", "Aadhithya Raavanan", "Digital Marketing", false, 0);
    const emp2 = makeEmp("emp-2", "Mahesh waran", "Engineering", true, 1800);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/sync")) {
        return new Response(JSON.stringify({ error: "Database error on employee_retention_ledger" }), {
          status: 500,
          statusText: "Internal Server Error",
        });
      }
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body || "{}"));
        const updated = {
          ...emp1,
          account: {
            ...emp1.account,
            notice_start_date: body.notice_start_date,
            notice_end_date: "2027-01-15",
          },
        };
        return new Response(
          JSON.stringify({
            success: true,
            account: updated.account,
            overview: {
              isAdmin: true,
              isIntern: false,
              employees: [updated, emp2],
              summary: {
                accruedThisMonth: 1800,
                onHoldTotal: 1800,
                forfeitedTotal: 0,
                totalAccruedOrg: 1800,
                eligibleEmployeesCount: 2,
                readyForPayoutCount: 0,
                readyForPayoutEmployees: [],
              },
              monthStatus: { monthKey: "2026-11", approvedCount: 1, totalEligible: 2, unapprovedCount: 1 },
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          isAdmin: true,
          isIntern: false,
          employees: [emp1, emp2],
          summary: {
            accruedThisMonth: 1800,
            onHoldTotal: 1800,
            forfeitedTotal: 0,
            totalAccruedOrg: 1800,
            eligibleEmployeesCount: 2,
            readyForPayoutCount: 0,
            readyForPayoutEmployees: [],
          },
          monthStatus: { monthKey: "2026-11", approvedCount: 1, totalEligible: 2, unapprovedCount: 1 },
        }),
        { status: 200 }
      );
    }) as any;

    render(
      <RetentionCreditsTab
        organizationId="org-1"
        userRole="admin"
        selectedMonthKey="2026-11"
      />
    );

    await waitFor(() => {
      expect(screen.getByText("Aadhithya Raavanan")).toBeInTheDocument();
      expect(screen.getByText("Mahesh waran")).toBeInTheDocument();
    });

    // 1. Filter by KT Pending and Digital Marketing
    const statusSelect = screen.getByLabelText("Filter by status");
    const deptSelect = screen.getByLabelText("Filter by department");

    fireEvent.change(statusSelect, { target: { value: "KT_PENDING" } });
    expect(statusSelect).toHaveValue("KT_PENDING");
    expect(screen.getByText("Aadhithya Raavanan")).toBeInTheDocument();
    expect(screen.queryByText("Mahesh waran")).not.toBeInTheDocument();

    fireEvent.change(deptSelect, { target: { value: "Digital Marketing" } });
    expect(deptSelect).toHaveValue("Digital Marketing");
    expect(window.location.search).toContain("retention_status=KT_PENDING");
    expect(window.location.search).toContain("retention_dept=Digital+Marketing");

    // 2. Forfeit button disabled tooltip for ₹0 held balance
    const forfeitBtn = screen.getByRole("button", { name: /^Forfeit$/i });
    expect(forfeitBtn).toBeDisabled();
    expect(forfeitBtn).toHaveAttribute("title", "Disabled: ₹0 held balance to forfeit");

    // 3. Inline dd/mm/yyyy validation & Save button persistence
    const noticeInput = screen.getByLabelText("Notice start date for Aadhithya Raavanan");
    fireEvent.change(noticeInput, { target: { value: "99/99/2026" } });
    fireEvent.blur(noticeInput);
    expect(screen.getByText(/Use dd\/mm\/yyyy/i)).toBeInTheDocument();

    fireEvent.change(noticeInput, { target: { value: "15/11/2026" } });
    const saveBtn = screen.getByRole("button", { name: /^Save$/i });
    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(screen.getByText(/Notice End: 15\/01\/2027/)).toBeInTheDocument();
    });

    // 4. Non-2xx Sync Month surfaces visible error banner
    fireEvent.click(screen.getByRole("button", { name: /Sync Month/i }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/Sync failed \(500\): Database error/i);
    });
  });

  it("resolves employee tab visibility, renders ₹0 empty-state for eligible non-interns, and hides for interns", async () => {
    const onVisEligible = vi.fn();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            isAdmin: false,
            isIntern: false,
            employees: [
              {
                employeeId: "emp-mahesh",
                fullName: "Mahesh waran",
                designation: "Developer",
                department: "Engineering",
                totalAccrued: 0,
                heldBalance: 0,
                releasedAmount: 0,
                forfeitedAmount: 0,
                latestMonthlyCredit: 0,
                latestPayrollMonth: null,
                monthsCount: 0,
                lifecycleStatus: "ACCRUING",
                releaseCheck: { allowed: false, reasons: ["No held balance"], noticeEndDate: null },
                account: {
                  id: "acc-1",
                  organization_id: "org-1",
                  employee_id: "emp-mahesh",
                  notice_period_months: 2,
                  notice_start_date: null,
                  notice_end_date: null,
                  relieving_date: null,
                  kt_completed: false,
                  kt_notes: null,
                  kt_verified_by: null,
                  kt_verified_at: null,
                  status: "ACCRUING",
                  approved_for_release_by: null,
                  approved_for_release_at: null,
                  payout_reference: null,
                  payout_released_by: null,
                  payout_released_at: null,
                  forfeited_by: null,
                  forfeited_at: null,
                },
                ledger: [],
              },
            ],
            summary: {
              accruedThisMonth: 0,
              onHoldTotal: 0,
              forfeitedTotal: 0,
              totalAccruedOrg: 0,
              eligibleEmployeesCount: 1,
              readyForPayoutCount: 0,
              readyForPayoutEmployees: [],
            },
          }),
          { status: 200 }
        )
    ) as any;

    render(
      <RetentionCreditsTab
        organizationId="org-1"
        userRole="employee"
        selectedMonthKey="2026-11"
        onVisibilityResolved={onVisEligible}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("My Retention Credits")).toBeInTheDocument();
    });
    expect(onVisEligible).toHaveBeenCalledWith(true);
    expect(
      screen.getByText(/No retention credit ledger entries recorded yet/i)
    ).toBeInTheDocument();

    cleanup();

    const onVisIntern = vi.fn();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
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
          }),
          { status: 200 }
        )
    ) as any;

    render(
      <RetentionCreditsTab
        organizationId="org-1"
        userRole="employee"
        selectedMonthKey="2026-11"
        onVisibilityResolved={onVisIntern}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Retention credits are not applicable for intern accounts/i)
      ).toBeInTheDocument();
    });
    expect(onVisIntern).toHaveBeenCalledWith(false);
  });
});
