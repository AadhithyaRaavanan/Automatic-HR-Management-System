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

  it("allows HR/Admin and active employees in getKpiCallerContext even when organization_members and onboarding_profiles are PGRST205 missing", async () => {
    mockAdminDb = {
      auth: {
        getUser: vi.fn(async () => ({
          data: {
            user: {
              id: "hr-1",
              email: "hr@zenxea.com",
              app_metadata: { role: "hr" },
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
          maybeSingle: async () => {
            if (table === "employees") {
              return {
                data: {
                  id: "hr-1",
                  email: "hr@zenxea.com",
                  department_id: "dept-hr",
                  organization_id: "org-1",
                  status: "active",
                },
                error: null,
              };
            }
            if (table === "organization_members" || table === "onboarding_profiles" || table === "user_roles") {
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
    expect(ctx.caller?.role).toBe("hr");
    expect(ctx.caller?.organizationId).toBe("org-1");
  });
});
