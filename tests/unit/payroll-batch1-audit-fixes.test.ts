import { describe, expect, it } from "vitest";
import {
  extractPayableSalaryFromPayrollRun,
  isInternForRetentionCredits,
} from "@/features/payroll/engine/retention-credits";
import { getRetentionCreditsOverview } from "@/features/payroll/server/retention-credits-service";
import { calculateEmployeePayroll } from "@/features/payroll/engine/calculator";
import { reconcilePayrollAttendanceAndLeaves } from "@/features/payroll/engine/reconciler";
import { resolvePayrollMonthCalendar } from "@/features/payroll/engine/calendar";
import {
  listOrgPayrollDirectory,
  loadEmployeePayrollInput,
} from "@/features/payroll/server/payroll-data-loader";

function createMockDb(tableHandlers: Record<string, (state: any) => any>) {
  return {
    from(table: string) {
      const state: any = { table, filters: [], orders: [] };
      const builder: any = {
        select(cols: string) {
          state.select = cols;
          return builder;
        },
        eq(col: string, val: any) {
          state.filters.push({ op: "eq", col, val });
          return builder;
        },
        in(col: string, val: any) {
          state.filters.push({ op: "in", col, val });
          return builder;
        },
        gte(col: string, val: any) {
          state.filters.push({ op: "gte", col, val });
          return builder;
        },
        lte(col: string, val: any) {
          state.filters.push({ op: "lte", col, val });
          return builder;
        },
        order(col: string, opts?: any) {
          state.orders.push({ col, opts });
          return builder;
        },
        limit(n: number) {
          state.limit = n;
          return builder;
        },
        maybeSingle() {
          state.single = true;
          const handler = tableHandlers[table];
          return Promise.resolve(handler ? handler(state) : { data: null, error: null });
        },
        then(resolve: any, reject: any) {
          const handler = tableHandlers[table];
          return Promise.resolve(handler ? handler(state) : { data: [], error: null }).then(
            resolve,
            reject
          );
        },
      };
      return builder;
    },
  };
}

describe("Payroll & Retention Credits Batch 1 audit fixes", () => {
  it("H12: isInternForRetentionCredits uses employment_category and whole-word /\\bintern\\b/i", () => {
    expect(
      isInternForRetentionCredits({
        employment_category: "full_time",
        designation: "Internal Audit Lead",
      })
    ).toBe(false);
    expect(
      isInternForRetentionCredits({
        employment_category: "full_time",
        designation: "International Relations Manager",
      })
    ).toBe(false);
    expect(
      isInternForRetentionCredits({
        employment_category: "intern",
        designation: "Software Engineer",
      })
    ).toBe(true);
    expect(
      isInternForRetentionCredits({
        employment_category: "full_time",
        designation: "Tech Intern",
      })
    ).toBe(true);
  });

  it("H13: extractPayableSalaryFromPayrollRun reads proratedBaseSalary & lopAmount, excluding KPI bonus", () => {
    const res = extractPayableSalaryFromPayrollRun({
      gross_pay: 8000,
      net_pay: 8000,
      calculation_breakdown: {
        monthlySalary: 5000,
        proratedBaseSalary: 5000,
        lopAmount: 0,
        kpiIncentive: {
          enabled: true,
          applied: true,
          incentiveAmount: 3000,
        },
      },
    });
    expect(res.baseSalary).toBe(5000);
    expect(res.payableSalary).toBe(5000);
    expect(res.lopAmount).toBe(0);
  });

  it("H14: getRetentionCreditsOverview includes inactive employees with retention ledger/account records", async () => {
    const db = createMockDb({
      employees: () => ({
        data: [
          {
            id: "emp-exited",
            full_name: "Exited Employee",
            email: "exited@example.com",
            status: "inactive",
            employment_category: "full_time",
          },
          {
            id: "emp-inactive-empty",
            full_name: "Inactive No Retention",
            email: "none@example.com",
            status: "inactive",
            employment_category: "full_time",
          },
        ],
        error: null,
      }),
      employee_retention_ledger: () => ({
        data: [
          {
            id: "led-1",
            organization_id: "org-1",
            employee_id: "emp-exited",
            payroll_month: "2026-10",
            payroll_run_id: "run-1",
            run_version: 1,
            entry_type: "ACCRUAL",
            basis_amount: 20000,
            rate: 10,
            amount: 2000,
            policy_version: "2026.3.0",
            reason: "10% accrual",
            created_at: "2026-11-01T00:00:00Z",
          },
        ],
        error: null,
      }),
      employee_retention_accounts: () => ({
        data: [
          {
            id: "acc-1",
            organization_id: "org-1",
            employee_id: "emp-exited",
            notice_period_months: 2,
            notice_start_date: "2026-10-01",
            relieving_date: "2026-12-01",
            kt_completed: true,
            status: "READY_FOR_PAYOUT",
          },
        ],
        error: null,
      }),
      payroll_runs: () => ({ data: [], error: null }),
    });

    const overview = await getRetentionCreditsOverview({
      db,
      organizationId: "org-1",
      monthKey: "2026-11",
      isAdmin: true,
    });

    expect(overview.employees.map((e) => e.employeeId)).toEqual(["emp-exited"]);
    expect(overview.employees[0].heldBalance).toBe(2000);
  });

  it("H5: calculateEmployeePayroll blocks future periods with FUTURE_PERIOD_BLOCKED and zero pay", () => {
    const result = calculateEmployeePayroll({
      monthKey: "2027-02",
      asOfDate: "2026-12-18",
      employee: {
        id: "emp-1",
        full_name: "Future Check",
        joined_on: "2026-01-01",
      },
      salaryProfile: {
        id: "prof-1",
        employee_id: "emp-1",
        monthly_salary: 30000,
      },
      attendanceDays: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
    });

    expect(result.calendar.isFuturePeriod).toBe(true);
    expect(result.hasBlockingExceptions).toBe(true);
    expect(result.exceptions.some((e) => e.code === "FUTURE_PERIOD_BLOCKED")).toBe(true);
    expect(result.grossPay).toBe(0);
    expect(result.netPay).toBe(0);
  });

  it("M21: reconciler preserves 0.5 fraction for half-day work on a weekly off", () => {
    const calendar = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      asOfDate: "2026-12-01",
      employee: { id: "emp-1", full_name: "Half Day Sun", joined_on: "2026-01-01" },
      holidays: [],
    });

    const rec = reconcilePayrollAttendanceAndLeaves({
      calendar,
      attendanceDays: [
        {
          id: "att-sun",
          work_date: "2026-11-01", // Sunday
          status: "half_day",
          total_minutes: 260,
        },
      ],
      leaveRequests: [],
      leaveBalances: [],
    });

    const sunDay = rec.dailyReconciliations.find((d) => d.date === "2026-11-01");
    expect(sunDay?.attendanceStatus).toBe("weekly_off_worked");
    expect(sunDay?.workedFraction).toBe(0.5);
    expect(rec.weeklyOffWorkedDays).toBe(0.5);
  });

  it("H9 & M22: loadEmployeePayrollInput maps exit_date and does not hardcode resolved_status on regularizations", async () => {
    const db = createMockDb({
      employees: () => ({
        data: {
          id: "emp-1",
          full_name: "Leaver Emp",
          email: "leaver@example.com",
          joined_on: "2026-01-01",
          exit_date: "2026-11-15",
          status: "active",
          timezone: "Asia/Kolkata",
        },
        error: null,
      }),
      payroll_settings: () => ({ data: null, error: null }),
      payroll_profiles: () => ({
        data: { id: "prof-1", employee_id: "emp-1", monthly_salary: 20000 },
        error: null,
      }),
      onboarding_profiles: () => ({ data: null, error: null }),
      attendance_days: () => ({ data: [], error: null }),
      regularization_requests: () => ({
        data: [
          {
            id: "reg-1",
            work_date: "2026-11-05",
            status: "approved",
            requested_in: "2026-11-05T09:00:00Z",
            requested_out: "2026-11-05T13:00:00Z",
          },
        ],
        error: null,
      }),
      attendance_sessions: () => ({ data: [], error: null }),
      leave_requests: () => ({ data: [], error: null }),
      leave_balances: () => ({ data: [], error: null }),
      holidays: () => ({ data: [], error: null }),
      company_days_off: () => ({ data: [], error: null }),
    });

    const loaded = await loadEmployeePayrollInput({
      db,
      organizationId: "org-1",
      employeeId: "emp-1",
      monthKey: "2026-11",
    });

    expect(loaded.input.employee.exit_date).toBe("2026-11-15");
    expect(loaded.input.regularizations?.[0].resolved_status).toBeUndefined();
    expect(loaded.input.regularizations?.[0].requested_minutes).toBe(240);
  });

  it("H10: loadEmployeePayrollInput surfaces non-missing-table Supabase query errors", async () => {
    const db = createMockDb({
      employees: () => ({
        data: {
          id: "emp-1",
          full_name: "Emp",
          email: "emp@example.com",
          joined_on: "2026-01-01",
          status: "active",
          timezone: "Asia/Kolkata",
        },
        error: null,
      }),
      payroll_settings: () => ({ data: null, error: null }),
      payroll_profiles: () => ({
        data: { id: "prof-1", employee_id: "emp-1", monthly_salary: 20000 },
        error: null,
      }),
      onboarding_profiles: () => ({ data: null, error: null }),
      attendance_days: () => ({ data: [], error: null }),
      regularization_requests: () => ({ data: [], error: null }),
      attendance_sessions: () => ({ data: [], error: null }),
      leave_requests: () => ({ data: null, error: { message: "permission denied", code: "42501" } }),
      leave_balances: () => ({ data: [], error: null }),
      holidays: () => ({ data: [], error: null }),
      company_days_off: () => ({ data: [], error: null }),
    });

    await expect(
      loadEmployeePayrollInput({
        db,
        organizationId: "org-1",
        employeeId: "emp-1",
        monthKey: "2026-11",
      })
    ).rejects.toThrow(/Failed to load leave_requests/i);
  });

  it("L2: listOrgPayrollDirectory accepts PAYOUT_PENDING runs for fallback salary", async () => {
    const db = createMockDb({
      employees: () => ({
        data: [
          {
            id: "emp-1",
            full_name: "Pending Payout Emp",
            email: "emp@example.com",
            joined_on: "2026-01-01",
            status: "active",
          },
        ],
        error: null,
      }),
      payroll_profiles: () => ({ data: [], error: null }),
      onboarding_profiles: () => ({ data: [], error: null }),
      payroll_runs: () => ({
        data: [
          {
            employee_id: "emp-1",
            status: "PAYOUT_PENDING",
            calculation_breakdown: { monthlySalary: 22000 },
            payroll_month: "2026-11",
            run_version: 1,
            updated_at: "2026-11-30T10:00:00Z",
          },
        ],
        error: null,
      }),
      audit_logs: () => ({ data: [], error: null }),
    });

    const dir = await listOrgPayrollDirectory(db, "org-1");
    expect(dir.employees[0].profile.monthlySalary).toBe(22000);
  });
});
