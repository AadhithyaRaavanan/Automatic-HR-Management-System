import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockRequireApprovedUser,
  mockGetAdminClient,
  mockIsSupabaseAdminConfigured,
  mockResolveOrgMaxBreakMinutes,
} = vi.hoisted(() => ({
  mockRequireApprovedUser: vi.fn(),
  mockGetAdminClient: vi.fn(),
  mockIsSupabaseAdminConfigured: vi.fn(),
  mockResolveOrgMaxBreakMinutes: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: (...args: any[]) => mockRequireApprovedUser(...args),
}));

vi.mock("@/features/attendance/break-timeout", () => ({
  resolveOrgMaxBreakMinutes: (...args: any[]) => mockResolveOrgMaxBreakMinutes(...args),
}));

vi.mock("@/lib/email/resend", () => ({
  sendInactivityAutoLogoutEmail: vi.fn(async () => ({ success: true, simulated: true })),
}));

let mockAdminDb: any = {};
vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => mockGetAdminClient(),
  isSupabaseAdminConfigured: () => mockIsSupabaseAdminConfigured(),
  supabaseAdmin: new Proxy(
    {},
    {
      get(_t, prop) {
        return mockAdminDb[prop];
      },
    }
  ),
}));

import { GET as processTimeoutsGet } from "@/app/api/attendance/process-timeouts/route";
import { GET as leaveRequestsGet } from "@/app/api/leave/requests/route";
import { PATCH as lateArrivalsPatch } from "@/app/api/attendance/late-arrivals/route";
import { getKpiCallerContext } from "@/features/kpi/auth-helper";

describe("Resilient /api/attendance/process-timeouts & KPI caller auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveOrgMaxBreakMinutes.mockResolvedValue(60);
    mockIsSupabaseAdminConfigured.mockReturnValue(true);
  });

  it("returns 200 degraded response instead of 500 when attendance_sessions raises 42501 permission denied or PGRST205", async () => {
    const deniedClient = {
      from: vi.fn(() => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          is: () => chain,
          maybeSingle: async () => ({
            data: null,
            error: { code: "42501", message: "permission denied for table attendance_sessions" },
          }),
          then: (resolve: any) =>
            resolve({
              data: null,
              error: { code: "42501", message: "permission denied for table attendance_sessions" },
            }),
        };
        return chain;
      }),
    };

    mockGetAdminClient.mockReturnValue(deniedClient);
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "hr-1" },
      role: "hr",
      userId: "hr-1",
      supabase: deniedClient,
    });

    const req = new NextRequest("http://localhost:3000/api/attendance/process-timeouts", {
      method: "GET",
    });
    const res = await processTimeoutsGet(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.checkedCount).toBe(0);
    expect(json.timedOutCount).toBe(0);
  });

  it("allows Admin via organization_members when onboarding_profiles/user_roles are missing, and fails closed (403) without active membership", async () => {
    let hasOrgMembership = true;
    mockAdminDb = {
      auth: {
        getUser: vi.fn(async () => ({
          data: {
            user: {
              id: "admin-1",
              email: "kpi-tasks-admin@zenxea.com",
              app_metadata: { role: "admin" },
              user_metadata: {},
            },
          },
          error: null,
        })),
      },
      from: vi.fn((table: string) => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          order: async () => {
            if (table === "organization_members") {
              return hasOrgMembership
                ? {
                    data: [
                      {
                        organization_id: "org-1",
                        role: "admin",
                        status: "active",
                        department_id: "dept-hr",
                        organizations: {
                          id: "org-1",
                          name: "Zen Xea",
                          status: "active",
                          require_mfa_for_privileged: false,
                          timezone: "Asia/Kolkata",
                        },
                      },
                    ],
                    error: null,
                  }
                : { data: [], error: { code: "PGRST205", message: "missing table" } };
            }
            return { data: [], error: null };
          },
          maybeSingle: async () => {
            if (table === "employees") {
              return {
                data: {
                  id: "admin-1",
                  email: "kpi-tasks-admin@zenxea.com",
                  department_id: "dept-hr",
                  organization_id: "org-1",
                  status: "active",
                  onboarding_completed: true,
                  timezone: "Asia/Kolkata",
                },
                error: null,
              };
            }
            if (table === "onboarding_profiles" || table === "user_roles") {
              return {
                data: null,
                error: { code: "PGRST205", message: `Could not find the table 'public.${table}'` },
              };
            }
            return { data: null, error: null };
          },
        };
        return chain;
      }),
    };

    const req = new NextRequest("http://localhost:3000/api/kpi/summary?employeeId=emp-2", {
      headers: { Authorization: "Bearer test-token" },
    });
    const ctx = await getKpiCallerContext(req);
    expect(ctx.errorResponse).toBeNull();
    expect(ctx.caller?.role).toBe("admin");
    expect(ctx.caller?.organizationId).toBe("org-1");

    hasOrgMembership = false;
    const denied = await getKpiCallerContext(req);
    expect(denied.caller).toBeNull();
    expect(denied.errorResponse?.status).toBe(403);
  });

  it("allows Admin to access same-org members via organization_members fallback while preserving cross-org isolation", async () => {
    const { verifyEmployeeAccess } = await import("@/features/kpi/auth-helper");
    const adminCaller = {
      userId: "admin-1",
      email: "kpi-tasks-admin@zenxea.com",
      role: "admin" as const,
      departmentId: null,
      organizationId: "org-1",
    };

    mockAdminDb = {
      from: vi.fn((table: string) => {
        const filters: Record<string, any> = {};
        const chain: any = {
          select: () => chain,
          eq: (col: string, val: any) => {
            filters[col] = val;
            return chain;
          },
          maybeSingle: async () => {
            if (table === "employees") {
              if (filters.id === "emp-other-org") {
                return { data: { id: "emp-other-org", organization_id: "org-2", department_id: null, manager_id: null }, error: null };
              }
              if (filters.id === "emp-null-org") {
                return { data: { id: "emp-null-org", organization_id: null, department_id: null, manager_id: null }, error: null };
              }
              if (filters.id === "emp-null-org-no-mem") {
                return { data: { id: "emp-null-org-no-mem", organization_id: null, department_id: null, manager_id: null }, error: null };
              }
              return { data: null, error: null };
            }
            if (table === "organization_members") {
              if (
                (filters.user_id === "emp-member-only" || filters.user_id === "emp-null-org") &&
                filters.organization_id === "org-1"
              ) {
                return {
                  data: { user_id: filters.user_id, organization_id: "org-1", role: "employee", department_id: "dept-1", status: "active" },
                  error: null,
                };
              }
              return { data: null, error: null };
            }
            return { data: null, error: null };
          },
        };
        return chain;
      }),
    };

    expect(await verifyEmployeeAccess(adminCaller, "emp-member-only")).toBe(true);
    expect(await verifyEmployeeAccess(adminCaller, "emp-null-org")).toBe(true);
    expect(await verifyEmployeeAccess(adminCaller, "emp-null-org-no-mem")).toBe(true);
    expect(await verifyEmployeeAccess(adminCaller, "emp-other-org")).toBe(false);
    expect(await verifyEmployeeAccess(adminCaller, "emp-stranger")).toBe(false);
  });

  it("returns admin self leave_requests and leave_balances from /api/leave/requests even when organization_members is absent and client RLS hides aal1 rows", async () => {
    const sampleBalance = {
      id: "bal-1",
      employee_id: "admin-1",
      organization_id: "org-1",
      leave_type_id: "lt-el",
      allocated: 12,
      used: 0,
      carried_forward: 0,
      adjusted: 0,
      leave_types: { id: "lt-el", code: "EL", name: "Earned Leave", is_active: true },
    };
    const sampleRequest = {
      id: "req-1",
      employee_id: "admin-1",
      organization_id: "org-1",
      leave_type_id: "lt-el",
      start_date: "2026-12-08",
      end_date: "2026-12-09",
      total_days: 2,
      day_part: "full",
      status: "pending",
      reason: "Family trip",
      leave_types: { id: "lt-el", code: "EL", name: "Earned Leave" },
    };

    const makeChain = (table: string) => {
      const filters: Record<string, any> = {};
      const chain: any = {
        select: () => chain,
        eq: (k: string, v: any) => {
          filters[k] = v;
          return chain;
        },
        in: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === "employees") {
            return { data: { id: "admin-1", organization_id: "org-1", timezone: "Asia/Kolkata" }, error: null };
          }
          if (table === "organization_members" || table === "user_roles") {
            return { data: null, error: { code: "PGRST205", message: "missing table" } };
          }
          return { data: null, error: null };
        },
        then: (resolve: any) => {
          if (table === "leave_balances") {
            return resolve({ data: [sampleBalance], error: null });
          }
          if (table === "leave_requests") {
            return resolve({ data: [sampleRequest], error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    };

    const adminClient = { from: vi.fn((table: string) => makeChain(table)) };
    const rlsBlockedUserClient = {
      from: vi.fn(() => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () => chain,
          then: (resolve: any) => resolve({ data: [], error: null }),
        };
        return chain;
      }),
    };

    mockGetAdminClient.mockReturnValue(adminClient);
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "admin-1" },
      role: "admin",
      userId: "admin-1",
      supabase: rlsBlockedUserClient,
    });

    const reqsRes = await leaveRequestsGet(
      new NextRequest("http://localhost:3000/api/leave/requests?view=requests&selfOnly=true")
    );
    const reqsJson = await reqsRes.json();
    expect(reqsRes.status).toBe(200);
    expect(reqsJson.requests).toHaveLength(1);
    expect(reqsJson.requests[0].id).toBe("req-1");

    const balsRes = await leaveRequestsGet(
      new NextRequest("http://localhost:3000/api/leave/requests?view=balances&selfOnly=true")
    );
    const balsJson = await balsRes.json();
    expect(balsRes.status).toBe(200);
    expect(balsJson.balances).toHaveLength(1);
    expect(balsJson.balances[0].leave_types.code).toBe("EL");
  });

  it("records HR late-arrival review decision, notes, reviewer identity, and timestamp without deducting EL/CL/SL", async () => {
    const tablesTouched: string[] = [];
    const makeDb = (callerRole: string) => ({
      from: vi.fn((table: string) => {
        tablesTouched.push(table);
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => {
            if (table === "organization_members") {
              return { data: { role: callerRole, organization_id: "org-1" }, error: null };
            }
            if (table === "employees") {
              return { data: { full_name: "HR Reviewer", email: "hr@zenxea.com" }, error: null };
            }
            return { data: null, error: null };
          },
          insert: vi.fn(async () => ({ error: null })),
        };
        return chain;
      }),
    });

    // Non-HR/Admin employee is denied 403
    mockGetAdminClient.mockReturnValue(makeDb("employee"));
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "emp-1", email: "emp@zenxea.com" },
      role: "employee",
      userId: "emp-1",
      organizationId: "org-1",
      supabase: makeDb("employee"),
    });
    const deniedRes = await lateArrivalsPatch(
      new NextRequest("http://localhost:3000/api/attendance/late-arrivals", {
        method: "PATCH",
        body: JSON.stringify({
          eventId: "ev-1",
          hrReviewStatus: "excused",
          hrReviewNotes: "Approved transit delay",
        }),
      })
    );
    expect(deniedRes.status).toBe(403);

    // HR/Admin review succeeds with decision, notes, reviewer identity, and timestamp
    tablesTouched.length = 0;
    const hrDb = makeDb("hr");
    mockGetAdminClient.mockReturnValue(hrDb);
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "hr-1", email: "hr@zenxea.com" },
      role: "hr",
      userId: "hr-1",
      organizationId: "org-1",
      supabase: hrDb,
    });

    const okRes = await lateArrivalsPatch(
      new NextRequest("http://localhost:3000/api/attendance/late-arrivals", {
        method: "PATCH",
        body: JSON.stringify({
          eventId: "ev-1",
          hrReviewStatus: "excused",
          hrReviewNotes: "Approved transit delay",
        }),
      })
    );
    const json = await okRes.json();
    expect(okRes.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.review).toMatchObject({
      event_id: "ev-1",
      hr_review_status: "excused",
      hr_review_notes: "Approved transit delay",
      hr_reviewed_by: "hr-1",
      hr_reviewed_by_name: "HR Reviewer",
    });
    expect(json.review.hr_reviewed_at).toBeTruthy();
    expect(tablesTouched).not.toContain("leave_balances");
    expect(tablesTouched).not.toContain("leave_requests");
    expect(tablesTouched).not.toContain("leave_balance_adjustments");
  });
});
