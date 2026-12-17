import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  calculateEmployeePayroll,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine";
import { formatPayrollCalculationFormula } from "@/features/payroll/mock-data";
import { PayrollRunsTab } from "@/features/payroll/components/payroll-runs-tab";
import {
  buildPayrollMonthOverview,
  loadActivePayrollPolicy,
  resolveEmployeeJoinedOn,
  summarizePayrollOverviewRow,
} from "@/features/payroll/server/payroll-data-loader";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";

function createMockOverviewDb(seed: {
  employees: any[];
  payroll_profiles: any[];
  payroll_runs?: any[];
  payroll_policies?: any[];
  holidays?: any[];
  attendance_days?: any[];
}) {
  const tables: Record<string, any[]> = {
    employees: seed.employees,
    payroll_profiles: seed.payroll_profiles,
    payroll_runs: seed.payroll_runs || [],
    payroll_policies: seed.payroll_policies || [],
    holidays: seed.holidays || [],
    attendance_days: seed.attendance_days || [],
    onboarding_profiles: [],
    audit_logs: [],
    regularization_requests: [],
    leave_requests: [],
    leave_balances: [],
    company_days_off: [],
  };

  function makeBuilder(tableName: string) {
    const filters: Array<(row: any) => boolean> = [];
    let limitCount: number | null = null;
    const exec = () => {
      let rows = [...(tables[tableName] || [])].filter((r) => filters.every((f) => f(r)));
      if (limitCount !== null) rows = rows.slice(0, limitCount);
      return rows;
    };
    const builder: any = {
      select() {
        return builder;
      },
      eq(c: string, v: any) {
        filters.push((r) => r[c] === v);
        return builder;
      },
      in(c: string, vs: any[]) {
        filters.push((r) => vs.includes(r[c]));
        return builder;
      },
      gte(c: string, v: any) {
        filters.push((r) => String(r[c] || "") >= String(v));
        return builder;
      },
      lte(c: string, v: any) {
        filters.push((r) => String(r[c] || "") <= String(v));
        return builder;
      },
      order() {
        return builder;
      },
      limit(n: number) {
        limitCount = n;
        return builder;
      },
      async maybeSingle() {
        return { data: exec()[0] || null, error: null };
      },
      then(resolve: any) {
        return Promise.resolve({ data: exec(), error: null }).then(resolve);
      },
    };
    return builder;
  }

  return {
    from: (tableName: string) => makeBuilder(tableName),
  };
}

describe("Payroll 7 critical fixes", () => {
  it("1. Pays full ₹5,000 (not ₹4,833) for Nov 2 joiner with 23/23d worked and Sunday+holiday overlap", () => {
    const holidays = [
      { id: "h1", date: "2026-11-07", name: "Holiday 1", is_active: true, is_paid: true },
      { id: "h2", date: "2026-11-08", name: "Sunday Holiday Overlap", is_active: true, is_paid: true },
      { id: "h3", date: "2026-11-09", name: "Holiday 2", is_active: true, is_paid: true },
    ];
    const emp = { id: "emp-james", full_name: "James Aathithyan", joined_on: "2026-11-02" };
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: emp,
      holidays,
      asOfDate: "2026-12-08",
    });

    // Nov 8 is Sunday + Holiday: deduplicated once, so 23 scheduled working days and 23 eligible working days
    expect(cal.scheduledWorkingDays).toBe(23);
    expect(cal.eligibleWorkingDays).toBe(23);

    const attendance = cal.scheduledWorkingDates.map((d, i) => ({
      id: `a-${i}`,
      work_date: d,
      status: "present",
      total_minutes: 480,
    }));

    const resDefault = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: emp,
      salaryProfile: { id: "p-j", employee_id: "emp-james", monthly_salary: 5000 },
      attendanceDays: attendance,
      leaveRequests: [],
      leaveBalances: [],
      holidays,
      asOfDate: "2026-12-08",
    });
    expect(resDefault.netPay).toBe(5000);
    expect(resDefault.grossPay).toBe(5000);

    // Even under legacy 30_days policy, joining on first working day Nov 2 pays full ₹5,000
    const res30 = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: emp,
      salaryProfile: { id: "p-j", employee_id: "emp-james", monthly_salary: 5000 },
      attendanceDays: attendance,
      leaveRequests: [],
      leaveBalances: [],
      holidays,
      policy: { divisorMode: "30_days" },
      asOfDate: "2026-12-08",
    });
    expect(res30.netPay).toBe(5000);
  });

  it("2. Formula explanation text reconciles cleanly with computed Net Pay without contradictory math", () => {
    const formula30 = formatPayrollCalculationFormula({
      monthlySalary: 5000,
      divisorMode: "30_days",
      divisorDays: 30,
      dailyRate: 166.67,
      payableWorkingDays: 23,
      scheduledWorkingDays: 23,
      eligibleWorkingDays: 23,
      netPay: 5000,
    });
    expect(formula30).not.toContain("× 23 payable days");
    expect(formula30).toContain("= ₹5,000");

    const formulaMid = formatPayrollCalculationFormula({
      monthlySalary: 25000,
      divisorMode: "scheduled_working_days",
      divisorDays: 25,
      dailyRate: 1000,
      payableWorkingDays: 11,
      scheduledWorkingDays: 25,
      eligibleWorkingDays: 11,
      netPay: 11000,
    });
    expect(formulaMid).toContain("11/25 eligible days = ₹11,000");
  });

  it("3. Marks ₹0 Net Pay on non-finalized row as Blocked (never Ready) and disables Approve", () => {
    const emp: DirectoryPayrollEmployee = {
      employeeId: "emp-mahesh",
      fullName: "Mahesh waran",
      email: "mahesh@zenxea.com",
      department: "Engineering",
      designation: "Engineer",
      joinedOn: "2026-11-01",
      status: "active",
      profile: {
        id: "p-m",
        monthlySalary: 15000,
        paymentMethod: "upi",
        upiId: "m@upi",
        upiIdMasked: "m@upi",
        bankName: "",
        accountHolder: "Mahesh",
        maskedAccount: "",
        ifsc: "",
        updatedAt: "2026-12-01",
      },
    };

    const row = summarizePayrollOverviewRow({
      employee: emp,
      monthKey: "2026-11",
      run: {
        id: "run-zero",
        status: "DRAFT",
        has_blocking_exceptions: false,
        exceptions: [],
        net_pay: 0,
        payable_working_days: 0,
        unpaid_days: 23,
      },
    });

    expect(row.status).toBe("Blocked");
    expect(row.primaryIssue).toBe("Zero net pay — review required");
    expect(row.needsReview).toBe(true);
    expect(row.issueCount).toBe(1);
  });

  it("4. Resolves start date accurately and excludes pre-join dates from missing attendance errors", () => {
    expect(
      resolveEmployeeJoinedOn(
        { id: "e1", joined_on: null, created_at: "2026-11-15T10:00:00Z" },
        { joining_date: "2026-11-10" }
      )
    ).toBe("2026-11-10");

    const akash = { id: "emp-akash", full_name: "Akash Kumar", joined_on: "2026-11-10" };
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: akash,
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const calc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: akash,
      salaryProfile: { id: "p-ak", employee_id: "emp-akash", monthly_salary: 15000 },
      attendanceDays: cal.eligibleWorkingDates.map((d, i) => ({
        id: `ak-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    expect(calc.hasBlockingExceptions).toBe(false);
    expect(calc.exceptions).toHaveLength(0);
    expect(calc.unpaidDays).toBe(0);
    expect(calc.unresolvedDays).toBe(0);
  });

  it("5 & 6. Normalizes legacy 30_days policy, refreshes stale drafts to consistent denominators, and preserves PAID runs", async () => {
    const holidays = [
      { id: "h1", organization_id: "org-1", date: "2026-11-07", name: "H1", is_active: true },
      { id: "h2", organization_id: "org-1", date: "2026-11-09", name: "H2", is_active: true },
    ];
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "e1", full_name: "Emp 1", joined_on: "2026-11-01" },
      holidays: holidays.map((h) => ({ ...h, is_paid: true })),
    });
    expect(novCal.scheduledWorkingDays).toBe(23);

    const db = createMockOverviewDb({
      employees: [
        { id: "emp-draft", organization_id: "org-1", full_name: "Draft Emp", email: "d@z.com", joined_on: "2026-11-01", status: "active" },
        { id: "emp-paid", organization_id: "org-1", full_name: "KPI Tasks Test Employee", email: "p@z.com", joined_on: "2026-11-01", status: "active" },
      ],
      payroll_profiles: [
        { id: "pp1", organization_id: "org-1", employee_id: "emp-draft", monthly_salary: 23000, payment_method: "upi", upi_id: "d@upi" },
        { id: "pp2", organization_id: "org-1", employee_id: "emp-paid", monthly_salary: 35000, payment_method: "upi", upi_id: "p@upi" },
      ],
      payroll_policies: [
        {
          organization_id: "org-1",
          policy_version: "2026.1.0",
          divisor_mode: "30_days",
          is_active: true,
          effective_from: "2026-01-01",
        },
      ],
      holidays,
      attendance_days: novCal.scheduledWorkingDates.flatMap((d, i) => [
        { id: `ad-${i}`, organization_id: "org-1", employee_id: "emp-draft", work_date: d, status: "present", total_minutes: 480 },
        { id: `ap-${i}`, organization_id: "org-1", employee_id: "emp-paid", work_date: d, status: "present", total_minutes: 480 },
      ]),
      payroll_runs: [
        {
          id: "run-draft-stale",
          organization_id: "org-1",
          employee_id: "emp-draft",
          payroll_month: "2026-11",
          run_version: 1,
          status: "DRAFT",
          net_pay: 19000,
          payable_working_days: 20,
          calculation_breakdown: {
            divisorMode: "30_days",
            monthlySalary: 23000,
            calendar: { scheduledWorkingDays: 25 },
          },
        },
        {
          id: "run-paid-locked",
          organization_id: "org-1",
          employee_id: "emp-paid",
          payroll_month: "2026-11",
          run_version: 1,
          status: "PAID",
          net_pay: 32813,
          payable_working_days: 23,
          calculation_breakdown: {
            divisorMode: "24_days",
            monthlySalary: 35000,
            calendar: { scheduledWorkingDays: 25 },
          },
        },
      ],
    });

    const policy = await loadActivePayrollPolicy(db, "org-1");
    expect(policy.divisorMode).toBe("scheduled_working_days");

    const overview = await buildPayrollMonthOverview({
      db,
      organizationId: "org-1",
      monthKey: "2026-11",
    });

    const draftRow = overview.rows.find((r) => r.employeeId === "emp-draft");
    expect(draftRow).toMatchObject({
      scheduledDays: 23,
      payableDays: 23,
      netPay: 23000,
    });

    const paidRow = overview.rows.find((r) => r.employeeId === "emp-paid");
    expect(paidRow).toMatchObject({
      status: "Paid",
      netPay: 32813,
    });
  });

  it("7. Renders Payable / Sched header and Eligible days sublabel for mid-month joiners in Month Overview", () => {
    const emp: DirectoryPayrollEmployee = {
      employeeId: "emp-mid",
      fullName: "Akash Kumar",
      email: "akash@zenxea.com",
      department: "Engineering",
      designation: "Engineer",
      joinedOn: "2026-11-16",
      status: "active",
      profile: {
        id: "p-ak",
        monthlySalary: 25000,
        paymentMethod: "upi",
        upiId: "a@upi",
        upiIdMasked: "a@upi",
        bankName: "",
        accountHolder: "Akash",
        maskedAccount: "",
        ifsc: "",
        updatedAt: "2026-11-16",
      },
    };
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-mid", full_name: "Akash Kumar", joined_on: "2026-11-16" },
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const calc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-mid", full_name: "Akash Kumar", joined_on: "2026-11-16" },
      salaryProfile: { id: "p-ak", employee_id: "emp-mid", monthly_salary: 25000 },
      attendanceDays: cal.eligibleWorkingDates.map((d, i) => ({
        id: `a-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    const html = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee: emp,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: calc,
        initialOverviewRows: [
          {
            employeeId: "emp-mid",
            fullName: "Akash Kumar",
            department: "Engineering",
            designation: "Engineer",
            status: "Draft",
            issueCount: 0,
            primaryIssue: "Ready",
            payableDays: cal.eligibleWorkingDays,
            scheduledDays: cal.scheduledWorkingDays,
            eligibleDays: cal.eligibleWorkingDays,
            netPay: calc.netPay,
            unresolvedDays: 0,
            unpaidDays: 0,
            needsReview: false,
          },
        ],
      })
    );

    expect(html).toContain("Payable / Sched");
    expect(html).toContain(`Eligible: ${cal.eligibleWorkingDays}d`);
  });

  it("8. Handles Mahesh waran Dec 2026 mixed present, absent, weekend (2026-12-12), and missing (2026-12-14) days without dropping netPay to ₹0", async () => {
    const maheshEmp = {
      id: "b3699b5f-6f5c-4a4c-9304-aba4cb505800",
      full_name: "Mahesh waran",
      joined_on: "2026-11-02",
      expected_office_days: [1, 2, 3, 4, 5], // Mon-Fri (Sat 2026-12-12 & Sun 2026-12-06/13 off)
    };

    const attendanceDays = [
      // Present Dec 1..4, 7
      { id: "m1", work_date: "2026-12-01", status: "present", total_minutes: 480 },
      { id: "m2", work_date: "2026-12-02", status: "present", total_minutes: 480 },
      { id: "m3", work_date: "2026-12-03", status: "present", total_minutes: 480 },
      { id: "m4", work_date: "2026-12-04", status: "present", total_minutes: 480 },
      { id: "m5", work_date: "2026-12-07", status: "present", total_minutes: 480 },
      // Weekends Dec 5, 6, 12, 13
      { id: "w1", work_date: "2026-12-05", status: "weekend", total_minutes: 0 },
      { id: "w2", work_date: "2026-12-06", status: "weekend", total_minutes: 0 },
      { id: "w3", work_date: "2026-12-12", status: "weekend", total_minutes: 0 },
      { id: "w4", work_date: "2026-12-13", status: "weekend", total_minutes: 0 },
      // Absent Dec 8..11 (4 days)
      { id: "a1", work_date: "2026-12-08", status: "absent", total_minutes: 0 },
      { id: "a2", work_date: "2026-12-09", status: "absent", total_minutes: 0 },
      { id: "a3", work_date: "2026-12-10", status: "absent", total_minutes: 0 },
      { id: "a4", work_date: "2026-12-11", status: "absent", total_minutes: 0 },
      // 2026-12-14 is unrecorded/missing
    ];

    const calc = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: maheshEmp,
      salaryProfile: {
        id: "p-mahesh",
        employee_id: maheshEmp.id,
        monthly_salary: 12500,
      },
      attendanceDays,
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-14",
    });

    // Saturday 2026-12-12 is a weekend, never flagged as missing attendance or unpaid LOP
    expect(calc.exceptions.some((e) => e.date === "2026-12-12")).toBe(false);
    expect(calc.unpaidDays).toBe(4);
    expect(calc.unresolvedDays).toBe(1);
    expect(calc.netPay).toBeGreaterThan(0);

    // Even when a stale NEEDS_REVIEW draft with net_pay: 0 exists, buildPayrollMonthOverview recomputes it live
    const db = createMockOverviewDb({
      employees: [
        {
          id: maheshEmp.id,
          organization_id: "org-1",
          full_name: "Mahesh waran",
          email: "mahesh@zenxea.com",
          joined_on: "2026-11-02",
          status: "active",
          expected_office_days: [1, 2, 3, 4, 5],
        },
      ],
      payroll_profiles: [
        {
          id: "p-mahesh",
          organization_id: "org-1",
          employee_id: maheshEmp.id,
          monthly_salary: 12500,
          payment_method: "upi",
          upi_id: "mahesh@upi",
        },
      ],
      attendance_days: attendanceDays.map((a) => ({
        ...a,
        organization_id: "org-1",
        employee_id: maheshEmp.id,
      })),
      payroll_runs: [
        {
          id: "run-stale-zero",
          organization_id: "org-1",
          employee_id: maheshEmp.id,
          payroll_month: "2026-12",
          run_version: 1,
          status: "NEEDS_REVIEW",
          has_blocking_exceptions: true,
          net_pay: 0,
          payable_working_days: 0,
          unpaid_days: 23,
          calculation_breakdown: {
            divisorMode: "scheduled_working_days",
            monthlySalary: 12500,
            netPay: 0,
            calendar: { scheduledWorkingDays: 23 },
          },
        },
      ],
    });

    const overview = await buildPayrollMonthOverview({
      db,
      organizationId: "org-1",
      monthKey: "2026-12",
    });

    const maheshRow = overview.rows.find((r) => r.employeeId === maheshEmp.id);
    expect(maheshRow).toBeDefined();
    expect(maheshRow!.netPay).toBeGreaterThan(0);
    expect(maheshRow!.unpaidDays).toBe(4);
  });

  it("10. Treats Saturday with status === 'present' (2026-12-05) as worked/present while keeping non-worked Saturday (2026-12-12) as weekend", () => {
    const emp = {
      id: "emp-sat-work",
      full_name: "Sat Worker",
      joined_on: "2026-12-01",
    };
    const calc = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: emp,
      salaryProfile: { id: "p-sat", employee_id: emp.id, monthly_salary: 27000 },
      attendanceDays: [
        { id: "s1", work_date: "2026-12-05", status: "present", total_minutes: 480 },
        { id: "s2", work_date: "2026-12-12", status: "weekend", total_minutes: 0 },
      ],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-14",
    });

    const sat5 = calc.dailyReconciliations.find((d) => d.date === "2026-12-05");
    const sat12 = calc.dailyReconciliations.find((d) => d.date === "2026-12-12");

    expect(sat5?.attendanceStatus).toBe("present");
    expect(sat5?.workedFraction).toBe(1);
    expect(sat12?.attendanceStatus).toBe("weekend");
    expect(sat12?.unpaidFraction).toBe(0);
    expect(calc.actualWorkedDays).toBe(1);
    expect(calc.unpaidDays).toBe(0);
  });

  it("9. Syncs Month Overview with live ₹11,957 calculation for Nov 2026 Mahesh waran even when a stale NEEDS_REVIEW draft has net_pay: 0", async () => {
    const holidays = [
      { id: "h1", organization_id: "org-1", date: "2026-11-07", name: "H1", is_active: true, is_paid: true },
      { id: "h2", organization_id: "org-1", date: "2026-11-09", name: "H2", is_active: true, is_paid: true },
    ];
    const maheshEmp = {
      id: "b3699b5f-6f5c-4a4c-9304-aba4cb505800",
      full_name: "Mahesh waran",
      joined_on: "2026-11-03", // 22d eligible of 23d scheduled
    };
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: maheshEmp,
      holidays,
      asOfDate: "2026-12-14",
    });
    expect(novCal.scheduledWorkingDays).toBe(23);
    expect(novCal.eligibleWorkingDays).toBe(22);

    const attendanceDays = novCal.eligibleWorkingDates.map((d, i) => ({
      id: `m-nov-${i}`,
      organization_id: "org-1",
      employee_id: maheshEmp.id,
      work_date: d,
      status: "present",
      total_minutes: 480,
    }));

    const liveCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: maheshEmp,
      salaryProfile: {
        id: "p-mahesh",
        employee_id: maheshEmp.id,
        monthly_salary: 12500,
      },
      attendanceDays,
      leaveRequests: [],
      leaveBalances: [],
      holidays,
      asOfDate: "2026-12-14",
    });
    expect(liveCalc.netPay).toBe(11957);
    expect(liveCalc.hasBlockingExceptions).toBe(false);

    const db = createMockOverviewDb({
      employees: [
        {
          id: maheshEmp.id,
          organization_id: "org-1",
          full_name: "Mahesh waran",
          email: "mahesh@zenxea.com",
          joined_on: "2026-11-03",
          status: "active",
        },
      ],
      payroll_profiles: [
        {
          id: "p-mahesh",
          organization_id: "org-1",
          employee_id: maheshEmp.id,
          monthly_salary: 12500,
          payment_method: "upi",
          upi_id: "mahesh@upi",
        },
      ],
      holidays,
      attendance_days: attendanceDays,
      payroll_runs: [
        {
          id: "run-nov-stale-zero",
          organization_id: "org-1",
          employee_id: maheshEmp.id,
          payroll_month: "2026-11",
          run_version: 1,
          status: "NEEDS_REVIEW",
          has_blocking_exceptions: true,
          net_pay: 0,
          payable_working_days: 0,
          unpaid_days: 22,
          calculation_breakdown: {
            divisorMode: "scheduled_working_days",
            monthlySalary: 12500,
            netPay: 0,
            calendar: { scheduledWorkingDays: 23, eligibleWindowStart: "2026-11-03" },
          },
        },
      ],
    });

    const overview = await buildPayrollMonthOverview({
      db,
      organizationId: "org-1",
      monthKey: "2026-11",
    });

    const row = overview.rows.find((r) => r.employeeId === maheshEmp.id);
    expect(row).toMatchObject({
      status: "Draft",
      primaryIssue: "Ready",
      issueCount: 0,
      payableDays: 22,
      scheduledDays: 23,
      eligibleDays: 22,
      netPay: 11957,
      needsReview: false,
    });
  });

  it("11. Applies mid-month proration ONLY in the joining month (2026-11) and evaluates subsequent months (2026-12) from the 1st even if effective_from was edited on 2026-12-14", () => {
    const holidays = [
      { id: "h1", date: "2026-11-07", name: "H1", is_active: true, is_paid: true },
      { id: "h2", date: "2026-11-09", name: "H2", is_active: true, is_paid: true },
    ];
    const emp = {
      id: "emp-prorate-join",
      full_name: "Mahesh waran",
      joined_on: "2026-11-03",
    };

    // a) Joining month (2026-11): prorated from 2026-11-03 (22/23 eligible days = ₹11,957 on ₹12,500)
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: emp,
      holidays,
      asOfDate: "2026-12-14",
    });
    expect(novCal.eligibleWindowStart).toBe("2026-11-03");
    expect(novCal.eligibleWorkingDays).toBe(22);
    expect(novCal.scheduledWorkingDays).toBe(23);

    const novCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: emp,
      salaryProfile: {
        id: "p-join",
        employee_id: emp.id,
        monthly_salary: 12500,
        effective_from: "2026-12-14",
      },
      attendanceDays: novCal.eligibleWorkingDates.map((d, i) => ({
        id: `n-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
      asOfDate: "2026-12-14",
    });
    expect(novCalc.netPay).toBe(11957);

    // b) Following month (2026-12): evaluated from 2026-12-01 (27 scheduled working days),
    // even when payroll_profiles.effective_from is 2026-12-14
    const decCal = resolvePayrollMonthCalendar({
      monthKey: "2026-12",
      employee: emp,
      holidays: [],
      asOfDate: "2026-12-31",
    });
    expect(decCal.eligibleWindowStart).toBe("2026-12-01");
    expect(decCal.scheduledWorkingDays).toBe(27);
    expect(decCal.eligibleWorkingDays).toBe(27);

    const decCalc = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: emp,
      salaryProfile: {
        id: "p-join",
        employee_id: emp.id,
        monthly_salary: 12500,
        effective_from: "2026-12-14",
      },
      attendanceDays: decCal.scheduledWorkingDates.map((d, i) => ({
        id: `d-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-31",
    });
    expect(decCalc.calendar.eligibleWindowStart).toBe("2026-12-01");
    expect(decCalc.calendar.eligibleWorkingDays).toBe(27);
    expect(decCalc.netPay).toBe(12500);

    // resolveEmployeeJoinedOn never falls back to payroll_profiles.effective_from
    expect(
      resolveEmployeeJoinedOn(
        { id: "e-no-join", joined_on: null, created_at: "2026-11-03T09:00:00Z" },
        null
      )
    ).toBe("2026-11-03");
  });

  it("12. Computes accurate open-period EARNED SO FAR (10 of 27 days = ₹1,852) and reconciles formula for Dec 2026 with 10 worked + 2 LOP days on ₹5,000", () => {
    const decCal = resolvePayrollMonthCalendar({
      monthKey: "2026-12",
      employee: { id: "emp-riya-dec", full_name: "Riya", joined_on: "2026-11-25" },
      holidays: [],
      asOfDate: "2026-12-14",
    });
    expect(decCal.isOpenPeriod).toBe(true);
    expect(decCal.scheduledWorkingDays).toBe(27);
    expect(decCal.eligibleWorkingDays).toBe(27);

    const elapsedDates = decCal.scheduledWorkingDates.filter((d) => d <= "2026-12-14");
    expect(elapsedDates).toHaveLength(12);

    const calc = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: { id: "emp-riya-dec", full_name: "Riya", joined_on: "2026-11-25" },
      salaryProfile: { id: "p-riya-dec", employee_id: "emp-riya-dec", monthly_salary: 5000 },
      attendanceDays: [
        ...elapsedDates.slice(0, 10).map((d, i) => ({
          id: `rw-${i}`,
          work_date: d,
          status: "present",
          total_minutes: 480,
        })),
        ...elapsedDates.slice(10, 12).map((d, i) => ({
          id: `ra-${i}`,
          work_date: d,
          status: "absent",
          total_minutes: 0,
        })),
      ],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      policy: { divisorMode: "scheduled_working_days" },
      asOfDate: "2026-12-14",
    });

    expect(calc.actualWorkedDays).toBe(10);
    expect(calc.payableWorkingDays).toBe(10);
    expect(calc.unpaidDays).toBe(2);
    expect(calc.lopAmount).toBe(370);
    expect(calc.grossPay).toBe(2222);
    expect(calc.netPay).toBe(1852);

    const formula = formatPayrollCalculationFormula({
      monthlySalary: 5000,
      divisorMode: calc.divisorMode,
      divisorDays: calc.divisorDays,
      dailyRate: Math.round(calc.dailyRate),
      payableWorkingDays: calc.payableWorkingDays,
      scheduledWorkingDays: calc.calendar.scheduledWorkingDays,
      eligibleWorkingDays: calc.calendar.eligibleWorkingDays,
      isOpenPeriod: calc.calendar.isOpenPeriod,
      lopAmount: calc.lopAmount,
      netPay: calc.netPay,
    });
    expect(formula).toBe(
      "How this was calculated: ₹5,000 ÷ 27 = ₹185/day × 10 payable days = ₹1,852"
    );
  });

  it("13. Uses live calculation.netPay (2778) in Month Overview when a non-finalized draft has stale net_pay: 0 and stale 2026-12-12 exception", async () => {
    const decCal = resolvePayrollMonthCalendar({
      monthKey: "2026-12",
      employee: { id: "emp-live-2778", full_name: "Mahesh waran", joined_on: "2026-11-02" },
      holidays: [],
      asOfDate: "2026-12-14",
    });

    // 27 scheduled working days, monthlySalary = 12500 -> 6 present days => Math.round((12500 / 27) * 6) = 2778
    const elapsedDates = decCal.scheduledWorkingDates.filter((d) => d <= "2026-12-14");
    const present6 = elapsedDates.slice(0, 6).map((d, i) => ({
      id: `p6-${i}`,
      organization_id: "org-1",
      employee_id: "emp-live-2778",
      work_date: d,
      status: "present",
      total_minutes: 480,
    }));
    const absentRest = elapsedDates
      .slice(6)
      .filter((d) => d !== "2026-12-12")
      .map((d, i) => ({
        id: `a-${i}`,
        organization_id: "org-1",
        employee_id: "emp-live-2778",
        work_date: d,
        status: "absent",
        total_minutes: 0,
      }));

    const db = createMockOverviewDb({
      employees: [
        {
          id: "emp-live-2778",
          organization_id: "org-1",
          full_name: "Mahesh waran",
          email: "mahesh@zenxea.com",
          joined_on: "2026-11-02",
          status: "active",
        },
      ],
      payroll_profiles: [
        {
          id: "pp-live-2778",
          organization_id: "org-1",
          employee_id: "emp-live-2778",
          monthly_salary: 12500,
          payment_method: "upi",
          upi_id: "mahesh@upi",
        },
      ],
      payroll_policies: [
        {
          organization_id: "org-1",
          policy_version: "2026.3.0",
          divisor_mode: "scheduled_working_days",
          is_active: true,
          effective_from: "2026-01-01",
        },
      ],
      attendance_days: [
        ...present6,
        ...absentRest,
        {
          id: "sat-12",
          organization_id: "org-1",
          employee_id: "emp-live-2778",
          work_date: "2026-12-12",
          status: "weekend",
          total_minutes: 0,
        },
      ],
      payroll_runs: [
        {
          id: "run-stale-dec",
          organization_id: "org-1",
          employee_id: "emp-live-2778",
          payroll_month: "2026-12",
          run_version: 1,
          status: "NEEDS_REVIEW",
          has_blocking_exceptions: true,
          net_pay: 0,
          payable_working_days: 0,
          exceptions: [
            {
              code: "MISSING_ATTENDANCE",
              severity: "blocking",
              date: "2026-12-12",
              message: "Missing attendance record on scheduled working day 2026-12-12.",
              sourceIds: ["2026-12-12"],
            },
          ],
          calculation_breakdown: {
            divisorMode: "scheduled_working_days",
            monthlySalary: 12500,
            netPay: 0,
            calendar: { scheduledWorkingDays: 27 },
          },
        },
      ],
    });

    const overview = await buildPayrollMonthOverview({
      db,
      organizationId: "org-1",
      monthKey: "2026-12",
    });

    const row = overview.rows.find((r) => r.employeeId === "emp-live-2778");
    expect(row).toBeDefined();
    expect(row!.netPay).toBe(2778);
    expect(row!.payableDays).toBe(6);
    expect(row!.scheduledDays).toBe(27);
    expect(row!.primaryIssue).not.toContain("2026-12-12");
  });

  it("13. Does not mark positive recalculated run as Blocked with ₹0 and ignores pre-join/holiday/timestamped attendance false MISSING_ATTENDANCE", () => {
    const mahesh: DirectoryPayrollEmployee = {
      employeeId: "emp-mahesh-pos",
      fullName: "Mahesh waran",
      email: "mahesh@example.com",
      department: "Marketing",
      designation: "Specialist",
      joinedOn: "2026-11-03",
      status: "active",
      profile: {
        id: "prof-mahesh",
        monthlySalary: 12500,
        paymentMethod: "net_banking",
        netBankingRail: "IMPS",
        upiId: "",
        upiIdMasked: "",
        bankName: "",
        accountHolder: "",
        maskedAccount: "",
        ifsc: "",
        updatedAt: "2026-12-16",
      },
    };

    // Positive net_pay on run (even if calculation omitted & stale MISSING_SALARY_PROFILE existed) never triggers zeroNetPayBlocker
    const overviewRow = summarizePayrollOverviewRow({
      employee: mahesh,
      monthKey: "2026-11",
      run: {
        id: "run-mahesh-nov",
        status: "DRAFT",
        net_pay: 11957,
        payable_working_days: 22,
        unpaid_days: 0,
        has_blocking_exceptions: false,
        exceptions: [
          {
            code: "MISSING_SALARY_PROFILE",
            severity: "blocking",
            message: "Stale missing salary",
          },
        ],
      },
    });
    expect(overviewRow.status).toBe("Draft");
    expect(overviewRow.netPay).toBe(11957);
    expect(overviewRow.primaryIssue).toBe("Ready");
    expect(overviewRow.needsReview).toBe(false);

    // Pre-join month (2026-10) with eligibleWorkingDays === 0 does not trigger Zero net pay blocker
    const preJoinCal = resolvePayrollMonthCalendar({
      monthKey: "2026-10",
      employee: { id: "emp-akash", full_name: "Akash Kumar", joined_on: "2026-11-03" },
      holidays: [],
      asOfDate: "2026-12-16",
    });
    const preJoinCalc = calculateEmployeePayroll({
      monthKey: "2026-10",
      employee: { id: "emp-akash", full_name: "Akash Kumar", joined_on: "2026-11-03" },
      salaryProfile: { id: "p-akash", employee_id: "emp-akash", monthly_salary: 10000, earnings: [], fixed_deductions: [] },
      attendanceDays: [],
      regularizations: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-16",
    });
    expect(preJoinCal.eligibleWorkingDays).toBe(0);
    const octRow = summarizePayrollOverviewRow({
      employee: { ...mahesh, employeeId: "emp-akash", fullName: "Akash Kumar", joinedOn: "2026-11-03" },
      monthKey: "2026-10",
      calculation: preJoinCalc,
    });
    expect(octRow.primaryIssue).toBe("Ready");
    expect(octRow.status).toBe("Draft");

    // Akash Kumar joining 2026-11-03 with holiday + timestamped attendance_days has zero MISSING_ATTENDANCE
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-akash", full_name: "Akash Kumar", joined_on: "2026-11-03" },
      holidays: [{ id: "h-nov-9", date: "2026-11-09", name: "Holiday", is_active: true, is_paid: true }],
      asOfDate: "2026-12-16",
    });
    const novCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-akash", full_name: "Akash Kumar", joined_on: "2026-11-03" },
      salaryProfile: { id: "p-akash", employee_id: "emp-akash", monthly_salary: 10000, earnings: [], fixed_deductions: [] },
      attendanceDays: novCal.eligibleWorkingDates.map((d, idx) => ({
        work_date: idx === 0 ? `${d}T00:00:00.000Z` : d,
        status: idx < 4 ? "absent" : "present",
        total_minutes: idx < 4 ? 0 : 480,
      })),
      regularizations: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [{ id: "h-nov-9", date: "2026-11-09", name: "Holiday", is_active: true, is_paid: true }],
      asOfDate: "2026-12-16",
    });
    expect(novCalc.exceptions.filter((e) => e.code === "MISSING_ATTENDANCE")).toEqual([]);
  });
});
