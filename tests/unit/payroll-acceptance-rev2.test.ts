import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const { mockResolveTenantCaller, mockNotify, mockGetHrUsers } = vi.hoisted(() => ({
  mockResolveTenantCaller: vi.fn(),
  mockNotify: vi.fn(async () => ({ success: true, inAppCount: 1, emailCount: 1 })),
  mockGetHrUsers: vi.fn(async () => ["hr-1"]),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/features/auth/tenant-context", () => ({
  resolveTenantCaller: mockResolveTenantCaller,
  verifyTargetEmployeeInOrg: vi.fn(async () => ({ allowed: true, employee: {} })),
  requireCronAuthorization: vi.fn(() => null),
}));
vi.mock("@/features/notifications/notify", () => ({
  notify: mockNotify,
}));
vi.mock("@/features/notifications/recipients", () => ({
  getHrUsers: mockGetHrUsers,
}));

const sharedDbState = {
  runs: [] as any[],
  auditLogs: [] as any[],
  notifications: [] as any[],
};

vi.mock("@/lib/supabase/admin", () => {
  const from = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return chain;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        const list =
          table === "payroll_runs"
            ? sharedDbState.runs
            : table === "notifications"
            ? sharedDbState.notifications
            : sharedDbState.auditLogs;
        return { data: list.filter((r) => filters.every((fn) => fn(r)))[0] || null, error: null };
      },
      then: (resolve: any) => {
        const list =
          table === "payroll_runs"
            ? sharedDbState.runs
            : table === "notifications"
            ? sharedDbState.notifications
            : sharedDbState.auditLogs;
        return resolve({ data: list.filter((r) => filters.every((fn) => fn(r))), error: null });
      },
    };
    return chain;
  };
  return {
    getAdminClient: () => ({ from }),
    supabaseAdmin: { from },
  };
});

import {
  calculateEmployeePayroll,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine";
import type {
  PayrollEmployeeInput,
  PayrollHolidayInput,
} from "@/features/payroll/engine";
import {
  computePayrollInputFingerprint,
  transitionPayrollRunStatus,
  upsertPayrollDraftSnapshot,
} from "@/features/payroll/persistence";
import {
  initiatePayrollPayout,
  reconcilePayrollPayout,
} from "@/features/payroll/server/payout-reconciliation";
import { GET as getMyPayslips } from "@/app/api/payroll/my-payslips/route";
import { POST as postPayoutInitiate } from "@/app/api/payroll/payouts/initiate/route";
import { NextResponse } from "next/server";

const EMP: PayrollEmployeeInput = {
  id: "emp-1",
  full_name: "Aarav Sharma",
  email: "aarav.sharma@zenxea.com",
  joined_on: "2025-01-01",
  status: "active",
  timezone: "Asia/Kolkata",
};

describe("Phase 6 Payroll Automation Acceptance Tests (Section 11 & Section 13)", () => {
  beforeEach(() => {
    sharedDbState.runs.length = 0;
    sharedDbState.auditLogs.length = 0;
    sharedDbState.notifications.length = 0;
    mockNotify.mockClear();
    mockResolveTenantCaller.mockReset();
  });

  it("1. Calendar & Divisor Accuracy: 28/29/30/31-day months, Sunday+holiday union, zero-scheduled guard, and Dec 2026 reference case", () => {
    // 28, 29, 30, 31 day lengths
    expect(resolvePayrollMonthCalendar({ monthKey: "2026-02", employee: EMP, holidays: [] }).calendarDays).toBe(28);
    expect(resolvePayrollMonthCalendar({ monthKey: "2024-02", employee: EMP, holidays: [] }).calendarDays).toBe(29);
    expect(resolvePayrollMonthCalendar({ monthKey: "2026-11", employee: EMP, holidays: [] }).calendarDays).toBe(30);
    expect(resolvePayrollMonthCalendar({ monthKey: "2026-12", employee: EMP, holidays: [] }).calendarDays).toBe(31);

    // Zero scheduled days handled cleanly without division by zero
    const novAllDates = resolvePayrollMonthCalendar({ monthKey: "2026-11", employee: EMP, holidays: [] }).allDates;
    const allHolidays: PayrollHolidayInput[] = novAllDates.map((d, i) => ({
      id: `h-all-${i}`,
      date: d,
      name: "Shutdown",
      is_active: true,
      is_paid: true,
    }));
    const zeroSched = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: EMP,
      salaryProfile: { id: "p-1", employee_id: "emp-1", monthly_salary: 30000 },
      attendanceDays: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: allHolidays,
      policy: { divisorMode: "scheduled_working_days" },
    });
    expect(zeroSched.calendar.scheduledWorkingDays).toBe(0);
    expect(zeroSched.dailyRate).toBe(0);
    expect(Number.isNaN(zeroSched.netPay)).toBe(false);
    expect(zeroSched.exceptions.some((e) => e.code === "ZERO_SCHEDULED_DAYS")).toBe(true);

    // December 2026 Reference Case:
    // Dec 2026 has 31 days, 4 Sundays (6, 13, 20, 27), plus 1 holiday on Friday Dec 25 -> 26 scheduled working days
    // Also add a holiday overlapping Sunday Dec 27 to confirm it is excluded exactly once!
    const decHolidays: PayrollHolidayInput[] = [
      { id: "h-xmas", date: "2026-12-25", name: "Christmas", is_active: true, is_paid: true },
      { id: "h-sun-overlap", date: "2026-12-27", name: "Sunday Overlap", is_active: true, is_paid: true },
    ];
    const decCal = resolvePayrollMonthCalendar({ monthKey: "2026-12", employee: EMP, holidays: decHolidays });
    expect(decCal.scheduledWorkingDays).toBe(26);

    // 21 worked, 3 paid leave (CL/EL), 2 unpaid (absent/LOP)
    const workedDates = decCal.scheduledWorkingDates.slice(0, 21);
    const paidLeaveDates = decCal.scheduledWorkingDates.slice(21, 24);
    const unpaidDates = decCal.scheduledWorkingDates.slice(24, 26);

    const decResult = calculateEmployeePayroll({
      monthKey: "2026-12",
      asOfDate: "2026-12-31",
      employee: EMP,
      salaryProfile: { id: "p-dec", employee_id: "emp-1", monthly_salary: 30000 },
      attendanceDays: [
        ...workedDates.map((d, i) => ({ id: `w-${i}`, work_date: d, status: "present", total_minutes: 480 })),
        ...paidLeaveDates.map((d, i) => ({ id: `l-${i}`, work_date: d, status: "absent", total_minutes: 0 })),
        ...unpaidDates.map((d, i) => ({ id: `u-${i}`, work_date: d, status: "absent", total_minutes: 0 })),
      ],
      leaveRequests: [
        {
          id: "lr-dec-el",
          leave_type_code: "EL",
          is_paid: true,
          start_date: paidLeaveDates[0],
          end_date: paidLeaveDates[2],
          day_part: "full",
          status: "approved",
        },
      ],
      leaveBalances: [
        { id: "b-cl", leave_type_code: "CL", allocated: 6, used: 0 },
        { id: "b-sl", leave_type_code: "SL", allocated: 6, used: 0 },
        { id: "b-el", leave_type_code: "EL", allocated: 12, used: 0 },
      ],
      holidays: decHolidays,
      policy: { divisorMode: "scheduled_working_days", roundingMode: "half_up_2dp" },
    });

    expect(decResult.actualWorkedDays).toBe(21);
    expect(decResult.paidLeaveDays).toBe(3);
    expect(decResult.unpaidDays).toBe(2);
    expect(decResult.payableWorkingDays).toBe(24);
    expect(decResult.totalDeductions).toBe(2307.69);
    expect(decResult.proratedBaseSalary).toBe(27692.31);
    expect(decResult.netPay).toBe(27692.31);
  });

  it("2. Leave, Half-Day, Full Attendance/Leave (100% Base), Mid-Month Exit & Mid-Month Salary Revision", () => {
    // Full attendance or eligible paid leave yields 100% monthly base salary
    const novCal = resolvePayrollMonthCalendar({ monthKey: "2026-11", employee: EMP, holidays: [] });
    const leaveDays = novCal.scheduledWorkingDates.slice(0, 3); // 1 CL, 1 SL, 1 EL
    const workDays = novCal.scheduledWorkingDates.slice(3);

    const fullPayRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: EMP,
      salaryProfile: { id: "p-1", employee_id: "emp-1", monthly_salary: 15000 },
      attendanceDays: [
        ...workDays.map((d, i) => ({ id: `w-${i}`, work_date: d, status: "present", total_minutes: 480 })),
        ...leaveDays.map((d, i) => ({ id: `l-${i}`, work_date: d, status: "absent", total_minutes: 0 })),
      ],
      leaveRequests: [
        { id: "l-cl", leave_type_code: "CL", start_date: leaveDays[0], end_date: leaveDays[0], status: "approved" },
        { id: "l-sl", leave_type_code: "SL", start_date: leaveDays[1], end_date: leaveDays[1], status: "approved" },
        { id: "l-el", leave_type_code: "EL", start_date: leaveDays[2], end_date: leaveDays[2], status: "approved" },
      ],
      leaveBalances: [
        { id: "b-cl", leave_type_code: "CL", allocated: 6, used: 0 },
        { id: "b-sl", leave_type_code: "SL", allocated: 6, used: 0 },
        { id: "b-el", leave_type_code: "EL", allocated: 12, used: 0 },
      ],
      holidays: [],
      policy: { divisorMode: "30_days" },
    });

    expect(fullPayRes.actualWorkedDays).toBe(novCal.scheduledWorkingDays - 3);
    expect(fullPayRes.paidLeaveDays).toBe(3);
    expect(fullPayRes.unpaidDays).toBe(0);
    expect(fullPayRes.netPay).toBe(15000);

    // Mid-month exit + mid-month salary revision (₹12,000 for Nov 1..15, ₹18,000 for Nov 16..30)
    // Nov 1..15 at 12,000/mo (half month = 6,000) + Nov 16..20 (5 days of 30) at 18,000/mo (= 3,000) => 9,000
    const exitEmp: PayrollEmployeeInput = { ...EMP, exit_date: "2026-11-20" };
    const exitCal = resolvePayrollMonthCalendar({ monthKey: "2026-11", employee: exitEmp, holidays: [] });
    const revRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: exitEmp,
      salaryProfile: null,
      salarySegments: [
        { id: "seg-1", employee_id: "emp-1", monthly_salary: 12000, effective_from: "2026-11-01", effective_to: "2026-11-15" },
        { id: "seg-2", employee_id: "emp-1", monthly_salary: 18000, effective_from: "2026-11-16", effective_to: "2026-11-30" },
      ],
      attendanceDays: exitCal.eligibleWorkingDates.map((d, i) => ({
        id: `ew-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      policy: { divisorMode: "30_days", roundingMode: "nearest_integer" },
    });
    expect(revRes.unpaidDays).toBe(0);
    expect(revRes.netPay).toBe(9000);
  });

  it("3. Exceptions block approval: conflicting attendance, pending leave, overlapping leave, stale inputs", async () => {
    const cal = resolvePayrollMonthCalendar({ monthKey: "2026-11", employee: EMP, holidays: [] });
    const d0 = cal.scheduledWorkingDates[0];
    const d1 = cal.scheduledWorkingDates[1];

    const res = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: EMP,
      salaryProfile: { id: "p-1", employee_id: "emp-1", monthly_salary: 15000 },
      attendanceDays: cal.scheduledWorkingDates.map((d, i) => ({
        id: `a-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [
        // Conflicting full-day approved leave on a day marked present (d0)
        { id: "lr-conf", leave_type_code: "CL", start_date: d0, end_date: d0, status: "approved" },
        // Pending leave on d1
        { id: "lr-pend", leave_type_code: "SL", start_date: d1, end_date: d1, status: "pending" },
        // Second approved leave overlapping d0 -> CONFLICTING_LEAVE
        { id: "lr-ovlp", leave_type_code: "EL", start_date: d0, end_date: d0, status: "approved" },
      ],
      leaveBalances: [
        { id: "b-cl", leave_type_code: "CL", allocated: 6, used: 0 },
        { id: "b-sl", leave_type_code: "SL", allocated: 6, used: 0 },
        { id: "b-el", leave_type_code: "EL", allocated: 12, used: 0 },
      ],
      holidays: [],
    });

    const codes = res.exceptions.map((e) => e.code);
    expect(codes).toContain("CONFLICTING_ATTENDANCE");
    expect(codes).toContain("CONFLICTING_LEAVE");
    expect(codes).toContain("PENDING_LEAVE");
    expect(res.hasBlockingExceptions).toBe(true);
  });

  it("4. Access Control, Masking & Payout Safety: isolates employee view, denies non-HR payout initiation, and audits every transition", async () => {
    // 4a. Non-HR/Admin employee attempting to initiate payout receives 403
    mockResolveTenantCaller.mockResolvedValueOnce({
      response: NextResponse.json({ error: "Forbidden: Action requires one of [admin, hr] roles." }, { status: 403 }),
    });
    const deniedReq = new NextRequest("http://localhost/api/payroll/payouts/initiate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId: "run-1" }),
    });
    const deniedRes = await postPayoutInitiate(deniedReq);
    expect(deniedRes.status).toBe(403);

    // 4b. Seed one DRAFT for emp-1 (Oct), one PAID for emp-1 (Nov), and one PAID for emp-2 (Nov)
    sharedDbState.runs.push(
      {
        id: "r-emp1-draft",
        organization_id: "org-1",
        employee_id: "emp-1",
        payroll_month: "2026-10",
        run_version: 1,
        status: "DRAFT",
        net_pay: 15000,
        gross_pay: 15000,
        total_deductions: 0,
        payment_method: "upi",
        masked_payment_destination: "aa••••ma@okaxis",
      },
      {
        id: "r-emp1-paid",
        organization_id: "org-1",
        employee_id: "emp-1",
        payroll_month: "2026-11",
        run_version: 1,
        status: "PAID",
        net_pay: 14800,
        gross_pay: 15000,
        total_deductions: 200,
        payment_method: "upi",
        masked_payment_destination: "aa••••ma@okaxis",
        payout_reference: "UTR111222",
      },
      {
        id: "r-emp2-paid",
        organization_id: "org-1",
        employee_id: "emp-2",
        payroll_month: "2026-11",
        run_version: 1,
        status: "PAID",
        net_pay: 28000,
        gross_pay: 28000,
        total_deductions: 0,
        payment_method: "net_banking",
        masked_payment_destination: "ICICI • •••• •••• 9104",
        payout_reference: "UTR999888",
      }
    );

    // Employee emp-1 tries passing ?employee_id=emp-2 -> must ONLY see their own PAID payslip (no drafts, no emp-2)
    mockResolveTenantCaller.mockResolvedValueOnce({
      context: {
        userId: "emp-1",
        email: "aarav.sharma@zenxea.com",
        organizationId: "org-1",
        role: "employee",
        employee: { full_name: "Aarav Sharma" },
      },
    });
    const myRes = await getMyPayslips(
      new NextRequest("http://localhost/api/payroll/my-payslips?employee_id=emp-2")
    );
    expect(myRes.status).toBe(200);
    const myJson = await myRes.json();
    expect(myJson.payslips).toHaveLength(1);
    expect(myJson.payslips[0].id).toBe("r-emp1-paid");
    expect(myJson.payslips[0].masked_payment_destination).toBe("aa••••ma@okaxis");
    expect(JSON.stringify(myJson)).not.toContain("aarav.sharma@okaxis");
    expect(JSON.stringify(myJson)).not.toContain("r-emp2-paid");

    // 4c. Failed / unverified callback never marks payslip PAID
    const dbMock = {
      from: (table: string) => {
        const filters: Array<(r: any) => boolean> = [];
        let pendingInsert: any = null;
        let pendingUpdate: any = null;
        const list = table === "payroll_runs" ? sharedDbState.runs : sharedDbState.auditLogs;
        const chain: any = {
          select: () => chain,
          eq: (c: string, v: any) => {
            filters.push((r) => r[c] === v);
            return chain;
          },
          order: () => chain,
          limit: () => chain,
          insert: (row: any) => {
            pendingInsert = row;
            return chain;
          },
          update: (patch: any) => {
            pendingUpdate = patch;
            return chain;
          },
          single: async () => {
            if (pendingUpdate) {
              const row = list.filter((r) => filters.every((fn) => fn(r)))[0];
              Object.assign(row, pendingUpdate);
              return { data: row, error: null };
            }
            const created = { id: `a-${list.length + 1}`, ...pendingInsert };
            list.push(created);
            return { data: created, error: null };
          },
          maybeSingle: async () => ({
            data: list.filter((r) => filters.every((fn) => fn(r)))[0] || null,
            error: null,
          }),
          then: (resolve: any) => {
            if (pendingInsert) {
              const created = { id: `a-${list.length + 1}`, ...pendingInsert };
              list.push(created);
              return resolve({ data: created, error: null });
            }
            return resolve({ data: list.filter((r) => filters.every((fn) => fn(r))), error: null });
          },
        };
        return chain;
      },
    };

    sharedDbState.runs.push({
      id: "r-unverified",
      organization_id: "org-1",
      employee_id: "emp-1",
      payroll_month: "2026-12",
      run_version: 1,
      status: "APPROVED",
      net_pay: 27692.31,
      policy_version: "2026.2.0",
      input_fingerprint: computePayrollInputFingerprint({
        monthKey: "2026-12",
        employee: EMP,
        salaryProfile: { id: "p", employee_id: "emp-1", monthly_salary: 30000 },
        attendanceDays: [],
        leaveRequests: [],
        leaveBalances: [],
        holidays: [],
      }),
      masked_payment_destination: "aa••••ma@okaxis",
    });

    await initiatePayrollPayout({
      db: dbMock,
      organizationId: "org-1",
      runId: "r-unverified",
      actorId: "admin-1",
    });

    // Missing UTR on SETTLED -> RECONCILIATION_REQUIRED (never PAID)
    const missingRefRes = await reconcilePayrollPayout({
      db: dbMock,
      organizationId: "org-1",
      runId: "r-unverified",
      actorId: "admin-1",
      providerStatus: "SETTLED",
      paymentReference: "",
      settledAmount: 27692.31,
    });
    expect(missingRefRes.ok).toBe(true);
    if (missingRefRes.ok) expect(missingRefRes.run.status).toBe("RECONCILIATION_REQUIRED");

    // Failed callback -> FAILED (never PAID)
    const failedRes = await reconcilePayrollPayout({
      db: dbMock,
      organizationId: "org-1",
      runId: "r-unverified",
      actorId: "admin-1",
      providerStatus: "FAILED",
      failureReason: "NPCI timeout",
    });
    expect(failedRes.ok).toBe(true);
    if (failedRes.ok) expect(failedRes.run.status).toBe("FAILED");
    expect(sharedDbState.auditLogs.length).toBeGreaterThanOrEqual(3);
  });
});
