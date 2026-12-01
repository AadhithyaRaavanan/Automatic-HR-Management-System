import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { executeDirectRegularizationReview } from "@/features/requests/regularization-review";

// Mocks for route handler test
vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: vi.fn(async () => ({
    user: { id: "admin-1" },
    role: "admin",
    userId: "admin-1",
    supabase: {},
  })),
}));

vi.mock("@/features/auth/tenant-context", () => ({
  resolveTenantCaller: vi.fn(async () => ({
    user: { id: "admin-1" },
    context: {
      userId: "admin-1",
      organizationId: "org-1",
      role: "admin",
      aal: "aal2",
    },
    supabase: {},
  })),
}));

const mockNotify = vi.fn().mockResolvedValue(undefined);
vi.mock("@/features/notifications/notify", () => ({
  notify: (...args: any[]) => mockNotify(...args),
}));

const mockCheckIdempotency = vi.fn().mockResolvedValue(null);
const mockRecordIdempotency = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/api/idempotency", () => ({
  checkIdempotency: (...args: any[]) => mockCheckIdempotency(...args),
  recordIdempotency: (...args: any[]) => mockRecordIdempotency(...args),
}));

let mockAdminDb: any;
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: new Proxy(
    {},
    {
      get(_target, prop) {
        return mockAdminDb[prop];
      },
    }
  ),
}));

import { POST as reviewPost } from "@/app/api/requests/review/route";

function createMockDb(options?: {
  reqStatus?: string;
  reqOrgId?: string;
  callerOrgId?: string;
  callerRole?: string;
  employeeId?: string;
  managerId?: string;
  lockedDay?: boolean;
  recalculateRpcError?: boolean;
}) {
  const opts = {
    reqStatus: "pending",
    reqOrgId: "org-1",
    callerOrgId: "org-1",
    callerRole: "admin",
    employeeId: "emp-1",
    managerId: "mgr-1",
    lockedDay: false,
    recalculateRpcError: true,
    ...options,
  };

  const calls = {
    regUpdate: [] as any[],
    sessionInsert: [] as any[],
    dayUpsert: [] as any[],
    auditInsert: [] as any[],
    rpc: [] as any[],
  };

  const regRow = {
    id: "req-1",
    organization_id: opts.reqOrgId,
    employee_id: opts.employeeId,
    work_date: "2026-11-30",
    requested_in: "2026-11-30T03:30:00.000Z",
    requested_out: "2026-11-30T11:30:00.000Z",
    reason: "Forgot morning punch",
    status: opts.reqStatus,
  };

  const db = {
    calls,
    rpc: vi.fn(async (fnName: string, params: any) => {
      calls.rpc.push({ fnName, params });
      if (opts.recalculateRpcError) {
        return {
          data: null,
          error: {
            message: `Could not find the function public.${fnName} in the schema cache`,
          },
        };
      }
      return { data: null, error: null };
    }),
    from: vi.fn((table: string) => {
      if (table === "regularization_requests") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({ data: regRow, error: null }),
            }),
          }),
          update: vi.fn((payload: any) => {
            calls.regUpdate.push(payload);
            return {
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  select: vi.fn().mockResolvedValue({
                    data: opts.reqStatus === "pending" ? [{ id: "req-1" }] : [],
                    error: null,
                  }),
                }),
              }),
            };
          }),
        };
      }

      if (table === "employees") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  id: opts.employeeId,
                  organization_id: opts.reqOrgId,
                  manager_id: opts.managerId,
                  work_target_minutes: 480,
                },
                error: null,
              }),
            }),
          }),
        };
      }

      if (table === "organization_members") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: {
                  role: opts.callerRole,
                  organization_id: opts.callerOrgId,
                  status: "active",
                },
                error: null,
              }),
            }),
          }),
        };
      }

      if (table === "attendance_days") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: opts.lockedDay ? { locked: true } : { total_minutes: 480, locked: false },
                  error: null,
                }),
              }),
            }),
          }),
          upsert: vi.fn(async (payload: any) => {
            calls.dayUpsert.push(payload);
            return { error: null };
          }),
        };
      }

      if (table === "attendance_sessions") {
        return {
          insert: vi.fn(async (payload: any) => {
            calls.sessionInsert.push(payload);
            return { error: null };
          }),
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                not: vi.fn().mockResolvedValue({
                  data: [
                    {
                      check_in_at: regRow.requested_in,
                      check_out_at: regRow.requested_out,
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "audit_logs") {
        return {
          insert: vi.fn(async (payload: any) => {
            calls.auditInsert.push(payload);
            return { error: null };
          }),
        };
      }

      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      };
    }),
  };

  return db;
}

describe("Direct regularization review logic", () => {
  it("validates minimum decision note length", async () => {
    const db = createMockDb();
    const res = await executeDirectRegularizationReview({
      db,
      actorId: "admin-1",
      requestId: "req-1",
      action: "approve",
      reviewNote: "ok",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("at least 5 characters");
  });

  it("prevents duplicate submissions on already approved/rejected requests", async () => {
    const db = createMockDb({ reqStatus: "approved" });
    const res = await executeDirectRegularizationReview({
      db,
      actorId: "admin-1",
      requestId: "req-1",
      action: "approve",
      reviewNote: "Approved again",
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("already been approved");
    expect(db.calls.sessionInsert).toHaveLength(0);
  });

  it("blocks self-approval and cross-organization reviews", async () => {
    const selfDb = createMockDb({ employeeId: "admin-1" });
    const selfRes = await executeDirectRegularizationReview({
      db: selfDb,
      actorId: "admin-1",
      requestId: "req-1",
      action: "approve",
      reviewNote: "Self approve test",
    });
    expect(selfRes.status).toBe(403);

    const crossOrgDb = createMockDb({ reqOrgId: "org-1", callerOrgId: "org-2" });
    const crossRes = await executeDirectRegularizationReview({
      db: crossOrgDb,
      actorId: "admin-1",
      requestId: "req-1",
      action: "approve",
      reviewNote: "Cross org test",
    });
    expect(crossRes.status).toBe(403);
  });

  it("approves request, creates attendance_session, and falls back directly when recalculate_day RPC is missing", async () => {
    const db = createMockDb({ recalculateRpcError: true });
    const res = await executeDirectRegularizationReview({
      db,
      actorId: "admin-1",
      requestId: "req-1",
      action: "approve",
      reviewNote: "Verified shift attendance logs.",
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.status).toBe("approved");
    expect(res.body.total_minutes).toBe(480);

    // Never calls service_review_regularization_request
    expect(
      db.calls.rpc.some((c: any) => c.fnName === "service_review_regularization_request")
    ).toBe(false);

    expect(db.calls.regUpdate[0]).toMatchObject({
      status: "approved",
      review_note: "Verified shift attendance logs.",
      reviewed_by: "admin-1",
    });
    expect(db.calls.sessionInsert[0]).toMatchObject({
      organization_id: "org-1",
      employee_id: "emp-1",
      work_date: "2026-11-30",
      source: "manual",
    });
    expect(db.calls.dayUpsert[0]).toMatchObject({
      organization_id: "org-1",
      employee_id: "emp-1",
      work_date: "2026-11-30",
      total_minutes: 480,
      status: "present",
    });
    expect(db.calls.auditInsert[0]).toMatchObject({
      action: "REGULARIZATION_APPROVED",
      record_id: "req-1",
    });
  });

  it("rejects request cleanly without modifying attendance sessions or days", async () => {
    const db = createMockDb();
    const res = await executeDirectRegularizationReview({
      db,
      actorId: "admin-1",
      requestId: "req-1",
      action: "reject",
      reviewNote: "No log found for this window.",
    });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("rejected");
    expect(db.calls.sessionInsert).toHaveLength(0);
    expect(db.calls.dayUpsert).toHaveLength(0);
    expect(db.calls.auditInsert[0]).toMatchObject({
      action: "REGULARIZATION_REJECTED",
    });
  });
});

describe("POST /api/requests/review route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckIdempotency.mockResolvedValue(null);
    mockAdminDb = createMockDb({ recalculateRpcError: true });
    mockAdminDb.rpc = vi.fn(async (fnName: string, params: any) => {
      mockAdminDb.calls.rpc.push({ fnName, params });
      return {
        data: {
          status: "approved",
          review_note: params.p_review_note,
          employee_id: "emp-1",
          work_date: "2026-11-30",
          total_minutes: 480,
          idempotent_replay: false,
        },
        error: null,
      };
    });
  });

  it("returns clean JSON response, notifies employee, and forwards idempotency key to service RPC", async () => {
    const req = new NextRequest("http://localhost:3000/api/requests/review", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "idem-123",
      },
      body: JSON.stringify({
        requestId: "req-1",
        action: "approve",
        reviewNote: "Approved by HR admin",
      }),
    });

    const res = await reviewPost(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({
      success: true,
      status: "approved",
      review_note: "Approved by HR admin",
      total_minutes: 480,
      idempotentReplay: false,
    });
    expect(mockAdminDb.calls.rpc[0]).toEqual({
      fnName: "service_review_regularization_request",
      params: expect.objectContaining({
        p_actor_id: "admin-1",
        p_organization_id: "org-1",
        p_request_id: "req-1",
        p_action: "approve",
        p_review_note: "Approved by HR admin",
        p_idempotency_key: "idem-123",
      }),
    });
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });
});
