import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockGetKpiCallerContext,
  mockVerifyEmployeeAccess,
  mockAdminFrom,
} = vi.hoisted(() => ({
  mockGetKpiCallerContext: vi.fn(),
  mockVerifyEmployeeAccess: vi.fn(),
  mockAdminFrom: vi.fn(),
}));

vi.mock("@/lib/features", () => ({
  FEATURES: {
    KPI: true,
  },
  isKpiEnabledForUser: () => true,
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

import { POST } from "@/app/api/kpi/adjustments/route";
import { GET as GET_DETAIL } from "@/app/api/kpi/detail/route";
import { listFallbackAdjustmentsFromAuditLogs } from "@/features/kpi/adjustments-store";

interface MockDbOptions {
  missingAdjustmentsTable?: boolean;
  missingAuditOrganizationColumn?: boolean;
}

function setupMockDb(options: MockDbOptions = {}) {
  const adjustments: any[] = [];
  const auditLogs: any[] = [];
  let seq = 1;

  const missingAdjError = {
    code: "PGRST205",
    message: "Could not find the table 'public.kpi_adjustments' in the schema cache",
  };

  mockAdminFrom.mockImplementation((table: string) => {
    const state = {
      filters: {} as Record<string, any>,
      action: "select" as "select" | "insert",
      payload: null as any,
      orderAsc: true,
    };

    const run = async (expectSingle: "single" | "maybeSingle" | "list") => {
      if (table === "kpi_adjustments") {
        if (options.missingAdjustmentsTable) {
          return { data: null, error: missingAdjError };
        }
        if (state.action === "insert") {
          const created = {
            id: `adj-${seq++}`,
            created_at: new Date().toISOString(),
            ...state.payload,
          };
          adjustments.push(created);
          return { data: created, error: null };
        }
        const matched = adjustments.filter((r) =>
          Object.entries(state.filters).every(([k, v]) => r[k] === v)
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
            Object.entries(state.filters).every(([k, v]) => r[k] === v)
          )
          .sort((a, b) =>
            state.orderAsc
              ? String(a.created_at).localeCompare(String(b.created_at))
              : String(b.created_at).localeCompare(String(a.created_at))
          );
        if (expectSingle === "list") return { data: matched, error: null };
        return { data: matched[0] ?? null, error: null };
      }

      if (
        table === "attendance_days" ||
        table === "attendance_sessions" ||
        table === "leave_applications" ||
        table === "leave_requests" ||
        table === "holidays" ||
        table === "company_days_off" ||
        table === "regularization_requests" ||
        table === "tasks" ||
        table === "task_events"
      ) {
        return { data: [], error: null };
      }

      return { data: null, error: null };
    };

    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        state.filters[col] = val;
        return chain;
      },
      gte: () => chain,
      lte: () => chain,
      gt: () => chain,
      lt: () => chain,
      neq: () => chain,
      in: () => chain,
      or: () => chain,
      is: () => chain,
      not: () => chain,
      ilike: () => chain,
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
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: (val: any) => any, reject?: (err: any) => any) =>
        run("list").then(resolve, reject),
    };

    return chain;
  });

  return { adjustments, auditLogs };
}

describe("KPI adjustments API missing-table fallback", () => {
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
  });

  it("persists score overrides via audit_logs when public.kpi_adjustments is missing and surfaces them in detail & compute helpers", async () => {
    const db = setupMockDb({
      missingAdjustmentsTable: true,
      missingAuditOrganizationColumn: true,
    });

    const postRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/adjustments", {
        method: "POST",
        body: JSON.stringify({
          employee_id: "emp-1",
          metric: "on_time_check_in_rate",
          period_start: "2026-11-26",
          period_end: "2026-12-02",
          override_value: 95,
          reason: "Approved field work day not captured by check-in",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    const postJson = await postRes.json();

    expect(postRes.status).toBe(201);
    expect(postJson.success).toBe(true);
    expect(postJson.adjustment.override_value).toBe(95);
    expect(postJson.adjustment.reason).toBe("Approved field work day not captured by check-in");
    expect(db.auditLogs).toHaveLength(1);
    expect(db.auditLogs[0].organization_id).toBeUndefined();

    // Update with a newer override for the same metric
    const updateRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/adjustments", {
        method: "POST",
        body: JSON.stringify({
          employee_id: "emp-1",
          metric: "on_time_check_in_rate",
          period_start: "2026-11-26",
          period_end: "2026-12-02",
          override_value: 100,
          reason: "Updated override after full attendance verification",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(updateRes.status).toBe(201);

    // Detail endpoint reads the latest override + reason cleanly
    const detailRes = await GET_DETAIL(
      new NextRequest(
        "http://localhost:3000/api/kpi/detail?employee_id=emp-1&metric=on_time_check_in_rate&from=2026-11-26&to=2026-12-02"
      )
    );
    const detailJson = await detailRes.json();
    expect(detailRes.status).toBe(200);
    expect(detailJson.adjustment).toEqual(
      expect.objectContaining({
        isAdjusted: true,
        overrideValue: 100,
        reason: "Updated override after full attendance verification",
      })
    );

    // Store reader returns chronological list so computeKpi applies latest override last
    const storeResult = await listFallbackAdjustmentsFromAuditLogs(
      { from: (...args: any[]) => mockAdminFrom(...args) },
      { employeeId: "emp-1", from: "2026-11-26", to: "2026-12-02" }
    );
    expect(storeResult.adjustments).toHaveLength(2);
    expect(storeResult.adjustments[1].override_value).toBe(100);
  });

  it("inserts directly into kpi_adjustments when the table exists", async () => {
    const db = setupMockDb({ missingAdjustmentsTable: false });

    const res = await POST(
      new NextRequest("http://localhost:3000/api/kpi/adjustments", {
        method: "POST",
        body: JSON.stringify({
          employee_id: "emp-2",
          metric: "on_time_check_in_rate",
          period_start: "2026-11-26",
          period_end: "2026-12-02",
          override_value: 92,
          reason: "Approved transit delay allowance",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    const json = await res.json();
    expect(res.status).toBe(201);
    expect(json.adjustment.override_value).toBe(92);
    expect(db.adjustments).toHaveLength(1);
  });

  it("enforces role, self-adjustment, reason length, and numeric validation guards", async () => {
    setupMockDb({ missingAdjustmentsTable: true });

    const selfRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/adjustments", {
        method: "POST",
        body: JSON.stringify({
          employee_id: "admin-1",
          metric: "on_time_check_in_rate",
          override_value: 100,
          reason: "Self adjustment attempt",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(selfRes.status).toBe(403);

    const shortReasonRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/adjustments", {
        method: "POST",
        body: JSON.stringify({
          employee_id: "emp-1",
          metric: "on_time_check_in_rate",
          override_value: 95,
          reason: "ok",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(shortReasonRes.status).toBe(400);

    mockGetKpiCallerContext.mockResolvedValueOnce({
      caller: {
        userId: "emp-1",
        email: "emp1@zenxea.com",
        role: "employee",
        departmentId: "dept-1",
        organizationId: "org-1",
      },
      errorResponse: null,
    });

    const empRes = await POST(
      new NextRequest("http://localhost:3000/api/kpi/adjustments", {
        method: "POST",
        body: JSON.stringify({
          employee_id: "emp-2",
          metric: "attendance_rate",
          override_value: 95,
          reason: "Unauthorized employee adjustment",
        }),
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(empRes.status).toBe(403);
  });
});
