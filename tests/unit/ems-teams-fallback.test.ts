import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockVerifyAdminRouteCaller,
  mockRequireApprovedUser,
  mockAdminFrom,
  mockRevalidatePath,
} = vi.hoisted(() => ({
  mockVerifyAdminRouteCaller: vi.fn(),
  mockRequireApprovedUser: vi.fn(),
  mockAdminFrom: vi.fn(),
  mockRevalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: (...args: any[]) => mockRevalidatePath(...args),
}));

vi.mock("@/features/auth/admin-guard", () => ({
  verifyAdminRouteCaller: (...args: any[]) => mockVerifyAdminRouteCaller(...args),
}));

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: (...args: any[]) => mockRequireApprovedUser(...args),
}));

vi.mock("@/lib/supabase/admin-config", () => ({
  getSupabaseAdminConfigError: () => null,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({
    from: (...args: any[]) => mockAdminFrom(...args),
  }),
  supabaseAdmin: {
    from: (...args: any[]) => mockAdminFrom(...args),
  },
}));

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => false,
}));

import { GET, POST, DELETE } from "@/app/api/ems/teams/route";

function setupMissingTeamsDb() {
  const auditLogs: any[] = [];
  const departments = [
    { id: "dept-eng", organization_id: "org-1", name: "Engineering", code: "ENG" },
  ];
  const employees = [
    {
      id: "emp-lead",
      organization_id: "org-1",
      full_name: "Aadhithya",
      email: "lead@example.com",
      employment_category: "full_time",
    },
  ];

  mockAdminFrom.mockImplementation((table: string) => {
    const missingTeamsErr = {
      code: "PGRST205",
      message: "Could not find the table 'public.teams' in the schema cache",
    };

    const chain: any = {
      _filters: {} as Record<string, any>,
      _inFilters: {} as Record<string, any[]>,
      _insertPayload: null as any,
      select: () => chain,
      insert: (payload: any) => {
        chain._insertPayload = payload;
        if (table === "audit_logs") {
          const row = {
            ...payload,
            created_at: new Date().toISOString(),
          };
          auditLogs.push(row);
          return Promise.resolve({ data: row, error: null });
        }
        return chain;
      },
      eq: (col: string, val: any) => {
        chain._filters[col] = val;
        return chain;
      },
      in: (col: string, vals: any[]) => {
        chain._inFilters[col] = vals;
        return chain;
      },
      order: () => chain,
      single: async () => {
        if (table === "teams") {
          return { data: null, error: missingTeamsErr };
        }
        return { data: null, error: null };
      },
      maybeSingle: async () => {
        if (table === "teams") {
          return { data: null, error: missingTeamsErr };
        }
        if (table === "organization_members") {
          return {
            data: { organization_id: "org-1", role: "admin", status: "active" },
            error: null,
          };
        }
        if (table === "employees") {
          return { data: { organization_id: "org-1" }, error: null };
        }
        return { data: null, error: null };
      },
      then: (resolve: any, reject?: any) => {
        if (table === "teams") {
          return Promise.resolve({ data: null, error: missingTeamsErr }).then(resolve, reject);
        }
        if (table === "audit_logs") {
          const filtered = auditLogs.filter((row) => {
            if (chain._filters.organization_id && row.organization_id !== chain._filters.organization_id) {
              return false;
            }
            if (chain._filters.table_name && row.table_name !== chain._filters.table_name) {
              return false;
            }
            if (chain._inFilters.action && !chain._inFilters.action.includes(row.action)) {
              return false;
            }
            return true;
          });
          return Promise.resolve({ data: filtered, error: null }).then(resolve, reject);
        }
        if (table === "departments") {
          return Promise.resolve({ data: departments, error: null }).then(resolve, reject);
        }
        if (table === "employees") {
          return Promise.resolve({ data: employees, error: null }).then(resolve, reject);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve, reject);
      },
    };
    return chain;
  });

  return { auditLogs };
}

describe("/api/ems/teams fallback when public.teams is missing in schema cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockVerifyAdminRouteCaller.mockResolvedValue({
      context: {
        userId: "admin-1",
        organizationId: "org-1",
        role: "admin",
        aal: "aal2",
      },
    });
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "admin-1", app_metadata: {}, user_metadata: {} },
      role: "admin",
      userId: "admin-1",
      organizationId: "org-1",
    });
  });

  it("creates, lists, prevents duplicate codes, and deletes teams cleanly via audit_logs fallback", async () => {
    setupMissingTeamsDb();

    // 1. Create team when public.teams is missing
    const createReq = new NextRequest("http://localhost:3000/api/ems/teams", {
      method: "POST",
      body: JSON.stringify({
        name: "SEO Core Engineering",
        code: "seo-eng",
        departmentId: "dept-eng",
        teamLeadId: "emp-lead",
        memberIds: ["emp-lead"],
      }),
    });
    const createRes = await POST(createReq);
    const createJson = await createRes.json();

    expect(createRes.status).toBe(200);
    expect(createJson.success).toBe(true);
    expect(createJson.team.name).toBe("SEO Core Engineering");
    expect(createJson.team.code).toBe("SEO-ENG");
    expect(createJson.team.departments).toEqual({
      id: "dept-eng",
      name: "Engineering",
      code: "ENG",
    });
    expect(createJson.team.team_lead).toEqual({
      id: "emp-lead",
      full_name: "Aadhithya",
      email: "lead@example.com",
    });
    expect(createJson.team.team_members).toHaveLength(1);

    // 2. Duplicate code is rejected cleanly
    const dupReq = new NextRequest("http://localhost:3000/api/ems/teams", {
      method: "POST",
      body: JSON.stringify({
        name: "Another Team",
        code: "SEO-ENG",
      }),
    });
    const dupRes = await POST(dupReq);
    expect(dupRes.status).toBe(400);

    // 3. List teams returns the persisted fallback team
    const getReq = new NextRequest("http://localhost:3000/api/ems/teams");
    const getRes = await GET(getReq);
    const getJson = await getRes.json();
    expect(getRes.status).toBe(200);
    expect(getJson.teams).toHaveLength(1);
    expect(getJson.teams[0].id).toBe(createJson.team.id);

    // 4. Delete team removes it from subsequent GET responses
    const delReq = new NextRequest(
      `http://localhost:3000/api/ems/teams?id=${encodeURIComponent(createJson.team.id)}`,
      { method: "DELETE" }
    );
    const delRes = await DELETE(delReq);
    const delJson = await delRes.json();
    expect(delRes.status).toBe(200);
    expect(delJson).toEqual({ success: true, deletedId: createJson.team.id });

    const getAfterDelRes = await GET(new NextRequest("http://localhost:3000/api/ems/teams"));
    const getAfterDelJson = await getAfterDelRes.json();
    expect(getAfterDelJson.teams).toEqual([]);
  });
});
