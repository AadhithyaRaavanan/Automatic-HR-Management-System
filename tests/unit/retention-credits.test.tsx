import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { NextRequest } from "next/server";

import { calculateEmployeePayroll } from "@/features/payroll/engine/calculator";
import { resolvePayrollMonthCalendar } from "@/features/payroll/engine/calendar";
import {
  computeRetentionCreditFromPayroll,
  extractPayableSalaryFromPayrollRun,
  isInternForRetentionCredits,
} from "@/features/payroll/engine/retention-credits";
import {
  getRetentionCreditsOverview,
  syncRetentionCreditsForMonth,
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
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { POST as syncPost } from "@/app/api/payroll/retention-credits/sync/route";
import { PATCH as accountPatch } from "@/app/api/payroll/retention-credits/[employeeId]/route";
import { RetentionCreditsTab } from "@/features/payroll/components/retention-credits-tab";

describe("Retention Credits engine, service & RBAC", () => {
  it("accrues exactly ₹1,800 on ₹20,000 fixed salary with ₹2,000 LOP (₹18,000 payable) and keeps regular netPay untouched", () => {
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
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      regularizations: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-01",
    });
    expect(payrollCalc.netPay).toBe(20000);

    const extracted = extractPayableSalaryFromPayrollRun({
      net_pay: 18000,
      gross_pay: 20000,
      calculation_breakdown: {
        monthlySalary: 20000,
        proratedBaseBeforeUnpaid: 20000,
        unpaidDeduction: 2000,
      },
    });
    expect(extracted).toEqual({ baseSalary: 20000, payableSalary: 18000, lopAmount: 2000 });
  });

  it("excludes interns automatically (0 credit) by category or designation", () => {
    expect(isInternForRetentionCredits({ employment_category: "intern" })).toBe(true);
    expect(isInternForRetentionCredits({ designation: "Tech Intern" })).toBe(true);
    expect(isInternForRetentionCredits({ employment_category: "full_time", designation: "Engineer" })).toBe(false);

    const internCredit = computeRetentionCreditFromPayroll({
      baseSalary: 15000,
      payableSalary: 15000,
      isIntern: true,
    });
    expect(internCredit.eligible).toBe(false);
    expect(internCredit.creditAmount).toBe(0);
  });

  it("syncs idempotently per (organization_id, employee_id, payroll_month) and skips interns", async () => {
    const storedCredits = new Map<string, any>();

    const mockDb: any = {
      from: (table: string) => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          order: async () => {
            if (table === "employees") {
              return {
                data: [
                  {
                    id: "emp-ft",
                    full_name: "Mahesh",
                    email: "mahesh@zenxea.com",
                    status: "active",
                    employment_category: "full_time",
                    job_titles: { title_name: "Marketing Specialist" },
                  },
                  {
                    id: "emp-intern",
                    full_name: "Riya",
                    email: "riya@zenxea.com",
                    status: "active",
                    employment_category: "intern",
                    job_titles: { title_name: "Tech Intern" },
                  },
                ],
                error: null,
              };
            }
            if (table === "payroll_runs") {
              return {
                data: [
                  {
                    id: "run-1",
                    employee_id: "emp-ft",
                    payroll_month: "2026-11",
                    run_version: 1,
                    status: "DRAFT",
                    net_pay: 18000,
                    gross_pay: 20000,
                    calculation_breakdown: {
                      monthlySalary: 20000,
                      proratedBaseBeforeUnpaid: 20000,
                      unpaidDeduction: 2000,
                    },
                  },
                  {
                    id: "run-2",
                    employee_id: "emp-intern",
                    payroll_month: "2026-11",
                    run_version: 1,
                    status: "DRAFT",
                    net_pay: 5000,
                    gross_pay: 5000,
                    calculation_breakdown: {
                      monthlySalary: 5000,
                      proratedBaseBeforeUnpaid: 5000,
                      unpaidDeduction: 0,
                    },
                  },
                ],
                error: null,
              };
            }
            return { data: [], error: null };
          },
          upsert: async (rows: any[]) => {
            for (const r of rows) {
              storedCredits.set(`${r.organization_id}:${r.employee_id}:${r.payroll_month}`, r);
            }
            return { error: null };
          },
          then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return chain;
      },
    };

    const first = await syncRetentionCreditsForMonth({
      db: mockDb,
      organizationId: "org-1",
      payrollMonth: "2026-11",
    });
    expect(first.syncedCount).toBe(1);
    expect(first.excludedInternsCount).toBe(1);
    expect(storedCredits.size).toBe(1);
    expect(storedCredits.get("org-1:emp-ft:2026-11").credit_amount).toBe(1800);

    // Second sync updates in place with zero duplicate rows
    const second = await syncRetentionCreditsForMonth({
      db: mockDb,
      organizationId: "org-1",
      payrollMonth: "2026-11",
    });
    expect(second.syncedCount).toBe(1);
    expect(storedCredits.size).toBe(1);
  });

  it("gives employees read-only access to own rows only and blocks non-admin sync/patch mutations", async () => {
    const eqCalls: Array<[string, any]> = [];
    const mockDb: any = {
      from: (table: string) => {
        const chain: any = {
          select: () => chain,
          eq: (col: string, val: any) => {
            eqCalls.push([col, val]);
            return chain;
          },
          order: async () => {
            if (table === "employees") {
              return {
                data: [
                  {
                    id: "emp-1",
                    full_name: "Mahesh",
                    email: "mahesh@zenxea.com",
                    status: "active",
                    employment_category: "full_time",
                    job_titles: { title_name: "Engineer" },
                  },
                ],
                error: null,
              };
            }
            if (table === "employee_retention_credits") {
              return {
                data: [
                  {
                    id: "rc-1",
                    organization_id: "org-1",
                    employee_id: "emp-1",
                    payroll_month: "2026-11",
                    base_salary_snapshot: 20000,
                    payable_salary_snapshot: 18000,
                    lop_amount_snapshot: 2000,
                    credit_percentage: 10,
                    credit_amount: 1800,
                    status: "ACCRUING",
                  },
                ],
                error: null,
              };
            }
            return { data: [], error: null };
          },
          then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return chain;
      },
    };

    const empOverview = await getRetentionCreditsOverview({
      db: mockDb,
      organizationId: "org-1",
      callerUserId: "emp-1",
      callerRole: "employee",
    });
    expect(empOverview.isAdmin).toBe(false);
    expect(empOverview.isIntern).toBe(false);
    expect(empOverview.employees).toHaveLength(1);
    expect(empOverview.employees[0].totalAccrued).toBe(1800);
    expect(eqCalls.some(([col, val]) => col === "employee_id" && val === "emp-1")).toBe(true);

    // Non-admin cannot call POST /sync or PATCH /[employeeId]
    mockAuthState.role = "employee";
    const syncRes = await syncPost(
      new NextRequest("http://localhost/api/payroll/retention-credits/sync", {
        method: "POST",
        body: JSON.stringify({ payrollMonth: "2026-11" }),
      })
    );
    expect(syncRes.status).toBe(403);

    const patchRes = await accountPatch(
      new NextRequest("http://localhost/api/payroll/retention-credits/emp-1", {
        method: "PATCH",
        body: JSON.stringify({ kt_completed: true }),
      }),
      { params: { employeeId: "emp-1" } }
    );
    expect(patchRes.status).toBe(403);
  });
});

describe("RetentionCreditsTab UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders read-only employee view with ₹1,800 credit and hides intern view", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          isAdmin: false,
          isIntern: false,
          employees: [
            {
              employeeId: "emp-1",
              fullName: "Mahesh",
              email: "mahesh@zenxea.com",
              department: "Marketing",
              designation: "Specialist",
              employmentCategory: "full_time",
              totalAccrued: 1800,
              latestMonthlyCredit: 1800,
              latestPayrollMonth: "2026-11",
              monthsCount: 1,
              account: {
                organization_id: "org-1",
                employee_id: "emp-1",
                notice_period_months: 2,
                notice_start_date: null,
                relieving_date: null,
                kt_completed: false,
                kt_notes: null,
                status: "ACCRUING",
                payout_released_at: null,
                payout_reference: null,
              },
              ledger: [
                {
                  organization_id: "org-1",
                  employee_id: "emp-1",
                  payroll_month: "2026-11",
                  base_salary_snapshot: 20000,
                  payable_salary_snapshot: 18000,
                  lop_amount_snapshot: 2000,
                  credit_percentage: 10,
                  credit_amount: 1800,
                  status: "ACCRUING",
                },
              ],
            },
          ],
          summary: { totalAccruedOrg: 1800, eligibleEmployeesCount: 1, readyForPayoutCount: 0 },
        }),
      })
    );

    const onVis = vi.fn();
    render(
      <RetentionCreditsTab
        organizationId="org-1"
        userRole="employee"
        selectedMonthKey="2026-11"
        onVisibilityResolved={onVis}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("My Retention Credits")).toBeInTheDocument();
    });
    expect(screen.getByText("₹1,800")).toBeInTheDocument();
    expect(screen.getByText(/2-month notice period and Knowledge Transfer/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sync Month/i })).not.toBeInTheDocument();
    expect(onVis).toHaveBeenCalledWith(true);

    cleanup();

    // Intern view hides content & resolves visibility false
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          isAdmin: false,
          isIntern: true,
          employees: [],
          summary: { totalAccruedOrg: 0, eligibleEmployeesCount: 0, readyForPayoutCount: 0 },
        }),
      })
    );
    const onInternVis = vi.fn();
    const { container } = render(
      <RetentionCreditsTab
        organizationId="org-1"
        userRole="employee"
        selectedMonthKey="2026-11"
        onVisibilityResolved={onInternVis}
      />
    );

    await waitFor(() => {
      expect(onInternVis).toHaveBeenCalledWith(false);
    });
    expect(container).toBeEmptyDOMElement();
  });
});
