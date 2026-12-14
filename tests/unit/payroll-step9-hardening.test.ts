import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("server-only", () => ({}));

const { mockResolveTenantCaller, mockVerifyTargetEmployeeInOrg, mockNotify } = vi.hoisted(
  () => ({
    mockResolveTenantCaller: vi.fn(),
    mockVerifyTargetEmployeeInOrg: vi.fn(async () => ({ allowed: true, employee: {} })),
    mockNotify: vi.fn(async () => ({ success: true, inAppCount: 1, emailCount: 1 })),
  })
);

vi.mock("@/features/auth/tenant-context", () => ({
  resolveTenantCaller: mockResolveTenantCaller,
  verifyTargetEmployeeInOrg: mockVerifyTargetEmployeeInOrg,
}));

vi.mock("@/features/notifications/notify", () => ({
  notify: mockNotify,
}));

vi.mock("@/features/notifications/recipients", () => ({
  getHrUsers: vi.fn(async () => ["hr-checker-1"]),
}));

const dbState = vi.hoisted(() => ({
  runs: [] as any[],
  auditLogs: [] as any[],
  notifications: [] as any[],
}));

vi.mock("@/lib/supabase/admin", () => {
  const from = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let orderCol: string | null = null;
    let orderAsc = true;
    const getList = () =>
      table === "payroll_runs"
        ? dbState.runs
        : table === "notifications"
        ? dbState.notifications
        : dbState.auditLogs;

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
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending ?? true;
        return chain;
      },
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
        const list = getList();
        if (pendingInsert) {
          const rec = {
            id: pendingInsert.id || `${table}-${list.length + 1}`,
            ...pendingInsert,
          };
          list.push(rec);
          return { data: { ...rec }, error: null };
        }
        if (pendingUpdate) {
          const idx = list.findIndex((r) => filters.every((fn) => fn(r)));
          if (idx >= 0) {
            list[idx] = { ...list[idx], ...pendingUpdate };
            return { data: { ...list[idx] }, error: null };
          }
          return { data: null, error: { message: "Not found" } };
        }
        const matched = list.filter((r) => filters.every((fn) => fn(r)));
        return { data: matched[0] || null, error: null };
      },
      maybeSingle: async () => {
        let matched = getList().filter((r) => filters.every((fn) => fn(r)));
        if (orderCol) {
          const col = orderCol;
          matched = [...matched].sort((a, b) =>
            orderAsc
              ? Number(a[col] || 0) - Number(b[col] || 0)
              : Number(b[col] || 0) - Number(a[col] || 0)
          );
        }
        return { data: matched[0] || null, error: null };
      },
      then: (resolve: any) => {
        if (pendingInsert) {
          const list = getList();
          const rec = { id: `${table}-${list.length + 1}`, ...pendingInsert };
          list.push(rec);
          return resolve({ data: [{ ...rec }], error: null });
        }
        let matched = getList().filter((r) => filters.every((fn) => fn(r)));
        if (orderCol) {
          const col = orderCol;
          matched = [...matched].sort((a, b) =>
            orderAsc
              ? Number(a[col] || 0) - Number(b[col] || 0)
              : Number(b[col] || 0) - Number(a[col] || 0)
          );
        }
        return resolve({ data: matched, error: null });
      },
    };
    return chain;
  };
  return {
    getAdminClient: () => ({ from }),
    supabaseAdmin: { from },
    isSupabaseAdminConfigured: () => true,
  };
});

import { POST as postPayrollRun } from "@/app/api/payroll/runs/route";
import { POST as postPayoutInitiate } from "@/app/api/payroll/payouts/initiate/route";
import { GET as getMyPayslips } from "@/app/api/payroll/my-payslips/route";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  calculateEmployeePayroll,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine";
import {
  computePayrollInputFingerprint,
  createPayrollRevision,
  detectStalePayrollInputs,
  transitionPayrollRunStatus,
  upsertPayrollDraftSnapshot,
} from "@/features/payroll/persistence";
import {
  computePostPaymentRevisionDelta,
  getPayrollScheduleDisplay,
  resolvePaymentProviderDisplay,
} from "@/features/payroll/mock-data";
import { buildPayslipPdfBytes } from "@/features/payroll/payslip-pdf";
import {
  initiatePayrollPayout,
  reconcilePayrollPayout,
} from "@/features/payroll/server/payout-reconciliation";

describe("Step 9 End-to-End Verification & Edge-Case Hardening", () => {
  beforeEach(() => {
    dbState.runs.length = 0;
    dbState.auditLogs.length = 0;
    dbState.notifications.length = 0;
    mockResolveTenantCaller.mockReset();
    mockVerifyTargetEmployeeInOrg.mockClear();
    mockNotify.mockClear();
  });

  it("1. Maker-Checker Role Separation: blocks unauthorized roles and self-approval/self-payout by HR", async () => {
    // 1a. Non-HR/Admin role (employee / manager) denied on approval and payout initiation
    mockResolveTenantCaller.mockResolvedValueOnce({
      response: NextResponse.json(
        { error: "Forbidden: Action requires one of [admin, hr] roles." },
        { status: 403 }
      ),
    });
    const empApproveRes = await postPayrollRun(
      new NextRequest("http://localhost/api/payroll/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          runId: "run-1",
          employeeId: "emp-1",
          monthKey: "2026-11",
        }),
      })
    );
    expect(empApproveRes.status).toBe(403);

    mockResolveTenantCaller.mockResolvedValueOnce({
      response: NextResponse.json(
        { error: "Forbidden: Action requires one of [admin, hr] roles." },
        { status: 403 }
      ),
    });
    const empPayoutRes = await postPayoutInitiate(
      new NextRequest("http://localhost/api/payroll/payouts/initiate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: "run-1", employeeId: "emp-1" }),
      })
    );
    expect(empPayoutRes.status).toBe(403);

    // 1b. HR user cannot self-approve or self-initiate payout on their own employeeId
    mockResolveTenantCaller.mockResolvedValueOnce({
      context: {
        userId: "hr-self-1",
        email: "hr@zenxea.com",
        organizationId: "org-1",
        role: "hr",
      },
    });
    const selfApproveRes = await postPayrollRun(
      new NextRequest("http://localhost/api/payroll/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "approve",
          runId: "run-hr",
          employeeId: "hr-self-1",
          monthKey: "2026-11",
        }),
      })
    );
    expect(selfApproveRes.status).toBe(403);
    expect((await selfApproveRes.json()).code).toBe("SELF_APPROVAL_FORBIDDEN");

    mockResolveTenantCaller.mockResolvedValueOnce({
      context: {
        userId: "hr-self-1",
        email: "hr@zenxea.com",
        organizationId: "org-1",
        role: "hr",
      },
    });
    const selfPayoutRes = await postPayoutInitiate(
      new NextRequest("http://localhost/api/payroll/payouts/initiate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: "run-hr", employeeId: "hr-self-1" }),
      })
    );
    expect(selfPayoutRes.status).toBe(403);
    expect((await selfPayoutRes.json()).code).toBe("SELF_PAYOUT_FORBIDDEN");
  });

  it("2. Employee View & Publication Gating: My Payslips exposes only explicitly published payslips for the signed-in employee", async () => {
    const targetEmpId = "kpi-emp-1";
    dbState.runs.push(
      {
        id: "run-draft",
        organization_id: "org-1",
        employee_id: targetEmpId,
        payroll_month: "2026-12",
        run_version: 1,
        status: "DRAFT",
        payslip_published: false,
        net_pay: 35000,
        gross_pay: 35000,
        total_deductions: 0,
      },
      {
        id: "run-review",
        organization_id: "org-1",
        employee_id: targetEmpId,
        payroll_month: "2026-11",
        run_version: 2,
        status: "NEEDS_REVIEW",
        payslip_published: false,
        net_pay: 33250,
        gross_pay: 35000,
        total_deductions: 1750,
      },
      {
        id: "run-paid-unpublished",
        organization_id: "org-1",
        employee_id: targetEmpId,
        payroll_month: "2026-10",
        run_version: 1,
        status: "PAID",
        payslip_published: false,
        net_pay: 35000,
        gross_pay: 35000,
        total_deductions: 0,
        payout_reference: "432198765432",
      },
      {
        id: "run-published",
        organization_id: "org-1",
        employee_id: targetEmpId,
        payroll_month: "2026-11",
        run_version: 1,
        status: "PAID",
        payslip_published: true,
        net_pay: 33250,
        gross_pay: 35000,
        total_deductions: 1750,
        payout_reference: "998877665544",
      },
      {
        id: "run-other-emp",
        organization_id: "org-1",
        employee_id: "other-emp-2",
        payroll_month: "2026-11",
        run_version: 1,
        status: "PAID",
        payslip_published: true,
        net_pay: 50000,
        gross_pay: 50000,
        total_deductions: 0,
      }
    );

    mockResolveTenantCaller.mockResolvedValueOnce({
      context: {
        userId: targetEmpId,
        email: "kpi.employee@zenxea.com",
        organizationId: "org-1",
        role: "employee",
        employee: { full_name: "KPI Tasks Test Employee" },
      },
    });

    const res = await getMyPayslips(
      new NextRequest("http://localhost/api/payroll/my-payslips")
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.payslips).toHaveLength(1);
    expect(body.payslips[0].id).toBe("run-published");
    expect(body.payslips[0].net_pay).toBe(33250);
  });

  it("3. Recalculation Idempotency & Multi-Revision History Preservation (v1, v2, v3)", async () => {
    const db = getAdminClient() as any;
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-rev", full_name: "Rev Employee", joined_on: "2026-01-01" },
      holidays: [],
    });
    const baseInput = {
      monthKey: "2026-11",
      employee: { id: "emp-rev", full_name: "Rev Employee", joined_on: "2026-01-01" },
      salaryProfile: { id: "p-1", employee_id: "emp-rev", monthly_salary: 35000 },
      attendanceDays: cal.scheduledWorkingDates.map((d, idx) => ({
        id: `a-${idx}`,
        work_date: d,
        status: idx === 0 ? "absent" : idx === 1 ? "half_day" : "present",
        total_minutes: idx === 0 ? 0 : idx === 1 ? 240 : 480,
      })),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
    };

    const calc1 = calculateEmployeePayroll(baseInput);
    const fp1 = computePayrollInputFingerprint(baseInput);
    const draft1a = await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: calc1,
      inputFingerprint: fp1,
    });
    const draft1b = await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: calculateEmployeePayroll(baseInput),
      inputFingerprint: computePayrollInputFingerprint(baseInput),
    });

    expect(draft1a.ok && draft1b.ok).toBe(true);
    expect(dbState.runs).toHaveLength(1);
    if (draft1a.ok && draft1b.ok) {
      expect(draft1b.data.net_pay).toBe(draft1a.data.net_pay);
      expect(draft1b.data.input_fingerprint).toBe(draft1a.data.input_fingerprint);
    }

    // Finalize v1 -> APPROVED -> PAYOUT_PENDING -> PAID
    await transitionPayrollRunStatus({
      db,
      organizationId: "org-1",
      runId: dbState.runs[0].id,
      actorId: "admin-1",
      toStatus: "APPROVED",
      currentInputFingerprint: fp1,
    });
    await transitionPayrollRunStatus({
      db,
      organizationId: "org-1",
      runId: dbState.runs[0].id,
      actorId: "admin-1",
      toStatus: "PAYOUT_PENDING",
      payoutIdempotencyKey: "idem-v1",
    });
    await transitionPayrollRunStatus({
      db,
      organizationId: "org-1",
      runId: dbState.runs[0].id,
      actorId: "admin-1",
      toStatus: "PAID",
      payoutReference: "432100001111",
    });

    // Create & finalize v2 with updated salary 38,000
    const v2Input = {
      ...baseInput,
      salaryProfile: { id: "p-1", employee_id: "emp-rev", monthly_salary: 38000 },
    };
    const v2Calc = calculateEmployeePayroll(v2Input);
    const v2Fp = computePayrollInputFingerprint(v2Input);
    const v2Res = await createPayrollRevision({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: v2Calc,
      inputFingerprint: v2Fp,
      revisionReason: "Salary correction v2",
    });
    expect(v2Res.ok).toBe(true);
    if (v2Res.ok) {
      await transitionPayrollRunStatus({
        db,
        organizationId: "org-1",
        runId: v2Res.data.id,
        actorId: "admin-1",
        toStatus: "APPROVED",
        currentInputFingerprint: v2Fp,
      });
      await transitionPayrollRunStatus({
        db,
        organizationId: "org-1",
        runId: v2Res.data.id,
        actorId: "admin-1",
        toStatus: "PAYOUT_PENDING",
        payoutIdempotencyKey: "idem-v2",
      });
      await transitionPayrollRunStatus({
        db,
        organizationId: "org-1",
        runId: v2Res.data.id,
        actorId: "admin-1",
        toStatus: "PAID",
        payoutReference: "432100002222",
      });
    }

    // Create v3 draft with 40,000 and recalculate twice -> v1 and v2 stay untouched!
    const v3Input = {
      ...baseInput,
      salaryProfile: { id: "p-1", employee_id: "emp-rev", monthly_salary: 40000 },
    };
    const v3Res = await createPayrollRevision({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: calculateEmployeePayroll(v3Input),
      inputFingerprint: computePayrollInputFingerprint(v3Input),
      revisionReason: "Retroactive increment v3",
    });
    expect(v3Res.ok).toBe(true);

    await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: calculateEmployeePayroll(v3Input),
      inputFingerprint: computePayrollInputFingerprint(v3Input),
    });

    expect(dbState.runs).toHaveLength(3);
    const [v1, v2, v3] = dbState.runs;
    expect(v1.run_version).toBe(1);
    expect(v1.status).toBe("PAID");
    expect(v1.net_pay).toBe(32900);
    expect(v2.run_version).toBe(2);
    expect(v2.status).toBe("PAID");
    expect(v2.net_pay).toBe(v2Calc.netPay);
    expect(v3.run_version).toBe(3);
    expect(v3.status).toBe("DRAFT");
    expect(v3.net_pay).toBe(calculateEmployeePayroll(v3Input).netPay);
  });

  it("4. Edge Cases: Mid-month join, mid-cycle salary revision, and leave-quota boundaries", () => {
    // 4a. Mid-month join on 2026-11-16 (15 eligible days out of 30 calendar days -> 50% base)
    const joinEmp = { id: "emp-join", full_name: "Mid Joiner", joined_on: "2026-11-16" };
    const joinCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: joinEmp,
      holidays: [],
    });
    expect(joinCal.eligibleCalendarDates).toHaveLength(15);
    const joinRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: joinEmp,
      salaryProfile: { id: "p-j", employee_id: "emp-join", monthly_salary: 30000 },
      attendanceDays: joinCal.eligibleWorkingDates.map((d, i) => ({
        id: `j-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
    });
    expect(joinRes.unpaidDays).toBe(0);
    expect(joinRes.grossPay).toBe(15600);
    expect(joinRes.netPay).toBe(15600);

    // 4b. Mid-cycle salary revision: 30,000 (Nov 1..15) -> 42,000 (Nov 16..30) = (15/30)*30000 + (15/30)*42000 = 36,000
    const revEmp = { id: "emp-seg", full_name: "Mid Cycle", joined_on: "2026-01-01" };
    const revCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: revEmp,
      holidays: [],
    });
    const revRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: revEmp,
      salaryProfile: { id: "p-s1", employee_id: "emp-seg", monthly_salary: 30000 },
      salarySegments: [
        {
          id: "p-s1",
          employee_id: "emp-seg",
          monthly_salary: 30000,
          effective_from: "2026-11-01",
          effective_to: "2026-11-15",
        },
        {
          id: "p-s2",
          employee_id: "emp-seg",
          monthly_salary: 42000,
          effective_from: "2026-11-16",
          effective_to: "2026-11-30",
        },
      ],
      attendanceDays: revCal.scheduledWorkingDates.map((d, i) => ({
        id: `s-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
    });
    expect(revRes.grossPay).toBe(36240);
    expect(revRes.netPay).toBe(36240);

    // 4c. Leave-quota boundary: CL has 1 day left (allocated 6, prior_used 5), employee takes 3 days approved CL
    // -> 1d redeemed paid leave, 2d uncovered excess -> 2d LOP
    const quotaCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: revEmp,
      holidays: [],
    });
    const leaveDates = quotaCal.scheduledWorkingDates.slice(0, 3);
    const workDates = quotaCal.scheduledWorkingDates.slice(3);
    const quotaInputBalances = [
      { id: "b-cl", leave_type_code: "CL", allocated: 6, used: 5, prior_used_before_month: 5 },
      { id: "b-sl", leave_type_code: "SL", allocated: 6, used: 0, prior_used_before_month: 0 },
      { id: "b-el", leave_type_code: "EL", allocated: 12, used: 0, prior_used_before_month: 0 },
    ];
    const quotaRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: revEmp,
      salaryProfile: { id: "p-q", employee_id: "emp-seg", monthly_salary: 30000 },
      attendanceDays: [
        ...workDates.map((d, i) => ({ id: `w-${i}`, work_date: d, status: "present", total_minutes: 480 })),
        ...leaveDates.map((d, i) => ({ id: `l-${i}`, work_date: d, status: "absent", total_minutes: 0 })),
      ],
      leaveRequests: [
        {
          id: "lr-cl-3",
          leave_type_code: "CL",
          is_paid: true,
          start_date: leaveDates[0],
          end_date: leaveDates[2],
          day_part: "full",
          status: "approved",
        },
      ],
      leaveBalances: quotaInputBalances,
      holidays: [],
    });
    expect(quotaRes.paidLeaveDays).toBe(1);
    expect(quotaRes.unpaidDays).toBe(2);
    expect(quotaRes.lopAmount).toBe(2400);
    expect(quotaRes.netPay).toBe(27600);
    const clQuota = quotaRes.quotas.find((q) => q.code === "CL");
    expect(clQuota?.redeemedInMonth).toBe(1);
    expect(clQuota?.uncoveredExcess).toBe(2);
    expect(clQuota?.remainingAfterMonth).toBe(0);
    expect(quotaInputBalances[0].used).toBe(5);
  });
});

describe("Payroll v4 Calculation, Overdue Payout & UTR Verification Hardening", () => {
  beforeEach(() => {
    dbState.runs.length = 0;
    dbState.auditLogs.length = 0;
    dbState.notifications.length = 0;
  });

  it("1. Full-month base gross pay matches authoritative monthly_salary (₹35,000, never stale ₹15,000) & post-payment revision delta blocks duplicate/reversed payout", async () => {
    const db = getAdminClient() as any;
    const emp = { id: "emp-kpi", full_name: "KPI Tasks Test Employee", joined_on: "2026-01-01" };
    const cal = resolvePayrollMonthCalendar({ monthKey: "2026-11", employee: emp, holidays: [] });
    const fullAttendance = cal.scheduledWorkingDates.map((d, i) => ({
      id: `a-${i}`,
      work_date: d,
      status: "present",
      total_minutes: 480,
    }));

    const fullMonthCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: emp,
      salaryProfile: { id: "prof-kpi", employee_id: "emp-kpi", monthly_salary: 35000 },
      attendanceDays: fullAttendance,
      leaveRequests: [],
      leaveBalances: [
        { id: "b1", leave_type_code: "CL", allocated: 6, used: 0 },
        { id: "b2", leave_type_code: "SL", allocated: 6, used: 0 },
        { id: "b3", leave_type_code: "EL", allocated: 12, used: 0 },
      ],
      holidays: [],
    });
    expect(fullMonthCalc.monthlySalary).toBe(35000);
    expect(fullMonthCalc.grossPay).toBe(35000);
    expect(fullMonthCalc.netPay).toBe(35000);

    // Seed v3 PAID at ₹33,250 (1.5d LOP on ₹35,000)
    dbState.runs.push({
      id: "run-v3-paid",
      organization_id: "org-1",
      employee_id: "emp-kpi",
      payroll_month: "2026-11",
      run_version: 3,
      status: "PAID",
      gross_pay: 35000,
      total_deductions: 1750,
      net_pay: 33250,
      payment_method: "upi",
      payout_idempotency_key: "idem-v3",
      payout_reference: "432100003333",
      approved_by: "hr-approver-1",
      input_fingerprint: "fp-v3",
    });

    // v4 with higher net pay (₹35,000) computes +₹1,750 payable delta
    const positiveDelta = computePostPaymentRevisionDelta({
      revisedNetPay: 35000,
      priorPaidRuns: [{ net_pay: 33250, version: 3, status: "PAID" }],
    });
    expect(positiveDelta.hasPriorPaid).toBe(true);
    expect(positiveDelta.priorPaidAmount).toBe(33250);
    expect(positiveDelta.payableDelta).toBe(1750);
    expect(positiveDelta.recoveryDue).toBe(0);

    // v4 APPROVED at ₹33,250 (0 delta) or ₹30,000 (negative delta) is blocked from duplicate/reversed payout
    dbState.runs.push({
      id: "run-v4-approved",
      organization_id: "org-1",
      employee_id: "emp-kpi",
      payroll_month: "2026-11",
      run_version: 4,
      status: "APPROVED",
      gross_pay: 30000,
      total_deductions: 0,
      net_pay: 30000,
      payment_method: "upi",
      approved_by: "hr-approver-1",
      input_fingerprint: "fp-v4",
    });
    const blockedInit = await initiatePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-v4-approved",
      actorId: "admin-1",
    });
    expect(blockedInit.ok).toBe(false);
    if (!blockedInit.ok) {
      expect(blockedInit.code).toBe("NO_PAYABLE_DELTA");
    }
  });

  it("2. Overdue PAYOUT_PENDING surfaces Delayed indicator when expectedPayoutDate < todayIso", () => {
    const overdue = getPayrollScheduleDisplay({
      status: "PAYOUT_PENDING",
      netPay: 33250,
      hasBlockingExceptions: false,
      expectedPayoutDate: "2026-12-07",
      todayIso: "2026-12-08",
    });
    expect(overdue.showPayoutDate).toBe(true);
    expect(overdue.isOverdue).toBe(true);
    expect(overdue.shortStatusLabel).toContain("Delayed");

    const onTime = getPayrollScheduleDisplay({
      status: "PAYOUT_PENDING",
      netPay: 33250,
      hasBlockingExceptions: false,
      expectedPayoutDate: "2026-12-10",
      todayIso: "2026-12-08",
    });
    expect(onTime.isOverdue).toBe(false);
    expect(onTime.shortStatusLabel).toContain("Processing (Est.)");
  });

  it("3. UTR settlement enforces maker-checker separation, rejects duplicate UTRs, and audits verified_by + verified_at", async () => {
    const db = getAdminClient() as any;
    dbState.runs.push(
      {
        id: "run-pending-1",
        organization_id: "org-1",
        employee_id: "emp-1",
        payroll_month: "2026-11",
        run_version: 1,
        status: "PAYOUT_PENDING",
        net_pay: 33250,
        payment_method: "upi",
        payout_idempotency_key: "idem-1",
        approved_by: "hr-approver-1",
      },
      {
        id: "run-pending-2",
        organization_id: "org-1",
        employee_id: "emp-2",
        payroll_month: "2026-11",
        run_version: 1,
        status: "PAYOUT_PENDING",
        net_pay: 15000,
        payment_method: "upi",
        payout_idempotency_key: "idem-2",
        approved_by: "hr-approver-1",
      }
    );

    // 3a. Non-admin HR approver cannot self-verify UTR
    const selfVerify = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-pending-1",
      actorId: "hr-approver-1",
      callerRole: "hr",
      providerStatus: "SETTLED",
      paymentReference: "432100009999",
      settledAmount: 33250,
    });
    expect(selfVerify.ok).toBe(false);
    if (!selfVerify.ok) {
      expect(selfVerify.code).toBe("SELF_VERIFICATION_FORBIDDEN");
    }

    // 3b. Different verifier succeeds and logs verified_by + verified_at
    const validVerify = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-pending-1",
      actorId: "hr-verifier-2",
      callerRole: "hr",
      providerStatus: "SETTLED",
      paymentReference: "432100009999",
      settledAmount: 33250,
    });
    expect(validVerify.ok).toBe(true);
    if (validVerify.ok) {
      expect(validVerify.run.status).toBe("PAID");
      expect(validVerify.run.payout_reference).toBe("432100009999");
    }
    const verifyLog = dbState.auditLogs.find(
      (l) => l.payroll_run_id === "run-pending-1" && l.to_status === "PAID"
    );
    expect(verifyLog).toBeTruthy();
    expect(verifyLog.details.verified_by).toBe("hr-verifier-2");
    expect(typeof verifyLog.details.verified_at).toBe("string");

    // 3c. Duplicate UTR on another run is rejected
    const dupVerify = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-pending-2",
      actorId: "hr-verifier-2",
      callerRole: "hr",
      providerStatus: "SETTLED",
      paymentReference: "432100009999",
      settledAmount: 15000,
    });
    expect(dupVerify.ok).toBe(false);
    if (!dupVerify.ok) {
      expect(dupVerify.code).toBe("DUPLICATE_UTR");
    }
  });

  it("4. Sunday approved regularization reconciles as weekly_off_worked in payroll without inflating LOP or scheduled working days", () => {
    const emp = { id: "emp-sun", full_name: "Sunday Worker", joined_on: "2026-01-01" };
    const cal = resolvePayrollMonthCalendar({ monthKey: "2026-11", employee: emp, holidays: [] });
    const sundayDate = cal.sundayDates[0]; // e.g. 2026-11-01 (Sunday)
    expect(sundayDate).toBeTruthy();

    const fullWorkingAttendance = cal.scheduledWorkingDates.map((d, i) => ({
      id: `w-${i}`,
      work_date: d,
      status: "present",
      total_minutes: 480,
    }));

    const calc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: emp,
      salaryProfile: { id: "prof-sun", employee_id: "emp-sun", monthly_salary: 35000 },
      attendanceDays: fullWorkingAttendance, // no attendance_days row on Sunday yet
      regularizations: [
        {
          id: "reg-sun-1",
          work_date: sundayDate,
          status: "approved",
          requested_minutes: 480,
        },
      ],
      leaveRequests: [],
      leaveBalances: [
        { id: "b1", leave_type_code: "CL", allocated: 6, used: 0 },
        { id: "b2", leave_type_code: "SL", allocated: 6, used: 0 },
        { id: "b3", leave_type_code: "EL", allocated: 12, used: 0 },
      ],
      holidays: [],
    });

    const sundayRec = calc.dailyReconciliations.find((d) => d.date === sundayDate);
    expect(sundayRec).toBeTruthy();
    expect(sundayRec?.isScheduledWorkingDay).toBe(false);
    expect(sundayRec?.isPaidNonWorkingDay).toBe(true);
    expect(sundayRec?.attendanceStatus).toBe("weekly_off_worked");
    expect(sundayRec?.sourceIds.regularizationIds).toEqual(["reg-sun-1"]);
    expect(calc.sourceIds.regularizationIds).toContain("reg-sun-1");
    expect(calc.weeklyOffWorkedDays).toBe(1);
    expect(calc.unpaidDays).toBe(0);
    expect(calc.netPay).toBe(35000);
  });

  it("5. Recalculating a Draft after salary profile update (₹15,000 -> ₹35,000) updates gross, LOP, and net pay instead of keeping stale ₹14,250", async () => {
    const db = getAdminClient() as any;
    const emp = { id: "emp-recalc", full_name: "KPI Tasks Test Employee", joined_on: "2026-01-01" };
    const cal = resolvePayrollMonthCalendar({ monthKey: "2026-11", employee: emp, holidays: [] });
    // 1.5 unpaid days (1 absent, 1 half_day, rest present)
    const attDays = cal.scheduledWorkingDates.map((d, idx) => ({
      id: `a-${idx}`,
      work_date: d,
      status: idx === 0 ? "absent" : idx === 1 ? "half_day" : "present",
      total_minutes: idx === 0 ? 0 : idx === 1 ? 240 : 480,
    }));
    const balances = [
      { id: "b1", leave_type_code: "CL", allocated: 6, used: 0 },
      { id: "b2", leave_type_code: "SL", allocated: 6, used: 0 },
      { id: "b3", leave_type_code: "EL", allocated: 12, used: 0 },
    ];

    // Step A: Initial Draft at ₹15,000 -> 1.5d LOP = ₹750 -> ₹14,250 net pay
    const initialInput = {
      monthKey: "2026-11",
      employee: emp,
      salaryProfile: { id: "prof-1", employee_id: "emp-recalc", monthly_salary: 15000 },
      attendanceDays: attDays,
      leaveRequests: [],
      leaveBalances: balances,
      holidays: [],
    };
    const initialCalc = calculateEmployeePayroll(initialInput);
    expect(initialCalc.dailyRate).toBe(600);
    expect(initialCalc.grossPay).toBe(15000);
    expect(initialCalc.lopAmount).toBe(900);
    expect(initialCalc.netPay).toBe(14100);

    const initialDraft = await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: initialCalc,
      inputFingerprint: computePayrollInputFingerprint(initialInput),
    });
    expect(initialDraft.ok).toBe(true);
    if (initialDraft.ok) {
      expect(initialDraft.data.net_pay).toBe(14100);
    }

    // Step B: Salary profile updated to ₹35,000 -> stale check flags mismatch -> Recalculate Draft -> 23.5d * (35000/25) = ₹32,900 net pay
    const updatedInput = {
      ...initialInput,
      salaryProfile: { id: "prof-1", employee_id: "emp-recalc", monthly_salary: 35000 },
    };
    const updatedFp = computePayrollInputFingerprint(updatedInput);
    if (initialDraft.ok) {
      expect(detectStalePayrollInputs(initialDraft.data, updatedFp).isStale).toBe(true);
    }
    const updatedCalc = calculateEmployeePayroll(updatedInput);
    expect(updatedCalc.grossPay).toBe(35000);
    expect(updatedCalc.lopAmount).toBe(2100);
    expect(updatedCalc.netPay).toBe(32900);

    const recalculatedDraft = await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: updatedCalc,
      inputFingerprint: updatedFp,
    });
    expect(recalculatedDraft.ok).toBe(true);
    if (recalculatedDraft.ok) {
      expect(recalculatedDraft.data.gross_pay).toBe(35000);
      expect(recalculatedDraft.data.total_deductions).toBe(2100);
      expect(recalculatedDraft.data.net_pay).toBe(32900);
      expect(recalculatedDraft.data.calculation_breakdown.monthlySalary).toBe(35000);
      expect(detectStalePayrollInputs(recalculatedDraft.data, updatedFp).isStale).toBe(false);
    }
  });

  it("6. Payslip receipt & PDF metadata resolves UPI app (Google Pay / Paytm / PhonePe) and Net Banking bank name with masked account fallback", () => {
    const gpay = resolvePaymentProviderDisplay({
      paymentMethod: "upi",
      maskedDestination: "sh***@okicici",
      status: "PAID",
    });
    expect(gpay.providerName).toBe("Google Pay");
    expect(gpay.providerCode).toBe("GPay");
    expect(gpay.methodLabel).toBe("Google Pay (UPI)");
    expect(gpay.displayDestination).toBe("sh***@okicici");
    expect(gpay.summaryText).toBe("Paid via Google Pay (UPI)");

    const paytm = resolvePaymentProviderDisplay({
      paymentMethod: "upi",
      maskedDestination: "ra***@paytm",
      status: "PAID",
    });
    expect(paytm.providerName).toBe("Paytm");
    expect(paytm.methodLabel).toBe("Paytm (UPI)");

    const genericUpi = resolvePaymentProviderDisplay({
      paymentMethod: "upi",
      maskedDestination: "UPI",
      status: "PAID",
    });
    expect(genericUpi.providerName).toBeNull();
    expect(genericUpi.methodLabel).toBe("UPI");
    expect(genericUpi.displayDestination).toBeNull();
    expect(genericUpi.summaryText).toBe("Paid via UPI");

    const hdfc = resolvePaymentProviderDisplay({
      paymentMethod: "net_banking",
      maskedDestination: "NetBanking (HDFC Bank • ****4821)",
      status: "PAID",
    });
    expect(hdfc.providerName).toBe("HDFC Bank");
    expect(hdfc.providerCode).toBe("HDFC");
    expect(hdfc.methodLabel).toBe("HDFC Bank (Net Banking)");
    expect(hdfc.displayDestination).toContain("****4821");

    const genericBank = resolvePaymentProviderDisplay({
      paymentMethod: "net_banking",
      maskedDestination: "Bank on file",
      status: "PAID",
    });
    expect(genericBank.providerName).toBeNull();
    expect(genericBank.methodLabel).toBe("NetBanking");

    const pdfBytes = buildPayslipPdfBytes({
      employeeName: "KPI Tasks Test Employee",
      payrollMonth: "2026-11",
      runVersion: 1,
      status: "PAID",
      paymentMethod: "upi",
      maskedPaymentDestination: "sh***@okicici",
      payoutReference: "432100009999",
      payoutDateIso: "2026-12-05",
      actualWorkedDays: 24,
      paidLeaveDays: 1,
      unpaidDays: 0,
      payableWorkingDays: 30,
      grossPay: 35000,
      totalDeductions: 0,
      netPay: 35000,
    });
    const pdfText = new TextDecoder().decode(pdfBytes);
    expect(pdfText).toContain("Google Pay \\(UPI\\)");
    expect(pdfText).toContain("sh***@okicici");
    expect(pdfText).toContain("432100009999");
  });

  it("7. Open-period cutoff excludes future dates from MISSING_ATTENDANCE & LOP while preserving past-date and closed-month checks", () => {
    const emp = { id: "emp-open", full_name: "Open Period Employee", joined_on: "2026-01-01" };
    const balances = [
      { id: "b1", leave_type_code: "CL", allocated: 6, used: 0 },
      { id: "b2", leave_type_code: "SL", allocated: 6, used: 0 },
      { id: "b3", leave_type_code: "EL", allocated: 12, used: 0 },
    ];

    // 7a. In-progress month (Dec 2026 as of 2026-12-08): Dec 1-8 present (except Dec 6 Sunday)
    const decCal = resolvePayrollMonthCalendar({
      monthKey: "2026-12",
      employee: emp,
      holidays: [],
      asOfDate: "2026-12-08",
    });
    expect(decCal.isOpenPeriod).toBe(true);
    expect(decCal.isFuturePeriod).toBe(false);
    expect(decCal.evaluationWindowEnd).toBe("2026-12-08");

    const decElapsedAttendance = decCal.scheduledWorkingDates
      .filter((d) => d <= "2026-12-08")
      .map((d, idx) => ({
        id: `dec-${idx}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      }));

    const openCalc = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: emp,
      salaryProfile: { id: "prof-open", employee_id: "emp-open", monthly_salary: 35000 },
      attendanceDays: decElapsedAttendance,
      leaveRequests: [],
      leaveBalances: balances,
      holidays: [],
      asOfDate: "2026-12-08",
    });
    expect(openCalc.exceptions.filter((e) => e.code === "MISSING_ATTENDANCE")).toHaveLength(0);
    expect(openCalc.unpaidDays).toBe(0);
    expect(openCalc.lopAmount).toBe(0);
    expect(openCalc.hasBlockingExceptions).toBe(false);

    // 7b. Elapsed working day (2026-12-07) missing DOES still raise MISSING_ATTENDANCE
    const openMissingPast = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: emp,
      salaryProfile: { id: "prof-open", employee_id: "emp-open", monthly_salary: 35000 },
      attendanceDays: decElapsedAttendance.filter((a) => a.work_date !== "2026-12-07"),
      leaveRequests: [],
      leaveBalances: balances,
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const pastMissingDates = openMissingPast.exceptions
      .filter((e) => e.code === "MISSING_ATTENDANCE")
      .map((e) => e.date);
    expect(pastMissingDates).toEqual(["2026-12-07"]);

    // 7c. Future month (Jan 2027 as of 2026-12-08): 0 days evaluated, no missing attendance
    const futureCalc = calculateEmployeePayroll({
      monthKey: "2027-01",
      employee: emp,
      salaryProfile: { id: "prof-open", employee_id: "emp-open", monthly_salary: 35000 },
      attendanceDays: [],
      leaveRequests: [],
      leaveBalances: balances,
      holidays: [],
      asOfDate: "2026-12-08",
    });
    expect(futureCalc.calendar.isFuturePeriod).toBe(true);
    expect(futureCalc.calendar.evaluationWindowEnd).toBeNull();
    expect(futureCalc.exceptions.filter((e) => e.code === "MISSING_ATTENDANCE")).toHaveLength(0);
    expect(futureCalc.unpaidDays).toBe(0);

    // 7d. Closed past month (Nov 2026 as of 2026-12-08): full month evaluated
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: emp,
      holidays: [],
      asOfDate: "2026-12-08",
    });
    expect(novCal.isOpenPeriod).toBe(false);
    expect(novCal.isFuturePeriod).toBe(false);
    expect(novCal.evaluationWindowEnd).toBe("2026-11-30");
    const novCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: emp,
      salaryProfile: { id: "prof-open", employee_id: "emp-open", monthly_salary: 35000 },
      attendanceDays: novCal.scheduledWorkingDates
        .filter((d) => d !== "2026-11-30")
        .map((d, i) => ({ id: `nov-${i}`, work_date: d, status: "present", total_minutes: 480 })),
      leaveRequests: [],
      leaveBalances: balances,
      holidays: [],
      asOfDate: "2026-12-08",
    });
    expect(
      novCalc.exceptions.filter((e) => e.code === "MISSING_ATTENDANCE").map((e) => e.date)
    ).toEqual(["2026-11-30"]);
  });

  it("8. Open-period Recalculate clamps worked/payable days strictly to asOfDate (2026-12-08), puts unlogged elapsed days in unresolvedDays, and updates stale draft", async () => {
    const db = getAdminClient() as any;
    const emp = { id: "emp-open-recalc", full_name: "Open Recalc Employee", joined_on: "2026-01-01" };
    const balances = [
      { id: "b1", leave_type_code: "CL", allocated: 6, used: 0 },
      { id: "b2", leave_type_code: "SL", allocated: 6, used: 0 },
      { id: "b3", leave_type_code: "EL", allocated: 12, used: 0 },
    ];
    const decCal = resolvePayrollMonthCalendar({
      monthKey: "2026-12",
      employee: emp,
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const elapsedWorking = decCal.scheduledWorkingDates.filter((d) => d <= "2026-12-08");
    const futureWorking = decCal.scheduledWorkingDates.filter((d) => d > "2026-12-08");
    expect(elapsedWorking.length).toBeGreaterThan(0);
    expect(futureWorking.length).toBeGreaterThan(0);

    // Seed a stale full-month draft (e.g., 27 worked days at ₹15,000)
    const staleFullMonthCalc = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: emp,
      salaryProfile: { id: "prof-or", employee_id: "emp-open-recalc", monthly_salary: 15000 },
      attendanceDays: decCal.scheduledWorkingDates.map((d, i) => ({
        id: `full-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: balances,
      holidays: [],
      asOfDate: "2026-12-31",
    });
    const staleDraft = await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: staleFullMonthCalc,
      inputFingerprint: "fp-stale-dec",
    });
    expect(staleDraft.ok).toBe(true);

    // Recalculate as of 2026-12-08 with updated ₹35,000 salary, 1 unlogged elapsed day, and even future attendance rows present
    const loggedElapsedMinusOne = elapsedWorking.slice(0, -1);
    const recalcInput = {
      monthKey: "2026-12",
      employee: emp,
      salaryProfile: { id: "prof-or", employee_id: "emp-open-recalc", monthly_salary: 35000 },
      attendanceDays: [
        ...loggedElapsedMinusOne.map((d, i) => ({
          id: `el-${i}`,
          work_date: d,
          status: "present",
          total_minutes: 480,
        })),
        // Even if future dates have rows, reconciler must ignore > asOfDate
        ...futureWorking.map((d, i) => ({
          id: `fut-${i}`,
          work_date: d,
          status: "present",
          total_minutes: 480,
        })),
      ],
      leaveRequests: [],
      leaveBalances: balances,
      holidays: [],
      asOfDate: "2026-12-08",
    };

    const recalc = calculateEmployeePayroll(recalcInput);
    expect(recalc.actualWorkedDays).toBe(loggedElapsedMinusOne.length);
    expect(recalc.payableWorkingDays).toBeLessThanOrEqual(elapsedWorking.length);
    expect(recalc.unresolvedDays).toBe(1);
    expect(recalc.unpaidDays).toBe(0);
    expect(recalc.grossPay).toBe(9074);
    expect(recalc.netPay).toBe(7778);

    const updatedDraft = await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: recalc,
      inputFingerprint: computePayrollInputFingerprint(recalcInput),
    });
    expect(updatedDraft.ok).toBe(true);
    if (updatedDraft.ok) {
      expect(updatedDraft.data.actual_worked_days).toBe(loggedElapsedMinusOne.length);
      expect(updatedDraft.data.gross_pay).toBe(9074);
      expect(updatedDraft.data.net_pay).toBe(7778);
      expect(updatedDraft.data.unpaid_days).toBe(0);
    }
  });
});



