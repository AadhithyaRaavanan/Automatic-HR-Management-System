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
        if (table === "payroll_profiles" || table === "onboarding_profiles") {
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

describe("GET /api/payroll/directory organization membership resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.adminConfigured = true;
    mockState.adminMembersError = null;
    mockState.adminMembersRows = [];
    mockState.ssrMembersError = null;
    mockState.ssrMembersRows = [];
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
});
