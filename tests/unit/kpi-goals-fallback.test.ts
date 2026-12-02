import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockGetKpiCallerContext,
  mockVerifyEmployeeAccess,
  mockAdminFrom,
  mockNotify,
  mockGetManagersOf,
} = vi.hoisted(() => ({
  mockGetKpiCallerContext: vi.fn(),
  mockVerifyEmployeeAccess: vi.fn(),
  mockAdminFrom: vi.fn(),
  mockNotify: vi.fn(),
  mockGetManagersOf: vi.fn(),
}));

vi.mock("@/lib/features", () => ({
  FEATURES: {
    KPI: true,
  },
}));

vi.mock("@/features/kpi/auth-helper", () => ({
  getKpiCallerContext: (...args: any[]) => mockGetKpiCallerContext(...args),
  verifyEmployeeAccess: (...args: any[]) => mockVerifyEmployeeAccess(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminConfigError: () => null,
  getAdminClient: () => ({
    from: (...args: any[]) => mockAdminFrom(...args),
  }),
  supabaseAdmin: {
    from: (...args: any[]) => mockAdminFrom(...args),
  },
}));

vi.mock("@/features/notifications/notify", () => ({
  notify: (...args: any[]) => mockNotify(...args),
}));

vi.mock("@/features/notifications/recipients", () => ({
  getManagersOf: (...args: any[]) => mockGetManagersOf(...args),
}));

import { GET, POST, PATCH } from "@/app/api/kpi/goals/route";

interface MockDbOptions {
  missingGoalsTable?: boolean;
  missingAuditOrganizationColumn?: boolean;
}

function setupMockDb(options: MockDbOptions = {}) {
  const kpiGoals: any[] = [];
  const auditLogs: any[] = [];
  const tasks: any[] = [];
  let seq = 1;

  const missingGoalsError = {
    code: "PGRST205",
    message: "Could not find the table 'public.kpi_goals' in the schema cache",
  };

  mockAdminFrom.mockImplementation((table: string) => {
    const state = {
      filters: {} as Record<string, any>,
      inFilters: {} as Record<string, any[]>,
      action: "select" as "select" | "insert" | "update",
      payload: null as any,
      orderCol: "created_at",
      orderAsc: true,
    };

    const matchesFilters = (row: any) => {
      for (const [col, val] of Object.entries(state.filters)) {
        if (row[col] !== val) return false;
      }
      for (const [col, vals] of Object.entries(state.inFilters)) {
        if (!vals.includes(row[col])) return false;
      }
      return true;
    };

    const run = async (expectSingle: "single" | "maybeSingle" | "list") => {
      if (table === "kpi_goals") {
        if (options.missingGoalsTable) {
          return { data: null, error: missingGoalsError };
        }
        if (state.action === "insert") {
          const row = {
            id: `goal-${seq++}`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...state.payload,
          };
          kpiGoals.push(row);
          return { data: row, error: null };
        }
        if (state.action === "update") {
          const idx = kpiGoals.findIndex((g) => g.id === state.filters.id);
          if (idx < 0) return { data: null, error: { message: "Goal not found" } };
          kpiGoals[idx] = { ...kpiGoals[idx], ...state.payload };
          return { data: kpiGoals[idx], error: null };
        }

        const matched = kpiGoals
          .filter(matchesFilters)
          .sort((a, b) => {
            const av = String(a[state.orderCol] ?? "");
            const bv = String(b[state.orderCol] ?? "");
            return state.orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        if (expectSingle === "list") return { data: matched, error: null };
        return { data: matched[0] ?? null, error: null };
      }

      if (table === "audit_logs") {
        if (state.action === "insert") {
          if (
            options.missingAuditOrganizationColumn &&
            "organization_id" in (state.payload || {})
          ) {
            return {
              data: null,
              error: {
                code: "PGRST204",
                message: "Could not find the 'organization_id' column of 'audit_logs' in the schema cache",
              },
            };
          }
          const created = {
            id: `audit-${seq++}`,
            created_at: new Date(Date.now() + seq).toISOString(),
            ...state.payload,
          };
          auditLogs.push(created);
          return { data: created, error: null };
        }

        const matched = auditLogs
          .filter(matchesFilters)
          .sort((a, b) => {
            const av = String(a[state.orderCol] ?? "");
            const bv = String(b[state.orderCol] ?? "");
            return state.orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        if (expectSingle === "list") return { data: matched, error: null };
        return { data: matched[0] ?? null, error: null };
      }

      if (table === "tasks") {
        return { data: tasks.filter(matchesFilters), error: null };
      }

      return { data: null, error: null };
    };

    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        state.filters[col] = val;
        return chain;
      },
      in: (col: string, vals: any[]) => {
        state.inFilters[col] = vals;
        return chain;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        state.orderCol = col;
        state.orderAsc = opts?.ascending !== false;
        return chain;
      },
      insert: (payload: any) => {
        state.action = "insert";
        state.payload = payload;
        return chain;
      },
      update: (payload: any) => {
        state.action = "update";
        state.payload = payload;
        return chain;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: (val: any) => any, reject?: (err: any) => any) =>
        run("list").then(resolve, reject),
    };

    return chain;
  });

  return { kpiGoals, auditLogs };
}

describe("KPI goals API missing-table fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetKpiCallerContext.mockResolvedValue({
      caller: {
        userId: "admin-1",
        email: "admin@zenxea.com",
        role: "admin",
        departmentId: "dept-1",
        organizationId: "org-1",
      },
      errorResponse: null,
    });
    mockVerifyEmployeeAccess.mockResolvedValue(true);
    mockGetManagersOf.mockResolvedValue(["mgr-1"]);
    mockNotify.mockResolvedValue(undefined);
  });

  it("creates, lists, and updates goals via audit_logs when public.kpi_goals is missing", async () => {
    const db = setupMockDb({
      missingGoalsTable: true,
      missingAuditOrganizationColumn: true,
    });

    const createRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/goals", {
        method: "POST",
        body: JSON.stringify({
          employee_id: "emp-1",
          period_start: "2026-12-01",
          period_end: "2026-12-31",
          title: "complete certification",
          note: "target by 1 jan",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    const createJson = await createRes.json();

    expect(createRes.status).toBe(201);
    expect(createJson.success).toBe(true);
    expect(createJson.goal.title).toBe("complete certification");
    expect(createJson.goal.note).toBe("target by 1 jan");
    expect(createJson.goal.status).toBe("not_started");
    expect(db.auditLogs).toHaveLength(1);
    expect(db.auditLogs[0].organization_id).toBeUndefined();

    // GET lists the newly created fallback goal
    const listRes = await GET(
      new NextRequest("http://localhost:3000/api/kpi/goals?employee_id=emp-1")
    );
    const listJson = await listRes.json();
    expect(listRes.status).toBe(200);
    expect(listJson.goals).toHaveLength(1);
    expect(listJson.goals[0].id).toBe(createJson.goal.id);
    expect(listJson.goals[0].linked_tasks_total).toBe(0);

    // PATCH updates status to at_risk and updates note
    const patchRes = await PATCH(
      new NextRequest("http://localhost:3000/api/kpi/goals", {
        method: "PATCH",
        body: JSON.stringify({
          id: createJson.goal.id,
          status: "at_risk",
          note: "Exam rescheduled to Jan 10",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    const patchJson = await patchRes.json();
    expect(patchRes.status).toBe(200);
    expect(patchJson.success).toBe(true);
    expect(patchJson.goal.status).toBe("at_risk");
    expect(patchJson.goal.note).toBe("Exam rescheduled to Jan 10");
    expect(mockNotify).toHaveBeenCalledTimes(2);

    // Subsequent GET reflects the updated state
    const afterPatchRes = await GET(
      new NextRequest("http://localhost:3000/api/kpi/goals?employee_id=emp-1")
    );
    const afterPatchJson = await afterPatchRes.json();
    expect(afterPatchJson.goals).toHaveLength(1);
    expect(afterPatchJson.goals[0].status).toBe("at_risk");
    expect(afterPatchJson.goals[0].note).toBe("Exam rescheduled to Jan 10");
  });

  it("works directly against kpi_goals when the table exists", async () => {
    const db = setupMockDb({ missingGoalsTable: false });

    const createRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/goals", {
        method: "POST",
        body: JSON.stringify({
          employee_id: "emp-2",
          period_start: "2026-12-01",
          period_end: "2026-12-31",
          title: "Improve API latency",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    const createJson = await createRes.json();
    expect(createRes.status).toBe(201);
    expect(db.kpiGoals).toHaveLength(1);

    const listRes = await GET(
      new NextRequest("http://localhost:3000/api/kpi/goals?employee_id=emp-2")
    );
    const listJson = await listRes.json();
    expect(listRes.status).toBe(200);
    expect(listJson.goals).toHaveLength(1);
    expect(listJson.goals[0].id).toBe(createJson.goal.id);
  });

  it("rejects employee goal creation and returns 404 when fallback goal is missing", async () => {
    setupMockDb({ missingGoalsTable: true });

    mockGetKpiCallerContext.mockResolvedValueOnce({
      caller: {
        userId: "emp-1",
        email: "emp@zenxea.com",
        role: "employee",
        departmentId: "dept-1",
        organizationId: "org-1",
      },
      errorResponse: null,
    });

    const forbiddenRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/goals", {
        method: "POST",
        body: JSON.stringify({ employee_id: "emp-1", title: "Self goal" }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(forbiddenRes.status).toBe(403);

    const missingPatchRes = await PATCH(
      new NextRequest("http://localhost:3000/api/kpi/goals", {
        method: "PATCH",
        body: JSON.stringify({ id: "non-existent-id", status: "done" }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(missingPatchRes.status).toBe(404);
  });
});
