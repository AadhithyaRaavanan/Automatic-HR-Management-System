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
});
