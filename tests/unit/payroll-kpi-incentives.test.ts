import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("server-only", () => ({}));

const { mockResolveTenantCaller, mockVerifyTargetEmployeeInOrg, mockComputeKpi, dbState } =
  vi.hoisted(() => ({
    mockResolveTenantCaller: vi.fn(),
    mockVerifyTargetEmployeeInOrg: vi.fn(async () => ({ allowed: true, employee: {} })),
    mockComputeKpi: vi.fn(),
    dbState: {
      tables: {} as Record<string, any[]>,
    },
  }));

vi.mock("@/features/auth/tenant-context", () => ({
  resolveTenantCaller: mockResolveTenantCaller,
  verifyTargetEmployeeInOrg: mockVerifyTargetEmployeeInOrg,
}));

vi.mock("@/features/kpi/compute", () => ({
  computeKpi: mockComputeKpi,
}));

vi.mock("@/features/notifications/notify", () => ({
  notify: vi.fn(async () => ({ success: true, inAppCount: 1, emailCount: 0 })),
}));

vi.mock("@/features/notifications/recipients", () => ({
  getHrUsers: vi.fn(async () => []),
}));

vi.mock("@/lib/supabase/admin", () => {
  const getTable = (name: string) => {
    if (!dbState.tables[name]) dbState.tables[name] = [];
    return dbState.tables[name];
  };

  const from = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let pendingUpsert: any = null;
    let orderCol: string | null = null;
    let orderAsc = true;
    let maxLimit: number | null = null;

    const executeWriteOrFilter = () => {
      const list = getTable(table);
      if (pendingInsert) {
        const rows = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted = rows.map((row) => {
          const rec = {
            id: row.id || `${table}-${list.length + 1}`,
            created_at: row.created_at || new Date().toISOString(),
            ...row,
          };
          list.push(rec);
          return { ...rec };
        });
        return { data: Array.isArray(pendingInsert) ? inserted : inserted[0], error: null };
      }
      if (pendingUpsert) {
        const rows = Array.isArray(pendingUpsert) ? pendingUpsert : [pendingUpsert];
        const saved = rows.map((row) => {
          const idx = list.findIndex((r) => (row.id && r.id === row.id));
          if (idx >= 0) {
            list[idx] = { ...list[idx], ...row };
            return { ...list[idx] };
          }
          const rec = { id: row.id || `${table}-${list.length + 1}`, ...row };
          list.push(rec);
          return { ...rec };
        });
        return { data: Array.isArray(pendingUpsert) ? saved : saved[0], error: null };
      }
      if (pendingUpdate) {
        let updated: any = null;
        for (let i = 0; i < list.length; i++) {
          if (filters.every((fn) => fn(list[i]))) {
            list[i] = { ...list[i], ...pendingUpdate };
            if (!updated) updated = { ...list[i] };
          }
        }
        return updated
          ? { data: updated, error: null }
          : { data: null, error: { message: "Not found" } };
      }

      let matched = list.filter((r) => filters.every((fn) => fn(r)));
      if (orderCol) {
        const col = orderCol;
        matched = [...matched].sort((a, b) => {
          const av = a[col];
          const bv = b[col];
          if (typeof av === "number" && typeof bv === "number") {
            return orderAsc ? av - bv : bv - av;
          }
          const sa = String(av ?? "");
          const sb = String(bv ?? "");
          return orderAsc ? sa.localeCompare(sb) : sb.localeCompare(sa);
        });
      }
      if (maxLimit !== null) {
        matched = matched.slice(0, maxLimit);
      }
      return { data: matched, error: null };
    };

    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return chain;
      },
      neq: (col: string, val: any) => {
        filters.push((r) => r[col] !== val);
        return chain;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return chain;
      },
      lte: (col: string, val: any) => {
        filters.push((r) => r[col] === undefined || String(r[col]) <= String(val));
        return chain;
      },
      gte: (col: string, val: any) => {
        filters.push((r) => r[col] === undefined || String(r[col]) >= String(val));
        return chain;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending ?? true;
        return chain;
      },
      limit: (n: number) => {
        maxLimit = n;
        return chain;
      },
      insert: (row: any) => {
        pendingInsert = row;
        return chain;
      },
      update: (patch: any) => {
        pendingUpdate = patch;
        return chain;
      },
      upsert: (row: any) => {
        pendingUpsert = row;
        return chain;
      },
      single: async () => {
        const res = executeWriteOrFilter();
        if (Array.isArray(res.data)) {
          return { data: res.data[0] || null, error: res.error };
        }
        return res;
      },
      maybeSingle: async () => {
        const res = executeWriteOrFilter();
        if (Array.isArray(res.data)) {
          return { data: res.data[0] || null, error: res.error };
        }
        return res;
      },
      then: (resolve: any) => {
        const res = executeWriteOrFilter();
        return resolve(res);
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

import {
  calculateEmployeePayroll,
  resolvePayrollMonthCalendar,
  DEFAULT_KPI_INCENTIVE_CONFIG,
  type PayrollCalculationInput,
} from "@/features/payroll/engine";
import { computePayrollInputFingerprint } from "@/features/payroll/persistence";
import { formatPayrollCalculationFormula } from "@/features/payroll/mock-data";
import { buildPayslipPdfBytes } from "@/features/payroll/payslip-pdf";
import { normalizeKpiIncentiveConfig } from "@/features/payroll/server/payroll-data-loader";
import { GET as getPayrollSettings, PUT as putPayrollSettings } from "@/app/api/payroll/settings/route";
import { POST as postPayrollRun } from "@/app/api/payroll/runs/route";
import { GET as getMyPayslips } from "@/app/api/payroll/my-payslips/route";

function buildFullAttendanceForMonth(monthKey: string) {
  const cal = resolvePayrollMonthCalendar({
    monthKey,
    employee: { id: "emp-1", full_name: "Test User", joined_on: "2026-01-01" },
    holidays: [],
  });
  return {
    cal,
    attendanceDays: cal.scheduledWorkingDates.map((d, idx) => ({
      id: `att-${idx + 1}`,
      work_date: d,
      status: "present",
      total_minutes: 480,
    })),
  };
}

describe("Phase 8 & 9: Opt-in KPI-to-Payroll Incentives, Immutability & Confidentiality", () => {
  beforeEach(() => {
    dbState.tables = {
      employees: [],
      payroll_profiles: [],
      payroll_policies: [],
      payroll_runs: [],
      attendance_days: [],
      leave_requests: [],
      leave_balances: [],
      holidays: [],
      company_days_off: [],
      regularization_requests: [],
      onboarding_profiles: [],
      audit_logs: [],
      notifications: [],
    };
    mockResolveTenantCaller.mockReset();
    mockVerifyTargetEmployeeInOrg.mockClear();
    mockComputeKpi.mockReset();
  });

  it("keeps KPI incentives disabled by default and preserves fingerprint & base net pay unchanged", () => {
    expect(DEFAULT_KPI_INCENTIVE_CONFIG.enabled).toBe(false);

    const { attendanceDays } = buildFullAttendanceForMonth("2026-10");
    const baseInput: PayrollCalculationInput = {
      monthKey: "2026-10",
      employee: { id: "emp-1", full_name: "Asha Rao", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-1", employee_id: "emp-1", monthly_salary: 20000 },
      attendanceDays,
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-11-10",
    };

    const withDisabledKpi: PayrollCalculationInput = {
      ...baseInput,
      policy: {
        kpiIncentiveConfig: {
          ...DEFAULT_KPI_INCENTIVE_CONFIG,
          enabled: false,
        },
      },
      kpiSnapshot: {
        employeeId: "emp-1",
        employmentCategory: "full_time",
        evaluationMonthKey: "2026-10",
        periodFrom: "2026-10-01",
        periodTo: "2026-10-31",
        overallScore: 95,
        dataStatus: "complete",
        unavailableSources: [],
      },
    };

    const calcBase = calculateEmployeePayroll(baseInput);
    const calcDisabled = calculateEmployeePayroll(withDisabledKpi);

    expect(calcDisabled.grossPay).toBe(calcBase.grossPay);
    expect(calcDisabled.netPay).toBe(calcBase.netPay);
    expect(calcDisabled.netPay).toBe(20000);
    expect(calcDisabled.kpiIncentive).toBeUndefined();
    expect(computePayrollInputFingerprint(withDisabledKpi)).toBe(
      computePayrollInputFingerprint(baseInput)
    );
  });

  it("computes additive slab, fixed, and percent KPI incentives with caps and protects contractual base salary on low KPI", () => {
    const { attendanceDays } = buildFullAttendanceForMonth("2026-10");
    const baseInput: PayrollCalculationInput = {
      monthKey: "2026-10",
      employee: { id: "emp-1", full_name: "Asha Rao", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-1", employee_id: "emp-1", monthly_salary: 20000 },
      attendanceDays,
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-11-10",
    };

    // 1. Slab bonus (>=90 => ₹3,000, >=75 => ₹1,500)
    const slabCalc = calculateEmployeePayroll({
      ...baseInput,
      policy: {
        kpiIncentiveConfig: {
          ...DEFAULT_KPI_INCENTIVE_CONFIG,
          enabled: true,
          mode: "slab_bonus",
          maxIncentiveCap: 5000,
          slabs: [
            { minScore: 90, bonusAmount: 3000 },
            { minScore: 75, bonusAmount: 1500 },
          ],
        },
      },
      kpiSnapshot: {
        employeeId: "emp-1",
        employmentCategory: "full_time",
        evaluationMonthKey: "2026-10",
        periodFrom: "2026-10-01",
        periodTo: "2026-10-31",
        overallScore: 92,
        dataStatus: "complete",
        unavailableSources: [],
      },
    });
    expect(slabCalc.kpiIncentive?.enabled).toBe(true);
    expect(slabCalc.kpiIncentive?.applied).toBe(true);
    expect(slabCalc.kpiIncentive?.incentiveAmount).toBe(3000);
    expect(slabCalc.grossPay).toBe(23000);
    expect(slabCalc.netPay).toBe(23000);

    // 2. Percent of salary clamped by maxIncentiveCap (15% of 20000 = 3000, capped at 2500)
    const cappedPctCalc = calculateEmployeePayroll({
      ...baseInput,
      policy: {
        kpiIncentiveConfig: {
          ...DEFAULT_KPI_INCENTIVE_CONFIG,
          enabled: true,
          mode: "percent_of_salary",
          minScoreThreshold: 70,
          percentOfMonthlySalary: 15,
          maxIncentiveCap: 2500,
        },
      },
      kpiSnapshot: {
        employeeId: "emp-1",
        employmentCategory: "full_time",
        evaluationMonthKey: "2026-10",
        periodFrom: "2026-10-01",
        periodTo: "2026-10-31",
        overallScore: 84,
        dataStatus: "complete",
        unavailableSources: [],
      },
    });
    expect(cappedPctCalc.kpiIncentive?.incentiveAmount).toBe(2500);
    expect(cappedPctCalc.netPay).toBe(22500);

    // 3. Low KPI score NEVER reduces contractual base salary
    const lowKpiCalc = calculateEmployeePayroll({
      ...baseInput,
      policy: {
        kpiIncentiveConfig: {
          ...DEFAULT_KPI_INCENTIVE_CONFIG,
          enabled: true,
          mode: "fixed_bonus",
          minScoreThreshold: 75,
          fixedBonusAmount: 2000,
        },
      },
      kpiSnapshot: {
        employeeId: "emp-1",
        employmentCategory: "full_time",
        evaluationMonthKey: "2026-10",
        periodFrom: "2026-10-01",
        periodTo: "2026-10-31",
        overallScore: 42,
        dataStatus: "complete",
        unavailableSources: [],
      },
    });
    expect(lowKpiCalc.kpiIncentive?.applied).toBe(false);
    expect(lowKpiCalc.kpiIncentive?.incentiveAmount).toBe(0);
    expect(lowKpiCalc.netPay).toBe(20000);

    // 4. Formula line and PDF include KPI bonus cleanly when applied
    const formula = formatPayrollCalculationFormula({
      monthlySalary: 20000,
      divisorMode: slabCalc.divisorMode,
      divisorDays: slabCalc.divisorDays,
      dailyRate: slabCalc.dailyRate,
      payableWorkingDays: slabCalc.payableWorkingDays,
      scheduledWorkingDays: slabCalc.calendar.scheduledWorkingDays,
      eligibleWorkingDays: slabCalc.calendar.eligibleWorkingDays,
      isOpenPeriod: false,
      lopAmount: 0,
      otherDeductions: 0,
      kpiIncentiveAmount: slabCalc.kpiIncentive?.incentiveAmount,
      netPay: slabCalc.netPay,
      includeDailyRate: true,
    });
    expect(formula).toContain("KPI incentive");
    expect(formula).toContain("23,000");

    const pdfBytes = buildPayslipPdfBytes({
      employeeName: "Asha Rao",
      payrollMonth: "2026-10",
      runVersion: 1,
      status: "PAID",
      actualWorkedDays: slabCalc.actualWorkedDays,
      paidLeaveDays: 0,
      unpaidDays: 0,
      payableWorkingDays: slabCalc.payableWorkingDays,
      grossPay: slabCalc.grossPay,
      kpiIncentiveAmount: slabCalc.kpiIncentive?.incentiveAmount,
      totalDeductions: 0,
      netPay: slabCalc.netPay,
    });
    const pdfText = new TextDecoder().decode(pdfBytes);
    expect(pdfText).toContain("KPI Performance Incentive");
  });

  it("respects eligibleCategories, incompleteKpiHandling, and manual HR/Admin override bounds", () => {
    const { attendanceDays } = buildFullAttendanceForMonth("2026-10");
    const baseInput: PayrollCalculationInput = {
      monthKey: "2026-10",
      employee: { id: "emp-intern", full_name: "Intern Emp", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-i", employee_id: "emp-intern", monthly_salary: 10000 },
      attendanceDays,
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-11-10",
    };

    // Ineligible category receives 0 incentive cleanly
    const ineligible = calculateEmployeePayroll({
      ...baseInput,
      policy: {
        kpiIncentiveConfig: {
          ...DEFAULT_KPI_INCENTIVE_CONFIG,
          enabled: true,
          mode: "fixed_bonus",
          fixedBonusAmount: 2000,
          eligibleCategories: ["full_time"],
        },
      },
      kpiSnapshot: {
        employeeId: "emp-intern",
        employmentCategory: "intern",
        evaluationMonthKey: "2026-10",
        periodFrom: "2026-10-01",
        periodTo: "2026-10-31",
        overallScore: 95,
        dataStatus: "complete",
        unavailableSources: [],
      },
    });
    expect(ineligible.kpiIncentive?.incentiveAmount).toBe(0);
    expect(ineligible.kpiIncentive?.applied).toBe(false);
    expect(ineligible.kpiIncentive?.formulaNote).toContain(
      "Interns are permanently excluded from automatic KPI performance incentives"
    );
    expect(ineligible.netPay).toBe(10000);

    // Incomplete KPI flagged for review when incompleteKpiHandling === "flag_for_review"
    const flagged = calculateEmployeePayroll({
      ...baseInput,
      policy: {
        kpiIncentiveConfig: {
          ...DEFAULT_KPI_INCENTIVE_CONFIG,
          enabled: true,
          incompleteKpiHandling: "flag_for_review",
        },
      },
      kpiSnapshot: {
        employeeId: "emp-intern",
        employmentCategory: "full_time",
        evaluationMonthKey: "2026-10",
        periodFrom: "2026-10-01",
        periodTo: "2026-10-31",
        overallScore: null,
        dataStatus: "insufficient",
        unavailableSources: ["tasks"],
      },
    });
    expect(flagged.hasBlockingExceptions).toBe(true);
    expect(flagged.exceptions.some((e) => e.code === "KPI_DATA_INCOMPLETE")).toBe(true);

    // Negative manual override never deducts from base salary
    const clampedOverride = calculateEmployeePayroll({
      ...baseInput,
      policy: {
        kpiIncentiveConfig: {
          ...DEFAULT_KPI_INCENTIVE_CONFIG,
          enabled: true,
          incompleteKpiHandling: "skip_incentive",
        },
      },
      kpiSnapshot: {
        employeeId: "emp-intern",
        employmentCategory: "full_time",
        evaluationMonthKey: "2026-10",
        periodFrom: "2026-10-01",
        periodTo: "2026-10-31",
        overallScore: null,
        dataStatus: "insufficient",
        unavailableSources: [],
        manualOverrideAmount: -500,
        manualOverrideReason: "Invalid test",
      },
    });
    expect(clampedOverride.kpiIncentive?.incentiveAmount).toBe(0);
    expect(clampedOverride.netPay).toBe(10000);
  });

  it("enforces HR/Admin-only payroll settings/runs access, kpi_override immutability, and strict employee my-payslips isolation", async () => {
    const orgId = "org-alpha";
    const empId = "emp-alpha-1";
    const { attendanceDays } = buildFullAttendanceForMonth("2026-10");

    dbState.tables.employees.push({
      id: empId,
      organization_id: orgId,
      full_name: "Alpha Member",
      email: "alpha@corp.test",
      joined_on: "2026-01-01",
      status: "active",
      timezone: "Asia/Kolkata",
      employment_category: "full_time",
    });
    dbState.tables.payroll_profiles.push({
      id: "prof-a1",
      organization_id: orgId,
      employee_id: empId,
      monthly_salary: 25000,
      payment_method: "upi",
      upi_id: "alpha.member@okicici",
      effective_from: "2026-01-01",
      is_active: true,
      updated_at: "2026-10-01T00:00:00.000Z",
    });
    dbState.tables.attendance_days.push(
      ...attendanceDays.map((a) => ({
        ...a,
        organization_id: orgId,
        employee_id: empId,
      }))
    );

    mockComputeKpi.mockResolvedValue({
      employeeId: empId,
      periodStart: "2026-10-01",
      periodEnd: "2026-10-31",
      employeeType: "full_time",
      joinedOn: "2026-01-01",
      eligibleDaysElapsed: 26,
      hasElapsedEligibleDays: true,
      overallScore: 91,
      overallTarget: 90,
      dataStatus: "ok",
      sourceErrors: [],
      dataPointsCount: 5,
    });

    // 1. Non-admin/non-HR roles denied on /api/payroll/settings & /api/payroll/runs
    mockResolveTenantCaller.mockResolvedValueOnce({
      response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const denySettings = await getPayrollSettings(
      new NextRequest("http://localhost/api/payroll/settings?year=2026")
    );
    expect(denySettings.status).toBe(403);

    // 2. HR enables KPI incentives via PUT /api/payroll/settings
    mockResolveTenantCaller.mockResolvedValue({
      context: { userId: "hr-1", organizationId: orgId, role: "hr", email: "hr@corp.test" },
    });
    const saveSettingsRes = await putPayrollSettings(
      new NextRequest("http://localhost/api/payroll/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          year: 2026,
          divisorMode: "scheduled_working_days",
          weeklyOffDays: [0],
          kpiIncentiveConfig: normalizeKpiIncentiveConfig({
            enabled: true,
            mode: "slab_bonus",
            minScoreThreshold: 75,
            maxIncentiveCap: 5000,
            slabs: [
              { minScore: 90, bonusAmount: 3000 },
              { minScore: 75, bonusAmount: 1500 },
            ],
          }),
        }),
      })
    );
    expect(saveSettingsRes.status).toBe(200);
    const savedSettingsBody = await saveSettingsRes.json();
    expect(savedSettingsBody.policy.kpiIncentiveConfig.enabled).toBe(true);

    // 3. Reject negative override or missing audit reason
    const badOverrideRes = await postPayrollRun(
      new NextRequest("http://localhost/api/payroll/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "kpi_override",
          employeeId: empId,
          monthKey: "2026-10",
          kpiIncentiveOverride: { amount: -100, reason: "Negative" },
        }),
      })
    );
    expect(badOverrideRes.status).toBe(400);

    // 4. Valid HR override creates/updates DRAFT with kpi_incentive_amount persisted
    const validOverrideRes = await postPayrollRun(
      new NextRequest("http://localhost/api/payroll/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "kpi_override",
          employeeId: empId,
          monthKey: "2026-10",
          kpiIncentiveOverride: { amount: 2250, reason: "Q4 critical release bonus" },
        }),
      })
    );
    expect(validOverrideRes.status).toBe(200);
    const validOverrideBody = await validOverrideRes.json();
    expect(validOverrideBody.run.kpi_incentive_amount).toBe(2250);
    expect(validOverrideBody.run.net_pay).toBe(27250);
    expect(validOverrideBody.liveCalculation.kpiIncentive.isOverridden).toBe(true);

    // 5. Finalize run to PAID and confirm kpi_override returns 409 SNAPSHOT_IMMUTABLE
    dbState.tables.payroll_runs[0].status = "PAID";
    dbState.tables.payroll_runs[0].paid_at = "2026-11-05T10:00:00.000Z";
    dbState.tables.payroll_runs[0].payout_reference = "UTR-2026-1001";

    const immutableOverrideRes = await postPayrollRun(
      new NextRequest("http://localhost/api/payroll/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "kpi_override",
          employeeId: empId,
          monthKey: "2026-10",
          kpiIncentiveOverride: { amount: 5000, reason: "Attempt mutate paid snapshot" },
        }),
      })
    );
    expect(immutableOverrideRes.status).toBe(409);
    const immBody = await immutableOverrideRes.json();
    expect(immBody.code).toBe("SNAPSHOT_IMMUTABLE");

    // 6. Seed another org/employee paid run & check employee /api/payroll/my-payslips isolation & sanitization
    dbState.tables.payroll_runs.push({
      id: "run-other-emp",
      organization_id: orgId,
      employee_id: "emp-other",
      payroll_month: "2026-10",
      run_version: 1,
      status: "PAID",
      net_pay: 90000,
      gross_pay: 90000,
      total_deductions: 0,
      kpi_incentive_amount: 9000,
      masked_payment_destination: "Bank on file",
    });

    mockResolveTenantCaller.mockResolvedValueOnce({
      context: { userId: empId, organizationId: orgId, role: "employee", email: "alpha@corp.test" },
    });
    const myRes = await getMyPayslips(
      new NextRequest("http://localhost/api/payroll/my-payslips")
    );
    expect(myRes.status).toBe(200);
    const myBody = await myRes.json();
    expect(myBody.payslips).toHaveLength(1);
    expect(myBody.payslips[0].net_pay).toBe(27250);
    expect(myBody.payslips[0].calculation_breakdown.kpiIncentive.incentiveAmount).toBe(2250);
    expect(myBody.payslips[0].masked_payment_destination).not.toContain("alpha.member@okicici");
  });
});
