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
  canViewSelfReviewOfTarget: (...args: any[]) => mockVerifyEmployeeAccess(...args),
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

import { GET, POST } from "@/app/api/kpi/self-reviews/route";

interface MockDbOptions {
  missingSelfReviewsTable?: boolean;
  missingKpiReviewsTable?: boolean;
  missingUpsertConstraint?: boolean;
  missingAuditOrganizationColumn?: boolean;
  managerReviewExists?: boolean;
}

function setupMockDb(options: MockDbOptions = {}) {
  const selfReviews: any[] = [];
  const auditLogs: any[] = [];
  let seq = 1;

  const missingSelfReviewsError = {
    code: "PGRST205",
    message: "Could not find the table 'public.kpi_self_reviews' in the schema cache",
  };
  const missingKpiReviewsError = {
    code: "PGRST205",
    message: "Could not find the table 'public.kpi_reviews' in the schema cache",
  };

  mockAdminFrom.mockImplementation((table: string) => {
    const state = {
      filters: {} as Record<string, any>,
      action: "select" as "select" | "insert" | "update" | "upsert",
      payload: null as any,
      orderAsc: true,
    };

    const run = async (expectSingle: "single" | "maybeSingle" | "list") => {
      if (table === "kpi_reviews") {
        if (options.missingKpiReviewsTable) {
          return { data: null, error: missingKpiReviewsError };
        }
        const row = options.managerReviewExists ? { id: "rev-1" } : null;
        return { data: row, error: null };
      }

      if (table === "kpi_self_reviews") {
        if (options.missingSelfReviewsTable) {
          return { data: null, error: missingSelfReviewsError };
        }

        if (state.action === "upsert") {
          if (options.missingUpsertConstraint) {
            return {
              data: null,
              error: {
                code: "42P10",
                message: "there is no unique or exclusion constraint matching the ON CONFLICT specification",
              },
            };
          }
          const idx = selfReviews.findIndex(
            (r) =>
              r.employee_id === state.payload.employee_id &&
              r.period_start === state.payload.period_start &&
              r.period_end === state.payload.period_end &&
              r.period_type === state.payload.period_type
          );
          const now = new Date().toISOString();
          if (idx >= 0) {
            selfReviews[idx] = { ...selfReviews[idx], ...state.payload };
            return { data: selfReviews[idx], error: null };
          }
          const created = { id: `kpi-sr-${seq++}`, created_at: now, ...state.payload };
          selfReviews.push(created);
          return { data: created, error: null };
        }

        if (state.action === "insert") {
          const created = {
            id: `kpi-sr-${seq++}`,
            created_at: new Date().toISOString(),
            ...state.payload,
          };
          selfReviews.push(created);
          return { data: created, error: null };
        }

        if (state.action === "update") {
          const idx = selfReviews.findIndex((r) => r.id === state.filters.id);
          if (idx < 0) return { data: null, error: { message: "Not found" } };
          selfReviews[idx] = { ...selfReviews[idx], ...state.payload };
          return { data: selfReviews[idx], error: null };
        }

        const matched = selfReviews
          .filter((r) =>
            Object.entries(state.filters).every(([key, val]) => r[key] === val)
          )
          .sort((a, b) =>
            state.orderAsc
              ? String(a.created_at).localeCompare(String(b.created_at))
              : String(b.created_at).localeCompare(String(a.created_at))
          );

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
          .filter((r) =>
            Object.entries(state.filters).every(([key, val]) => r[key] === val)
          )
          .sort((a, b) =>
            state.orderAsc
              ? String(a.created_at).localeCompare(String(b.created_at))
              : String(b.created_at).localeCompare(String(a.created_at))
          );

        if (expectSingle === "list") return { data: matched, error: null };
        return { data: matched[0] ?? null, error: null };
      }

      return { data: null, error: null };
    };

    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        state.filters[col] = val;
        return chain;
      },
      order: (_col: string, opts?: { ascending?: boolean }) => {
        state.orderAsc = opts?.ascending !== false;
        return chain;
      },
      limit: () => chain,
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
      upsert: (payload: any) => {
        state.action = "upsert";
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

  return { selfReviews, auditLogs };
}

describe("KPI self-reviews API missing-table fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetKpiCallerContext.mockResolvedValue({
      caller: {
        userId: "emp-1",
        email: "emp1@zenxea.com",
        role: "EMPLOYEE",
        departmentId: "dept-1",
        organizationId: "org-1",
      },
      errorResponse: null,
    });
    mockVerifyEmployeeAccess.mockResolvedValue(true);
    mockGetManagersOf.mockResolvedValue(["mgr-1"]);
    mockNotify.mockResolvedValue(undefined);
  });

  it("persists and retrieves self-review reflections via audit_logs when kpi_self_reviews is missing", async () => {
    const db = setupMockDb({
      missingSelfReviewsTable: true,
      missingKpiReviewsTable: true,
      missingAuditOrganizationColumn: true,
    });

    const postReq = new NextRequest("http://localhost:3000/api/kpi/self-reviews", {
      method: "POST",
      body: JSON.stringify({
        period_start: "2026-12-01",
        period_end: "2026-12-31",
        period_type: "monthly",
        reflection: "Delivered all sprint milestones ahead of schedule and improved test reliability.",
      }),
      headers: { "Content-Type": "application/json" },
    });

    const postRes = await POST(postReq);
    const postJson = await postRes.json();

    expect(postRes.status).toBe(201);
    expect(postJson.success).toBe(true);
    expect(postJson.selfReview.reflection).toContain("Delivered all sprint milestones");
    expect(db.auditLogs).toHaveLength(1);
    expect(db.auditLogs[0].organization_id).toBeUndefined();

    // Re-submit updated reflection for the same period
    const updateReq = new NextRequest("http://localhost:3000/api/kpi/self-reviews", {
      method: "POST",
      body: JSON.stringify({
        period_start: "2026-12-01",
        period_end: "2026-12-31",
        period_type: "monthly",
        reflection: "Updated reflection: shipped all sprint milestones and mentored junior engineers.",
      }),
      headers: { "Content-Type": "application/json" },
    });

    const updateRes = await POST(updateReq);
    const updateJson = await updateRes.json();
    expect(updateRes.status).toBe(201);
    expect(updateJson.selfReview.id).toBe(postJson.selfReview.id);

    // Fetch via standard period params
    const getRes = await GET(
      new NextRequest(
        "http://localhost:3000/api/kpi/self-reviews?employee_id=emp-1&period_start=2026-12-01&period_end=2026-12-31&period_type=monthly"
      )
    );
    const getJson = await getRes.json();
    expect(getRes.status).toBe(200);
    expect(getJson.canEdit).toBe(true);
    expect(getJson.hasManagerReview).toBe(false);
    expect(getJson.selfReview.reflection).toContain("Updated reflection");

    // Fetch via legacy from/to aliases
    const aliasRes = await GET(
      new NextRequest(
        "http://localhost:3000/api/kpi/self-reviews?employee_id=emp-1&from=2026-12-01&to=2026-12-31"
      )
    );
    const aliasJson = await aliasRes.json();
    expect(aliasRes.status).toBe(200);
    expect(aliasJson.selfReview.reflection).toContain("Updated reflection");
  });

  it("falls back to check-then-insert/update if kpi_self_reviews lacks unique constraint (42P10)", async () => {
    const db = setupMockDb({
      missingSelfReviewsTable: false,
      missingUpsertConstraint: true,
    });

    const createRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/self-reviews", {
        method: "POST",
        body: JSON.stringify({
          period_start: "2026-12-01",
          period_end: "2026-12-31",
          period_type: "monthly",
          reflection: "Completed Q4 KPI targets cleanly with zero regressions across modules.",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(createRes.status).toBe(201);
    expect(db.selfReviews).toHaveLength(1);

    const editRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/self-reviews", {
        method: "POST",
        body: JSON.stringify({
          period_start: "2026-12-01",
          period_end: "2026-12-31",
          period_type: "monthly",
          reflection: "Revised Q4 KPI reflection with final deployment verification metrics.",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    const editJson = await editRes.json();
    expect(editRes.status).toBe(201);
    expect(db.selfReviews).toHaveLength(1);
    expect(editJson.selfReview.reflection).toContain("Revised Q4 KPI reflection");
  });

  it("enforces minimum reflection length and manager review lock", async () => {
    setupMockDb({ managerReviewExists: true });

    const shortRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/self-reviews", {
        method: "POST",
        body: JSON.stringify({
          period_start: "2026-12-01",
          period_end: "2026-12-31",
          period_type: "monthly",
          reflection: "Too short",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(shortRes.status).toBe(400);

    const lockedPostRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/self-reviews", {
        method: "POST",
        body: JSON.stringify({
          period_start: "2026-12-01",
          period_end: "2026-12-31",
          period_type: "monthly",
          reflection: "Valid length reflection text submitted after manager review lock.",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(lockedPostRes.status).toBe(400);

    const getRes = await GET(
      new NextRequest(
        "http://localhost:3000/api/kpi/self-reviews?employee_id=emp-1&period_start=2026-12-01&period_end=2026-12-31"
      )
    );
    const getJson = await getRes.json();
    expect(getRes.status).toBe(200);
    expect(getJson.hasManagerReview).toBe(true);
    expect(getJson.canEdit).toBe(false);
  });
});
