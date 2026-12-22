import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const { mockState, mockSsrClient, mockAdminClient } = vi.hoisted(() => {
  const mockState = {
    user: {
      id: "admin-user-1",
      email: "admin@zenxea.com",
      app_metadata: { user_role: "admin" },
      user_metadata: {},
    } as any,
    adminConfigured: true,
    adminMembersError: null as any,
    adminMembersRows: [] as any[],
    ssrMembersError: null as any,
    ssrMembersRows: [] as any[],
    employeeMissing: false,
    payrollProfiles: [] as any[],
    payrollProfilesError: null as any,
    payrollRuns: [] as any[],
    directoryEmployees: [
      {
        id: "emp-1",
        full_name: "Ashok Kumar",
        email: "ashok@zenxea.com",
        joined_on: "2026-01-01",
        status: "active",
        departments: { name: "Engineering" },
        job_titles: { title_name: "Software Engineer" },
      },
    ] as any[],
  };

  function makeQuery(source: "admin" | "ssr", table: string) {
    let filters: Record<string, any> = {};
    const q: any = {
      select: vi.fn(() => q),
      eq: vi.fn((col: string, val: any) => {
        filters[col] = val;
        return q;
      }),
      in: vi.fn(() => q),
      order: vi.fn(() => q),
      limit: vi.fn(() => q),
      maybeSingle: vi.fn(async () => {
        if (table === "employees") {
          if (mockState.employeeMissing) {
            return { data: null, error: null };
          }
          return {
            data: {
              id: mockState.user.id,
              organization_id: filters.organization_id || "org-1",
              full_name: "Payroll Admin",
              status: "active",
            },
            error: null,
          };
        }
        if (table === "user_roles") {
          return { data: { role: "admin" }, error: null };
        }
        if (table === "organizations") {
          return { data: { id: "org-1", name: "Zenxea", status: "active" }, error: null };
        }
        if (table === "onboarding_profiles") {
          return { data: { status: "approved" }, error: null };
        }
        if (table === "payroll_policies") {
          return { data: null, error: null };
        }
        return { data: null, error: null };
      }),
      then: (resolve: any) => {
        if (table === "organization_members") {
          const err =
            source === "admin" ? mockState.adminMembersError : mockState.ssrMembersError;
          const rows =
            source === "admin" ? mockState.adminMembersRows : mockState.ssrMembersRows;
          return Promise.resolve({ data: err ? [] : rows, error: err }).then(resolve);
        }
        if (table === "employees") {
          return Promise.resolve({ data: mockState.directoryEmployees, error: null }).then(resolve);
        }
        if (table === "payroll_profiles") {
          return Promise.resolve({
            data: mockState.payrollProfilesError ? null : mockState.payrollProfiles,
            error: mockState.payrollProfilesError,
          }).then(resolve);
        }
        if (table === "payroll_runs") {
          return Promise.resolve({
            data: mockState.payrollRuns,
            error: null,
          }).then(resolve);
        }
        if (table === "onboarding_profiles") {
          return Promise.resolve({ data: [], error: null }).then(resolve);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve);
      },
    };
    return q;
  }

  const mockSsrClient = {
    auth: {
      getUser: vi.fn(async () => ({ data: { user: mockState.user }, error: null })),
      mfa: {
        getAuthenticatorAssuranceLevel: vi.fn(async () => ({
          data: { currentLevel: "aal1" },
        })),
      },
    },
    from: vi.fn((table: string) => makeQuery("ssr", table)),
  };

  const mockAdminClient = {
    auth: {
      getUser: vi.fn(async () => ({ data: { user: mockState.user }, error: null })),
    },
    from: vi.fn((table: string) => makeQuery("admin", table)),
  };

  return { mockState, mockSsrClient, mockAdminClient };
});

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => mockSsrClient),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(() => mockSsrClient),
}));

vi.mock("@/lib/supabase/admin", () => ({
  isSupabaseAdminConfigured: vi.fn(() => mockState.adminConfigured),
  getAdminClient: vi.fn(() => mockAdminClient),
  supabaseAdmin: mockAdminClient,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(() => ({
    getAll: vi.fn(() => []),
    get: vi.fn(() => undefined),
  })),
}));

import { GET } from "@/app/api/payroll/directory/route";
import {
  formatDaysWorkedSubtext,
  formatPayrollDivisorLabel,
  getPayrollScheduleDisplay,
  getSalaryProfilePolicyPreview,
  getVerifiedProviderReference,
  groupPayrollExceptionsForDisplay,
  isPayslipPublishedToEmployee,
  isSyntheticInternalPayoutReference,
  normalizePayrollDepartmentLabel,
  splitPayrollLopAndDeductions,
} from "@/features/payroll/mock-data";
import { fetchPublishedEmployeePayslips } from "@/features/payroll/persistence";
import {
  initiatePayrollPayout,
  reconcilePayrollPayout,
} from "@/features/payroll/server/payout-reconciliation";
import {
  calculateEmployeePayroll,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine";

describe("GET /api/payroll/directory organization membership resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.adminConfigured = true;
    mockState.adminMembersError = null;
    mockState.adminMembersRows = [];
    mockState.ssrMembersError = null;
    mockState.ssrMembersRows = [];
    mockState.employeeMissing = false;
    mockState.user = {
      id: "admin-user-1",
      email: "admin@zenxea.com",
      app_metadata: { user_role: "admin" },
      user_metadata: {},
    };
    mockState.directoryEmployees = [
      {
        id: "emp-1",
        full_name: "Ashok Kumar",
        email: "ashok@zenxea.com",
        joined_on: "2026-01-01",
        status: "active",
        departments: { name: "Engineering" },
        job_titles: { title_name: "Software Engineer" },
      },
    ];
    mockState.payrollProfiles = [];
    mockState.payrollProfilesError = null;
    mockState.payrollRuns = [];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("recovers via caller SSR client when supabaseAdmin membership query fails with an API key/config error", async () => {
    mockState.adminConfigured = false;
    mockState.adminMembersError = {
      code: "SUPABASE_ADMIN_NOT_CONFIGURED",
      message: "Service role key not configured",
    };
    mockState.ssrMembersRows = [
      {
        organization_id: "org-1",
        role: "admin",
        status: "active",
        organizations: { id: "org-1", name: "Zenxea", status: "active" },
      },
    ];

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.employees).toHaveLength(1);
    expect(body.employees[0].fullName).toBe("Ashok Kumar");
  });

  it("permits invited, mixed-case, or null-status organization_members rows for HR/Admin", async () => {
    mockState.adminMembersRows = [
      {
        organization_id: "org-1",
        role: "HR",
        status: "invited",
        organizations: { id: "org-1", name: "Zenxea", status: "active" },
      },
    ];

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.employees).toHaveLength(1);
  });

  it("rejects suspended memberships cleanly with 403", async () => {
    mockState.adminMembersRows = [
      {
        organization_id: "org-1",
        role: "admin",
        status: "suspended",
        organizations: { id: "org-1", name: "Zenxea", status: "active" },
      },
    ];

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error).toMatch(/suspended or inactive/i);
  });

  it("surfaces database/query errors as 500 instead of misleading 403 when both clients error", async () => {
    mockState.adminMembersError = { code: "PGRST301", message: "Invalid API key" };
    mockState.ssrMembersError = { code: "PGRST301", message: "Invalid API key" };

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body.error).toMatch(/Database error while verifying organization membership/i);
  });

  it("fails closed with 403 when caller genuinely has zero organization memberships", async () => {
    mockState.adminMembersRows = [];

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error).toMatch(/no active organization membership found/i);
  });

  it("resolves active org admin in production from employees + user_roles when organization_members has zero rows", async () => {
    vi.stubEnv("NODE_ENV", "production");
    mockState.adminMembersRows = [];

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.employees).toHaveLength(1);
  });

  it("derives monthly salary from latest payroll_runs snapshot when payroll_profiles row is absent", async () => {
    mockState.adminMembersRows = [
      {
        organization_id: "org-1",
        role: "admin",
        status: "active",
        organizations: { id: "org-1", name: "Zenxea", status: "active" },
      },
    ];
    mockState.payrollProfiles = [];
    mockState.payrollRuns = [
      {
        employee_id: "emp-1",
        status: "PAID",
        payroll_month: "2026-11",
        run_version: 1,
        updated_at: "2026-12-01T10:00:00Z",
        calculation_breakdown: {
          dailyRate: 1166.67,
          divisorDays: 30,
          netPay: 33250,
        },
      },
    ];

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.employees[0].profile.monthlySalary).toBe(35000);
  });

  it("ignores DRAFT payroll_runs when payroll_profiles row is absent (keeps monthlySalary=0 and updatedAt='Not configured')", async () => {
    mockState.adminMembersRows = [
      {
        organization_id: "org-1",
        role: "admin",
        status: "active",
        organizations: { id: "org-1", name: "Zenxea", status: "active" },
      },
    ];
    mockState.payrollProfiles = [];
    mockState.payrollRuns = [
      {
        employee_id: "emp-1",
        status: "DRAFT",
        payroll_month: "2026-11",
        run_version: 1,
        updated_at: "2026-12-05T10:00:00Z",
        calculation_breakdown: {
          monthlySalary: 12000,
          dailyRate: 500,
          divisorDays: 24,
          netPay: 12000,
        },
      },
    ];

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.employees[0].profile.monthlySalary).toBe(0);
    expect(body.employees[0].profile.updatedAt).toBe("Not configured");
  });

  it("prefers saved payroll_profiles.monthly_salary over historical payroll_runs snapshots", async () => {
    mockState.adminMembersRows = [
      {
        organization_id: "org-1",
        role: "admin",
        status: "active",
        organizations: { id: "org-1", name: "Zenxea", status: "active" },
      },
    ];
    mockState.payrollProfiles = [
      {
        id: "prof-1",
        organization_id: "org-1",
        employee_id: "emp-1",
        monthly_salary: "42000.00",
        payment_method: "net_banking",
        updated_at: "2026-12-07T00:00:00Z",
      },
    ];
    mockState.payrollRuns = [
      {
        employee_id: "emp-1",
        payroll_month: "2026-11",
        run_version: 1,
        calculation_breakdown: {
          monthlySalary: 35000,
          dailyRate: 1166.67,
          divisorDays: 30,
        },
      },
    ];

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.employees[0].profile.monthlySalary).toBe(42000);
  });

  it("surfaces payroll_profiles query errors as 500 instead of silently showing Salary not set", async () => {
    mockState.adminMembersRows = [
      {
        organization_id: "org-1",
        role: "admin",
        status: "active",
        organizations: { id: "org-1", name: "Zenxea", status: "active" },
      },
    ];
    mockState.payrollProfilesError = {
      code: "42501",
      message: "permission denied for table payroll_profiles",
    };

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body.error).toMatch(/permission denied for table payroll_profiles/i);
  });

  it("loads local dev demo payroll employees for Aadhithya Raavanan when NEXT_PUBLIC_DEMO_MODE=true in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true");
    mockState.user = {
      id: "952a33f0-3af4-4a69-a382-26fef3b7fa11",
      email: "aadhithya.raavanan@gmail.com",
      app_metadata: { user_role: "admin" },
      user_metadata: { full_name: "Aadhithya Raavanan" },
    };
    mockState.adminMembersRows = [];
    mockState.employeeMissing = true;
    mockState.directoryEmployees = [];

    const req = new NextRequest("http://localhost:3000/api/payroll/directory");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.employees.length).toBeGreaterThanOrEqual(5);
    expect(body.employees[0].fullName).toBe("KPI Tasks Test Employee");
    expect(body.employees[0].profile.monthlySalary).toBe(35000);
  });

  it("formats DAYS WORKED subtext using only the active policy divisor (no mixed scheduled-day wording)", () => {
    expect(
      formatPayrollDivisorLabel({ divisorMode: "30_days", divisorDays: 30 })
    ).toBe("30d divisor");
    expect(
      formatDaysWorkedSubtext({
        payableWorkingDays: 23.5,
        divisorMode: "30_days",
        divisorDays: 30,
      })
    ).toBe("23.5d payable · 30d divisor");
    expect(
      formatDaysWorkedSubtext({
        payableWorkingDays: 0,
        divisorMode: "30_days",
        divisorDays: 30,
      })
    ).toBe("0d payable · 30d divisor");
    expect(
      formatDaysWorkedSubtext({
        payableWorkingDays: 24,
        divisorMode: "calendar_days",
        divisorDays: 30,
      })
    ).not.toMatch(/sched/i);
    expect(
      formatDaysWorkedSubtext({
        payableWorkingDays: 23.5,
        divisorMode: "scheduled_working_days",
        divisorDays: 25,
      })
    ).toBe("23.5d payable · 25d sched divisor");
  });

  it("separates Loss of Pay (LOP) from fixed/statutory deductions in calculator and UI split helper", () => {
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: {
        id: "emp-lop-test",
        full_name: "KPI Tasks Test Employee",
        joined_on: "2026-01-01",
      },
      holidays: [],
    });

    const attendanceDays = cal.scheduledWorkingDates.map((d, idx) => ({
      id: `att-${idx}`,
      work_date: d,
      status: idx === 0 ? "absent" : idx === 1 ? "half_day" : "present",
      total_minutes: idx === 0 ? 0 : idx === 1 ? 240 : 480,
    }));

    const lopOnly = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: {
        id: "emp-lop-test",
        full_name: "KPI Tasks Test Employee",
        joined_on: "2026-01-01",
      },
      salaryProfile: {
        id: "prof-lop",
        employee_id: "emp-lop-test",
        monthly_salary: 35000,
      },
      attendanceDays,
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      policy: { divisorMode: "30_days" },
    });

    expect(lopOnly.unpaidDays).toBe(1.5);
    expect(lopOnly.lopAmount).toBe(1750);
    expect(lopOnly.otherDeductionsTotal).toBe(0);
    expect(lopOnly.netPay).toBe(33250);
    expect(
      splitPayrollLopAndDeductions({
        totalDeductions: lopOnly.totalDeductions,
        lopAmount: lopOnly.lopAmount,
        otherDeductionsTotal: lopOnly.otherDeductionsTotal,
        unpaidDays: lopOnly.unpaidDays,
        dailyRate: lopOnly.dailyRate,
        deductions: lopOnly.deductions,
      })
    ).toEqual({ lopAmount: 1750, otherDeductions: 0 });

    const withOtherDed = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: {
        id: "emp-lop-test",
        full_name: "KPI Tasks Test Employee",
        joined_on: "2026-01-01",
      },
      salaryProfile: {
        id: "prof-lop",
        employee_id: "emp-lop-test",
        monthly_salary: 35000,
        fixed_deductions: [{ code: "PT", label: "Professional Tax", amount: 200 }],
      },
      attendanceDays,
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      policy: { divisorMode: "30_days" },
    });

    expect(withOtherDed.lopAmount).toBe(1750);
    expect(withOtherDed.otherDeductionsTotal).toBe(200);
    expect(withOtherDed.totalDeductions).toBe(1950);
    expect(withOtherDed.netPay).toBe(33050);
    expect(
      splitPayrollLopAndDeductions({
        totalDeductions: 1950,
        unpaidDays: 1.5,
        dailyRate: 1166.67,
        deductions: [{ code: "UNPAID_DAYS", amount: 1750 }, { code: "PT", amount: 200 }],
      })
    ).toEqual({ lopAmount: 1750, otherDeductions: 200 });
  });

  it("blocks synthetic internal references like UPI-202611-EMP002 from marking runs PAID and requires verified provider Txn IDs", async () => {
    expect(isSyntheticInternalPayoutReference("UPI-202611-EMP002")).toBe(true);
    expect(isSyntheticInternalPayoutReference("PAY-202610-001")).toBe(true);
    expect(isSyntheticInternalPayoutReference("DEMO-UTR-123456")).toBe(true);
    expect(isSyntheticInternalPayoutReference("432198765432")).toBe(false);
    expect(
      getVerifiedProviderReference({
        status: "PAYOUT_PENDING",
        payoutReference: "432198765432",
      })
    ).toBeNull();
    expect(
      getVerifiedProviderReference({
        status: "PAID",
        payoutReference: "UPI-202611-EMP002",
      })
    ).toBeNull();
    expect(
      getVerifiedProviderReference({
        status: "PAID",
        payoutReference: "432198765432",
      })
    ).toBe("432198765432");

    const runRow: any = {
      id: "run-step5",
      organization_id: "org-1",
      employee_id: "emp-1",
      payroll_month: "2026-11",
      run_version: 1,
      status: "APPROVED",
      net_pay: 33250,
      payment_method: "upi",
      payout_idempotency_key: null,
      payout_reference: null,
      created_by: "admin-1",
    };
    const db: any = {
      from: (table: string) => {
        let pendingUpdate: any = null;
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          update: (patch: any) => {
            pendingUpdate = patch;
            return chain;
          },
          insert: () => chain,
          single: async () => {
            if (table === "payroll_runs" && pendingUpdate) {
              Object.assign(runRow, pendingUpdate);
              return { data: { ...runRow }, error: null };
            }
            return { data: { ...runRow }, error: null };
          },
          maybeSingle: async () => ({ data: { ...runRow }, error: null }),
          then: (resolve: any) => resolve({ data: [{ ...runRow }], error: null }),
        };
        return chain;
      },
    };

    const initRes = await initiatePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-step5",
      actorId: "admin-1",
    });
    expect(initRes.ok).toBe(true);
    if (initRes.ok) {
      expect(initRes.run.status).toBe("PAYOUT_PENDING");
      expect(initRes.run.payout_reference).toBeNull();
    }

    const fakeRefRes = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-step5",
      actorId: "verifier-other-1",
      providerStatus: "SETTLED",
      paymentReference: "UPI-202611-EMP002",
      settledAmount: 33250,
    });
    expect(fakeRefRes.ok).toBe(true);
    if (fakeRefRes.ok) {
      expect(fakeRefRes.run.status).toBe("RECONCILIATION_REQUIRED");
      expect(fakeRefRes.run.payout_reference).toBeNull();
    }

    const verifiedRes = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-step5",
      actorId: "verifier-other-1",
      providerStatus: "SETTLED",
      paymentReference: "432198765432",
      settledAmount: 33250,
    });
    expect(verifiedRes.ok).toBe(true);
    if (verifiedRes.ok) {
      expect(verifiedRes.run.status).toBe("PAID");
      expect(verifiedRes.run.payout_reference).toBe("432198765432");
    }
  });

  it("groups noisy per-day exceptions per employee, strips raw UUIDs, and keeps direct source links", () => {
    const empUuid = "11111111-1111-4111-8111-000000000001";
    const leaveUuid = "22222222-2222-4222-8222-000000000002";
    const noisy = [
      {
        code: "MISSING_SALARY_PROFILE",
        severity: "blocking" as const,
        message: `Active salary profile with positive monthly_salary is missing for employee ${empUuid}.`,
        sourceHref: `/payroll?tab=profiles&employee_id=${empUuid}`,
        sourceLabel: "Configure Salary Profile",
      },
      ...Array.from({ length: 12 }, (_, idx) => ({
        code: "MISSING_ATTENDANCE",
        severity: "warning" as const,
        date: `2026-11-${String(idx + 2).padStart(2, "0")}`,
        message: `Missing attendance record on scheduled working day 2026-11-${String(idx + 2).padStart(2, "0")}.`,
        sourceHref: `/attendance?employee_id=${empUuid}`,
        sourceLabel: "Fix Attendance Record",
      })),
      {
        code: "PENDING_LEAVE",
        severity: "warning" as const,
        date: "2026-11-15",
        message: `Pending CL leave request (${leaveUuid}) overlaps 2026-11-15.`,
        sourceHref: `/hr/leave?employee_id=${empUuid}`,
        sourceLabel: "Review Leave Request",
      },
    ];

    const grouped = groupPayrollExceptionsForDisplay(noisy, "KPI Tasks Test Employee");
    expect(grouped).toHaveLength(3);
    expect(grouped[0].employeeName).toBe("KPI Tasks Test Employee");
    expect(grouped[0].summary).not.toContain(empUuid);
    expect(grouped[0].sourceLabel).toBe("Configure Salary Profile");

    expect(grouped[1].count).toBe(12);
    expect(grouped[1].summary).toContain("12 scheduled day(s)");
    expect(grouped[1].sourceHref).toContain(`/attendance?employee_id=${empUuid}`);

    expect(grouped[2].summary).not.toContain(leaveUuid);
    expect(grouped[2].sourceLabel).toBe("Review Leave Request");
  });

  it("hides payout date and expected settlement on draft, blocked/NEEDS_REVIEW, and zero-pay runs, showing them only when approved/payout-eligible", () => {
    const blocked = getPayrollScheduleDisplay({
      status: "NEEDS_REVIEW",
      netPay: 0,
      hasBlockingExceptions: true,
      expectedPayoutDate: "2026-12-07",
    });
    expect(blocked.showPayoutDate).toBe(false);
    expect(blocked.shortStatusLabel).toMatch(/Blocked/i);
    expect(blocked.detailLabel).not.toMatch(/Expected settlement/i);

    const zeroPay = getPayrollScheduleDisplay({
      status: "APPROVED",
      netPay: 0,
      hasBlockingExceptions: false,
      expectedPayoutDate: "2026-12-07",
    });
    expect(zeroPay.showPayoutDate).toBe(false);
    expect(zeroPay.shortStatusLabel).toMatch(/No payout scheduled/i);

    const draft = getPayrollScheduleDisplay({
      status: "DRAFT",
      netPay: 33250,
      hasBlockingExceptions: false,
      expectedPayoutDate: "2026-12-07",
    });
    expect(draft.showPayoutDate).toBe(false);
    expect(draft.shortStatusLabel).toMatch(/Pending approval/i);
    expect(draft.detailLabel).not.toMatch(/Expected settlement/i);

    const approved = getPayrollScheduleDisplay({
      status: "APPROVED",
      netPay: 33250,
      hasBlockingExceptions: false,
      expectedPayoutDate: "2026-12-07",
    });
    expect(approved.showPayoutDate).toBe(true);
    expect(approved.shortStatusLabel).toBe("Payout Date: 07 Dec 2026");
    expect(approved.detailLabel).toContain("Expected settlement");

    const paid = getPayrollScheduleDisplay({
      status: "PAID",
      netPay: 33250,
      hasBlockingExceptions: false,
      paidAt: "2026-12-07T10:00:00Z",
      expectedPayoutDate: "2026-12-07",
    });
    expect(paid.showPayoutDate).toBe(true);
    expect(paid.shortStatusLabel).toBe("Paid on: 07 Dec 2026");
    expect(paid.detailLabel).toContain("Confirmed settlement");
  });

  it("normalizes Managment typo and separates Paid/Draft revisions from published employee payslip visibility", async () => {
    expect(normalizePayrollDepartmentLabel("Managment")).toBe("Management");
    expect(normalizePayrollDepartmentLabel("Operations Managment")).toBe(
      "Operations Management"
    );

    expect(isPayslipPublishedToEmployee({ status: "DRAFT", payslip_published: true })).toBe(false);
    expect(isPayslipPublishedToEmployee({ status: "APPROVED", payslip_published: true })).toBe(false);
    expect(isPayslipPublishedToEmployee({ status: "PAID", payslip_published: false })).toBe(false);
    expect(isPayslipPublishedToEmployee({ status: "PAID", payslip_published: true })).toBe(true);

    const rows = [
      { id: "r-v3", employee_id: "emp-1", payroll_month: "2026-11", run_version: 3, status: "DRAFT", payslip_published: false },
      { id: "r-v2", employee_id: "emp-1", payroll_month: "2026-11", run_version: 2, status: "PAID", payslip_published: false },
      { id: "r-v1", employee_id: "emp-1", payroll_month: "2026-11", run_version: 1, status: "PAID", payslip_published: true },
    ];
    const db: any = {
      from: () => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          order: () => chain,
          then: (resolve: any) => resolve({ data: rows, error: null }),
        };
        return chain;
      },
    };

    const visible = await fetchPublishedEmployeePayslips({
      db,
      organizationId: "org-1",
      employeeId: "emp-1",
    });
    expect(visible).toHaveLength(1);
    expect(visible[0].id).toBe("r-v1");
  });

  it("generates dynamic Salary & Payout helper text from employee salary and active divisor policy", () => {
    const withSalary30 = getSalaryProfilePolicyPreview({
      monthlySalary: 35000,
      divisorMode: "30_days",
    });
    expect(withSalary30.rateLabel).toBe("30-Day Daily Rate");
    expect(withSalary30.dailyRatePreview).toBe(1167);
    expect(withSalary30.helperText).toContain("30-day divisor");
    expect(withSalary30.helperText).toContain("35,000");
    expect(withSalary30.helperText).not.toContain("15,000");

    const emptyScheduled = getSalaryProfilePolicyPreview({
      monthlySalary: 0,
      divisorMode: "scheduled_working_days",
    });
    expect(emptyScheduled.rateLabel).toBe("Scheduled-Day Rate");
    expect(emptyScheduled.helperText).toContain("scheduled working-day divisor");
  });
});
