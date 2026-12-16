import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("server-only", () => ({}));

const {
  mockResolveTenantCaller,
  mockRequireApprovedUser,
  mockVerifyAdminRouteCaller,
  mockComputeKpi,
  mockNotify,
  dbState,
} = vi.hoisted(() => ({
  mockResolveTenantCaller: vi.fn(),
  mockRequireApprovedUser: vi.fn(),
  mockVerifyAdminRouteCaller: vi.fn(),
  mockComputeKpi: vi.fn(),
  mockNotify: vi.fn(async () => ({ success: true, inAppCount: 1, emailCount: 0 })),
  dbState: {
    tables: {} as Record<string, any[]>,
  },
}));

vi.mock("@/features/auth/tenant-context", () => ({
  resolveTenantCaller: mockResolveTenantCaller,
  verifyTargetEmployeeInOrg: vi.fn(async (context: any, targetId: string) => {
    const emp = (dbState.tables.employees || []).find(
      (e) => e.id === targetId && e.organization_id === context.organizationId
    );
    if (!emp) {
      return {
        allowed: false,
        response: NextResponse.json(
          { error: "Target employee does not belong to your active organization." },
          { status: 403 }
        ),
      };
    }
    return { allowed: true, employee: emp };
  }),
}));

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: mockRequireApprovedUser,
}));

vi.mock("@/features/auth/admin-guard", () => ({
  verifyAdminRouteCaller: mockVerifyAdminRouteCaller,
}));

vi.mock("@/features/kpi/compute", () => ({
  computeKpi: mockComputeKpi,
}));

vi.mock("@/features/notifications/notify", () => ({
  notify: mockNotify,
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

    const execute = () => {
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
          const idx = list.findIndex((r) => row.id && r.id === row.id);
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
          return orderAsc
            ? String(av ?? "").localeCompare(String(bv ?? ""))
            : String(bv ?? "").localeCompare(String(av ?? ""));
        });
      }
      if (maxLimit !== null) matched = matched.slice(0, maxLimit);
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
      ilike: (col: string, val: string) => {
        const prefix = String(val || "").replace(/%$/, "").toLowerCase();
        filters.push((r) => String(r[col] ?? "").toLowerCase().startsWith(prefix));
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
        const res = execute();
        return Array.isArray(res.data)
          ? { data: res.data[0] || null, error: res.error }
          : res;
      },
      maybeSingle: async () => {
        const res = execute();
        return Array.isArray(res.data)
          ? { data: res.data[0] || null, error: res.error }
          : res;
      },
      then: (resolve: any) => resolve(execute()),
    };
    return chain;
  };

  return {
    getAdminClient: () => ({ from }),
    supabaseAdmin: { from },
    isSupabaseAdminConfigured: () => true,
  };
});

import { resolvePayrollMonthCalendar } from "@/features/payroll/engine";
import { GET as getEmployeeDetail } from "@/app/api/employees/[id]/route";
import { POST as postTaskNotify } from "@/app/api/tasks/notify/route";
import { PUT as putPayrollSettings } from "@/app/api/payroll/settings/route";
import { POST as postPayrollRun } from "@/app/api/payroll/runs/route";
import { GET as getMyPayslips } from "@/app/api/payroll/my-payslips/route";
import { normalizeKpiIncentiveConfig } from "@/features/payroll/server/payroll-data-loader";

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EMP_A = "11111111-1111-4111-8111-111111111111";
const MGR_A = "22222222-2222-4222-8222-222222222222";
const HR_A = "33333333-3333-4333-8333-333333333333";
const ADMIN_B = "44444444-4444-4444-8444-444444444444";
const EMP_B = "55555555-5555-4555-8555-555555555555";

describe("Phase 11 & 12: Multi-Organization Cross-Module Lifecycle & Strict Tenant Isolation", () => {
  beforeEach(() => {
    const octCal = resolvePayrollMonthCalendar({
      monthKey: "2026-10",
      employee: { id: "org", full_name: "Org", joined_on: "2026-01-01" },
      holidays: [],
    });

    dbState.tables = {
      employees: [
        {
          id: EMP_A,
          organization_id: ORG_A,
          full_name: "Alpha Engineer",
          email: "eng@alpha.test",
          manager_id: MGR_A,
          joined_on: "2026-01-01",
          status: "active",
          timezone: "Asia/Kolkata",
          employment_category: "full_time",
          monthly_salary: 30000,
          emergency_contact: "9999988888",
        },
        {
          id: EMP_B,
          organization_id: ORG_B,
          full_name: "Beta Intern",
          email: "intern@beta.test",
          joined_on: "2026-01-01",
          status: "active",
          timezone: "Asia/Kolkata",
          employment_category: "intern",
          monthly_salary: 12000,
          emergency_contact: "7777766666",
        },
      ],
      organization_members: [
        { user_id: EMP_A, organization_id: ORG_A, role: "employee", status: "active" },
        { user_id: MGR_A, organization_id: ORG_A, role: "manager", status: "active" },
        { user_id: HR_A, organization_id: ORG_A, role: "hr", status: "active" },
        { user_id: EMP_B, organization_id: ORG_B, role: "employee", status: "active" },
        { user_id: ADMIN_B, organization_id: ORG_B, role: "admin", status: "active" },
      ],
      payroll_profiles: [
        {
          id: "prof-a",
          organization_id: ORG_A,
          employee_id: EMP_A,
          monthly_salary: 30000,
          payment_method: "upi",
          upi_id: "alpha.eng@okicici",
          effective_from: "2026-01-01",
          is_active: true,
          updated_at: "2026-10-01T00:00:00.000Z",
        },
        {
          id: "prof-b",
          organization_id: ORG_B,
          employee_id: EMP_B,
          monthly_salary: 12000,
          payment_method: "net_banking",
          bank_name: "HDFC Bank",
          bank_account_number: "998877665544",
          effective_from: "2026-01-01",
          is_active: true,
          updated_at: "2026-10-01T00:00:00.000Z",
        },
      ],
      payroll_policies: [],
      payroll_runs: [],
      attendance_days: [
        ...octCal.scheduledWorkingDates.map((d, i) => ({
          id: `att-a-${i}`,
          organization_id: ORG_A,
          employee_id: EMP_A,
          work_date: d,
          status: "present",
          total_minutes: 480,
        })),
        ...octCal.scheduledWorkingDates.map((d, i) => ({
          id: `att-b-${i}`,
          organization_id: ORG_B,
          employee_id: EMP_B,
          work_date: d,
          status: "present",
          total_minutes: 480,
        })),
      ],
      attendance_sessions: [],
      leave_requests: [],
      leave_balances: [],
      regularization_requests: [],
      holidays: [],
      company_days_off: [],
      onboarding_profiles: [
        {
          user_id: EMP_A,
          organization_id: ORG_A,
          personal_email: "eng@alpha.test",
          pan_number: "ABCDE1234F",
        },
      ],
      onboarding_documents: [
        { id: "doc-a-1", user_id: EMP_A, organization_id: ORG_A, doc_type: "pan_card" },
      ],
      employee_career_history: [],
      employee_internships: [],
      permissions: [],
      departments: [],
      job_titles: [],
      tasks: [
        {
          id: "task-a-1",
          organization_id: ORG_A,
          title: "Alpha Production Security Signoff",
          assignee_id: EMP_A,
          status: "done",
        },
      ],
      audit_logs: [],
      notifications: [],
    };

    mockResolveTenantCaller.mockReset();
    mockRequireApprovedUser.mockReset();
    mockVerifyAdminRouteCaller.mockReset();
    mockComputeKpi.mockReset();
    mockNotify.mockClear();
  });

  it("isolates employee 360 PII across managers & organizations and blocks cross-tenant task/payroll actions", async () => {
    // 1a. Scoped Manager in Org A sees direct report basic profile ONLY (monthly_salary, onboarding, documents redacted)
    mockRequireApprovedUser.mockResolvedValueOnce({
      user: { id: MGR_A, email: "mgr@alpha.test" },
      organizationId: ORG_A,
      role: "manager",
      supabase: { from: () => {} },
    });
    const mgrRes = await getEmployeeDetail(
      new NextRequest(`http://localhost/api/employees/${EMP_A}`),
      { params: { id: EMP_A } }
    );
    expect(mgrRes.status).toBe(200);
    const mgrBody = await mgrRes.json();
    expect(mgrBody.employee.monthly_salary).toBeNull();
    expect(mgrBody.employee.emergency_contact).toBeNull();
    expect(mgrBody.onboarding).toBeNull();
    expect(mgrBody.documents).toEqual([]);

    // 1b. Admin in Org B cannot read Org A's employee (404 org-scoped lookup)
    mockRequireApprovedUser.mockResolvedValueOnce({
      user: { id: ADMIN_B, email: "admin@beta.test" },
      organizationId: ORG_B,
      role: "admin",
      supabase: { from: () => {} },
    });
    const crossEmpRes = await getEmployeeDetail(
      new NextRequest(`http://localhost/api/employees/${EMP_A}`),
      { params: { id: EMP_A } }
    );
    expect(crossEmpRes.status).toBe(404);

    // 1c. Admin in Org B cannot trigger task notifications for Org A task (404)
    mockRequireApprovedUser.mockResolvedValueOnce({
      user: { id: ADMIN_B, email: "admin@beta.test" },
      organizationId: ORG_B,
      role: "admin",
      supabase: { from: () => {} },
    });
    const crossTaskNotifyRes = await postTaskNotify(
      new NextRequest("http://localhost/api/tasks/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "assigned",
          taskId: "task-a-1",
          taskTitle: "Alpha Task",
          recipientUserIds: [EMP_A],
        }),
      })
    );
    expect(crossTaskNotifyRes.status).toBe(404);
    expect(mockNotify).not.toHaveBeenCalled();

    // 1d. Admin in Org B cannot calculate or access Org A employee's payroll (403)
    mockResolveTenantCaller.mockResolvedValueOnce({
      context: { userId: ADMIN_B, organizationId: ORG_B, role: "admin", email: "admin@beta.test" },
    });
    const crossPayrollRes = await postPayrollRun(
      new NextRequest("http://localhost/api/payroll/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "calculate",
          employeeId: EMP_A,
          monthKey: "2026-10",
        }),
      })
    );
    expect(crossPayrollRes.status).toBe(403);
  });

  it("runs independent per-org opt-in KPI-to-Payroll settlement and isolates published payslips", async () => {
    mockComputeKpi.mockImplementation(async (empId: string) => ({
      employeeId: empId,
      periodStart: "2026-10-01",
      periodEnd: "2026-10-31",
      employeeType: "full_time",
      joinedOn: "2026-01-01",
      eligibleDaysElapsed: 27,
      hasElapsedEligibleDays: true,
      overallScore: 92,
      overallTarget: 90,
      dataStatus: "ok",
      sourceErrors: [],
      dataPointsCount: 8,
    }));

    // 1. Org A HR opts into KPI incentives (+3,000 tier for >= 90%)
    mockResolveTenantCaller.mockResolvedValue({
      context: { userId: HR_A, organizationId: ORG_A, role: "hr", email: "hr@alpha.test" },
    });
    const orgASettingsRes = await putPayrollSettings(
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
    expect(orgASettingsRes.status).toBe(200);

    // Calculate Org A employee -> 30,000 + 3,000 = 33,000
    const calcARes = await postPayrollRun(
      new NextRequest("http://localhost/api/payroll/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "calculate",
          employeeId: EMP_A,
          monthKey: "2026-10",
        }),
      })
    );
    expect(calcARes.status).toBe(200);
    const calcABody = await calcARes.json();
    expect(calcABody.run.kpi_incentive_amount).toBe(3000);
    expect(calcABody.run.net_pay).toBe(33000);

    // Mark Org A run published/paid
    const runA = dbState.tables.payroll_runs.find((r) => r.employee_id === EMP_A);
    runA.status = "PAID";
    runA.payout_reference = "UTR-ALPHA-001";
    runA.paid_at = "2026-11-05T10:00:00.000Z";

    // 2. Org B keeps default disabled KPI incentives -> calculates pure contractual 12,000
    mockResolveTenantCaller.mockResolvedValue({
      context: { userId: ADMIN_B, organizationId: ORG_B, role: "admin", email: "admin@beta.test" },
    });
    const calcBRes = await postPayrollRun(
      new NextRequest("http://localhost/api/payroll/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "calculate",
          employeeId: EMP_B,
          monthKey: "2026-10",
        }),
      })
    );
    expect(calcBRes.status).toBe(200);
    const calcBBody = await calcBRes.json();
    expect(Number(calcBBody.run.kpi_incentive_amount ?? 0)).toBe(0);
    expect(calcBBody.run.net_pay).toBe(12000);
    expect(calcBBody.liveCalculation.kpiIncentive).toBeUndefined();

    const runB = dbState.tables.payroll_runs.find((r) => r.employee_id === EMP_B);
    runB.status = "PAID";
    runB.payout_reference = "UTR-BETA-001";
    runB.paid_at = "2026-11-05T10:00:00.000Z";

    // 3. Each employee fetches My Payslips -> strictly isolated, raw UPI/bank hidden
    mockResolveTenantCaller.mockResolvedValueOnce({
      context: { userId: EMP_A, organizationId: ORG_A, role: "employee", email: "eng@alpha.test" },
    });
    const slipARes = await getMyPayslips(
      new NextRequest("http://localhost/api/payroll/my-payslips")
    );
    expect(slipARes.status).toBe(200);
    const slipABody = await slipARes.json();
    expect(slipABody.payslips).toHaveLength(1);
    expect(slipABody.payslips[0].net_pay).toBe(33000);
    expect(slipABody.payslips[0].calculation_breakdown.kpiIncentive.incentiveAmount).toBe(3000);
    expect(slipABody.payslips[0].masked_payment_destination).not.toContain("alpha.eng@okicici");

    mockResolveTenantCaller.mockResolvedValueOnce({
      context: { userId: EMP_B, organizationId: ORG_B, role: "employee", email: "intern@beta.test" },
    });
    const slipBRes = await getMyPayslips(
      new NextRequest("http://localhost/api/payroll/my-payslips")
    );
    expect(slipBRes.status).toBe(200);
    const slipBBody = await slipBRes.json();
    expect(slipBBody.payslips).toHaveLength(1);
    expect(slipBBody.payslips[0].net_pay).toBe(12000);
    expect(slipBBody.payslips[0].calculation_breakdown.kpiIncentive).toBeNull();
    expect(slipBBody.payslips[0].masked_payment_destination).not.toContain("998877665544");
  });
});
