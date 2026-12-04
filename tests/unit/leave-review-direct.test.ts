import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { executeDirectLeaveReview } from "@/features/leave/leave-review";

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: vi.fn(async () => ({
    user: { id: "hr-1" },
    role: "hr",
    userId: "hr-1",
    supabase: {},
  })),
}));

vi.mock("@/features/auth/tenant-context", () => ({
  resolveTenantCaller: vi.fn(async () => ({
    user: { id: "hr-1" },
    context: {
      userId: "hr-1",
      organizationId: "org-1",
      role: "hr",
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

import { POST as leaveReviewPost } from "@/app/api/leave/review/route";

function createMockLeaveDb(options?: {
  reqStatus?: string;
  reqOrgId?: string;
  callerOrgId?: string;
  callerRole?: string;
  employeeId?: string;
  totalDays?: number;
  balances?: any[];
  lockedDay?: boolean;
}) {
  const opts = {
    reqStatus: "pending",
    reqOrgId: "org-1",
    callerOrgId: "org-1",
    callerRole: "hr",
    employeeId: "emp-1",
    totalDays: 2,
    lockedDay: false,
    balances: [
      {
        id: "bal-old-2025",
        allocated: 12,
        carried_forward: 0,
        adjusted: 0,
        used: 12,
        period_start: "2025-01-01",
        period_end: "2025-12-31",
      },
      {
        id: "bal-2026",
        allocated: 12,
        carried_forward: 0,
        adjusted: 0,
        used: 1,
        period_start: "2026-01-01",
        period_end: "2026-12-31",
      },
    ],
    ...options,
  };

  const calls = {
    leaveUpdate: [] as any[],
    balanceUpdate: [] as any[],
    adjustmentInsert: [] as any[],
    auditInsert: [] as any[],
    rpc: [] as any[],
  };

  const leaveReq = {
    id: "leave-1",
    organization_id: opts.reqOrgId,
    employee_id: opts.employeeId,
    leave_type_id: "lt-cl",
    start_date: "2026-11-30",
    end_date: "2026-12-01",
    total_days: opts.totalDays,
    day_part: "full",
    reason: "Family function",
    status: opts.reqStatus,
  };

  const db = {
    calls,
    rpc: vi.fn(async (fnName: string, params: any) => {
      calls.rpc.push({ fnName, params });
      return {
        data: null,
        error: { message: `Could not find the function public.${fnName} in the schema cache` },
      };
    }),
    from: vi.fn((table: string) => {
      if (table === "leave_requests") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({ data: leaveReq, error: null }),
            }),
          }),
          update: vi.fn((payload: any) => {
            calls.leaveUpdate.push(payload);
            return {
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  select: vi.fn().mockResolvedValue({
                    data: opts.reqStatus === "pending" ? [{ id: "leave-1" }] : [],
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
                  manager_id: "mgr-1",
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
              gte: vi.fn().mockReturnValue({
                lte: vi.fn().mockReturnValue({
                  eq: vi.fn().mockResolvedValue({
                    data: opts.lockedDay ? [{ work_date: "2026-11-30" }] : [],
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        };
      }

      if (table === "leave_balances") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValue({
                  data: opts.balances,
                  error: null,
                }),
              }),
            }),
          }),
          update: vi.fn((payload: any) => ({
            eq: vi.fn(async (_col: string, id: string) => {
              calls.balanceUpdate.push({ id, payload });
              return { error: null };
            }),
          })),
        };
      }

      if (table === "leave_balance_adjustments") {
        return {
          insert: vi.fn(async (payload: any) => {
            calls.adjustmentInsert.push(payload);
            return { error: null };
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

describe("Direct leave review logic", () => {
  it("validates minimum decision note length", async () => {
    const db = createMockLeaveDb();
    const res = await executeDirectLeaveReview({
      db,
      actorId: "hr-1",
      requestId: "leave-1",
      action: "approve",
      reviewNote: "no",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("at least 5 characters");
  });

  it("prevents duplicate leave reviews on already decided requests", async () => {
    const db = createMockLeaveDb({ reqStatus: "approved" });
    const res = await executeDirectLeaveReview({
      db,
      actorId: "hr-1",
      requestId: "leave-1",
      action: "approve",
      reviewNote: "Approving again",
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("already been approved");
    expect(db.calls.balanceUpdate).toHaveLength(0);
  });

  it("rejects approval when available leave balance is insufficient", async () => {
    const db = createMockLeaveDb({ totalDays: 15 });
    const res = await executeDirectLeaveReview({
      db,
      actorId: "hr-1",
      requestId: "leave-1",
      action: "approve",
      reviewNote: "Trying to approve",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("Insufficient leave balance");
    expect(db.calls.leaveUpdate).toHaveLength(0);
  });

  it("approves leave, deducts only the active period balance row, and writes audit log", async () => {
    const db = createMockLeaveDb({ totalDays: 2 });
    const res = await executeDirectLeaveReview({
      db,
      actorId: "hr-1",
      requestId: "leave-1",
      action: "approve",
      reviewNote: "Approved for Dec 2026.",
    });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("approved");
    expect(
      db.calls.rpc.some(
        (c: any) =>
          c.fnName === "service_review_leave_request" ||
          c.fnName === "service_review_regularization_request"
      )
    ).toBe(false);

    expect(db.calls.leaveUpdate[0]).toMatchObject({
      status: "approved",
      review_note: "Approved for Dec 2026.",
      reviewed_by: "hr-1",
    });
    expect(db.calls.balanceUpdate).toEqual([
      {
        id: "bal-2026",
        payload: expect.objectContaining({ used: 3 }),
      },
    ]);
    expect(db.calls.adjustmentInsert[0]).toMatchObject({
      amount: -2,
      idempotency_key: "leave_approve:leave-1",
    });
    expect(db.calls.auditInsert[0]).toMatchObject({
      action: "LEAVE_APPROVED",
      record_id: "leave-1",
    });
  });

  it("rejects leave cleanly without touching leave_balances", async () => {
    const db = createMockLeaveDb();
    const res = await executeDirectLeaveReview({
      db,
      actorId: "hr-1",
      requestId: "leave-1",
      action: "reject",
      reviewNote: "Critical release day.",
    });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("rejected");
    expect(db.calls.balanceUpdate).toHaveLength(0);
    expect(db.calls.auditInsert[0]).toMatchObject({
      action: "LEAVE_REJECTED",
    });
  });
});

describe("POST /api/leave/review route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckIdempotency.mockResolvedValue(null);
    mockAdminDb = createMockLeaveDb();
    mockAdminDb.rpc = vi.fn(async (fnName: string, params: any) => {
      mockAdminDb.calls.rpc.push({ fnName, params });
      return {
        data: {
          status: "approved",
          review_note: params.p_review_note,
          employee_id: "emp-1",
          start_date: "2026-11-30",
          end_date: "2026-12-01",
          idempotent_replay: false,
        },
        error: null,
      };
    });
  });

  it("returns clean JSON response, notifies employee, and forwards idempotency key to service RPC", async () => {
    const req = new NextRequest("http://localhost:3000/api/leave/review", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "leave-idem-1",
      },
      body: JSON.stringify({
        requestId: "leave-1",
        action: "approve",
        reviewNote: "Approved by HR",
      }),
    });

    const res = await leaveReviewPost(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({
      success: true,
      status: "approved",
      review_note: "Approved by HR",
      idempotentReplay: false,
    });
    expect(mockAdminDb.calls.rpc[0]).toEqual({
      fnName: "service_review_leave_request",
      params: expect.objectContaining({
        p_actor_id: "hr-1",
        p_organization_id: "org-1",
        p_request_id: "leave-1",
        p_action: "approve",
        p_review_note: "Approved by HR",
        p_idempotency_key: "leave-idem-1",
      }),
    });
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it("retries leave lookup via fallbackDb when admin client gets permission denied (42501) instead of returning 404 Leave request not found", async () => {
    const primaryDeniedDb = {
      from: vi.fn(() => ({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi.fn().mockResolvedValue({
              data: null,
              error: { code: "42501", message: "permission denied for table leave_requests" },
            }),
          }),
        }),
      })),
    };
    const fallbackDb = createMockLeaveDb({ totalDays: 1 });

    const res = await executeDirectLeaveReview({
      db: primaryDeniedDb,
      fallbackDb,
      actorId: "hr-1",
      requestId: "  leave-1  ",
      action: "approve",
      reviewNote: "Approved via authenticated fallback client.",
    });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("approved");
    expect(fallbackDb.calls.leaveUpdate).toHaveLength(1);
    expect(fallbackDb.calls.balanceUpdate).toHaveLength(1);
  });
});
