import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockRequireApprovedUser,
  mockGetAdminClient,
  mockEvaluatePreCheckInLock,
  mockGetEmployeeWorkDate,
  mockCheckIdempotency,
  mockRecordIdempotency,
  mockResolveOrgMaxBreakMinutes,
  mockSendInactivityAutoLogoutEmail,
} = vi.hoisted(() => ({
  mockRequireApprovedUser: vi.fn(),
  mockGetAdminClient: vi.fn(),
  mockEvaluatePreCheckInLock: vi.fn(),
  mockGetEmployeeWorkDate: vi.fn(),
  mockCheckIdempotency: vi.fn(),
  mockRecordIdempotency: vi.fn(),
  mockResolveOrgMaxBreakMinutes: vi.fn(),
  mockSendInactivityAutoLogoutEmail: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: (...args: any[]) => mockRequireApprovedUser(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => mockGetAdminClient(),
  supabaseAdmin: {
    from: (...args: any[]) => mockGetAdminClient().from(...args),
    rpc: (...args: any[]) => mockGetAdminClient().rpc(...args),
    auth: {
      getUser: (...args: any[]) => mockGetAdminClient().auth.getUser(...args),
    },
  },
}));

vi.mock("@/lib/date/timezone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/date/timezone")>();
  return {
    ...actual,
    evaluatePreCheckInLock: (...args: any[]) => mockEvaluatePreCheckInLock(...args),
    getEmployeeWorkDate: (...args: any[]) => mockGetEmployeeWorkDate(...args),
  };
});

vi.mock("@/lib/api/idempotency", () => ({
  checkIdempotency: (...args: any[]) => mockCheckIdempotency(...args),
  recordIdempotency: (...args: any[]) => mockRecordIdempotency(...args),
}));

vi.mock("@/features/attendance/break-timeout", () => ({
  resolveOrgMaxBreakMinutes: (...args: any[]) => mockResolveOrgMaxBreakMinutes(...args),
}));

vi.mock("@/lib/email/resend", () => ({
  sendInactivityAutoLogoutEmail: (...args: any[]) => mockSendInactivityAutoLogoutEmail(...args),
}));

import { processSessionTimeouts } from "@/features/attendance/session-timeout";
import { POST as checkInPost } from "@/app/api/attendance/check-in/route";
import { parseUtcTimestampMs } from "@/lib/date/timezone";

describe("Check-in & auto-sign-out false positive prevention", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveOrgMaxBreakMinutes.mockResolvedValue(60);
    mockSendInactivityAutoLogoutEmail.mockResolvedValue({ success: true, simulated: true });
    mockEvaluatePreCheckInLock.mockReturnValue({ isLocked: false });
    mockGetEmployeeWorkDate.mockReturnValue("2026-12-02");
    mockCheckIdempotency.mockResolvedValue(null);
    mockRecordIdempotency.mockResolvedValue(undefined);
  });

  it("never auto-closes a newly created session even when employees.last_seen_at is stale from yesterday and session last_seen_at is null", async () => {
    const now = new Date("2026-12-02T04:00:00.000Z"); // 09:30 AM IST
    const checkIn5SecondsAgo = new Date(now.getTime() - 5_000).toISOString();
    const yesterdayLastSeen = "2026-12-01T12:00:00.000Z";

    const sessions = [
      {
        id: "sess-brand-new",
        employee_id: "emp-1",
        organization_id: "org-1",
        work_date: "2026-12-02",
        check_in_at: checkIn5SecondsAgo,
        check_out_at: null,
        last_seen_at: null,
        note: "",
        auto_logged_out: false,
        auto_logout_notified: false,
      },
    ];

    const client = {
      from: vi.fn((table: string) => {
        const filters: Record<string, any> = {};
        const chain: any = {
          select: () => chain,
          eq: (col: string, val: any) => {
            filters[col] = val;
            return chain;
          },
          is: () => chain,
          update: () => chain,
          insert: async () => ({ data: null, error: null }),
          maybeSingle: async () => {
            if (table === "employees") {
              return {
                data: {
                  id: "emp-1",
                  organization_id: "org-1",
                  full_name: "Aadhithya",
                  email: "aadhithya@zenxea.com",
                  timezone: "Asia/Kolkata",
                  last_seen_at: yesterdayLastSeen,
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
          then: (resolve: any) => {
            if (table === "attendance_sessions") {
              return resolve({ data: sessions, error: null });
            }
            return resolve({ data: [], error: null });
          },
        };
        return chain;
      }),
      rpc: vi.fn(async () => ({ data: null, error: null })),
    };

    const result = await processSessionTimeouts({
      adminClient: client,
      employeeId: "emp-1",
      now,
      inactivityTimeoutMinutes: 20,
    });

    expect(result.checkedCount).toBe(1);
    expect(result.timedOutCount).toBe(0);
    expect(sessions[0].check_out_at).toBeNull();
    expect(mockSendInactivityAutoLogoutEmail).not.toHaveBeenCalled();
  });

  it("parses timezone-naive SQL timestamps as UTC so Asia/Kolkata +05:30 cannot trigger false >20m staleness", async () => {
    const now = new Date("2026-12-02T04:05:00.000Z");
    // Naive Postgres timestamp 5 minutes ago in UTC (without trailing Z)
    const naiveUtcFiveMinAgo = "2026-12-02 04:00:00";

    expect(parseUtcTimestampMs(naiveUtcFiveMinAgo)).toBe(
      new Date("2026-12-02T04:00:00.000Z").getTime()
    );

    const sessions = [
      {
        id: "sess-naive-ts",
        employee_id: "emp-1",
        organization_id: "org-1",
        work_date: "2026-12-02",
        check_in_at: naiveUtcFiveMinAgo,
        check_out_at: null,
        last_seen_at: naiveUtcFiveMinAgo,
        note: "",
        auto_logged_out: false,
        auto_logout_notified: false,
      },
    ];

    const client = {
      from: vi.fn((table: string) => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          is: () => chain,
          update: () => chain,
          maybeSingle: async () =>
            table === "employees"
              ? {
                  data: {
                    id: "emp-1",
                    organization_id: "org-1",
                    full_name: "Priya",
                    email: "priya@zenxea.com",
                    timezone: "Asia/Kolkata",
                    last_seen_at: "2026-12-01 10:00:00",
                  },
                  error: null,
                }
              : { data: null, error: null },
          then: (resolve: any) => resolve({ data: sessions, error: null }),
        };
        return chain;
      }),
      rpc: vi.fn(async () => ({ data: null, error: null })),
    };

    const prevTimeoutEnv = process.env.INACTIVITY_TIMEOUT_MINUTES;
    process.env.INACTIVITY_TIMEOUT_MINUTES = "20";
    try {
      const result = await processSessionTimeouts({
        adminClient: client,
        employeeId: "emp-1",
        now,
      });

      expect(result.timedOutCount).toBe(0);
      expect(sessions[0].check_out_at).toBeNull();
    } finally {
      if (prevTimeoutEnv === undefined) {
        delete process.env.INACTIVITY_TIMEOUT_MINUTES;
      } else {
        process.env.INACTIVITY_TIMEOUT_MINUTES = prevTimeoutEnv;
      }
    }
  });

  it("POST /api/attendance/check-in initializes UTC last_seen_at even if status column is absent, and immediate processSessionTimeouts leaves session open", async () => {
    const dbSessions: any[] = [];
    const empRow = {
      id: "emp-1",
      organization_id: "org-1",
      full_name: "Priya",
      email: "priya@zenxea.com",
      shift_start_time: "09:00:00",
      shift_end_time: "18:00:00",
      timezone: "Asia/Kolkata",
      last_seen_at: "2026-12-01T12:00:00.000Z", // stale before check-in
    };

    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "emp-1", email: "priya@zenxea.com" },
    });

    const client = {
      auth: {
        getUser: vi.fn(async () => ({
          data: { user: { id: "emp-1", email: "priya@zenxea.com" } },
          error: null,
        })),
      },
      from: vi.fn((table: string) => {
        let mode: "select" | "insert" | "update" = "select";
        let payload: any = null;
        const chain: any = {
          select: () => chain,
          insert: (row: any) => {
            mode = "insert";
            payload = { ...row };
            return chain;
          },
          update: (upd: any) => {
            mode = "update";
            payload = { ...upd };
            return chain;
          },
          eq: () => chain,
          is: () => chain,
          not: () => chain,
          limit: () => chain,
          single: async () => {
            if (table === "attendance_sessions" && mode === "insert") {
              if ("status" in payload) {
                return {
                  data: null,
                  error: {
                    code: "PGRST204",
                    message: "Could not find the 'status' column of 'attendance_sessions' in the schema cache",
                  },
                };
              }
              const created = { id: "sess-new-1", check_out_at: null, ...payload };
              dbSessions.push(created);
              return { data: created, error: null };
            }
            return { data: null, error: null };
          },
          maybeSingle: async () => {
            if (table === "employees") return { data: empRow, error: null };
            if (table === "organization_members") {
              return { data: { shift_start_time: "09:00:00", shift_end_time: "18:00:00" }, error: null };
            }
            return { data: null, error: null };
          },
          then: (resolve: any) => {
            if (table === "employees" && mode === "update" && payload?.last_seen_at) {
              empRow.last_seen_at = payload.last_seen_at;
            }
            if (table === "attendance_sessions" && mode === "select") {
              return resolve({ data: dbSessions.filter((s) => !s.check_out_at), error: null });
            }
            return resolve({ data: [], error: null });
          },
        };
        return chain;
      }),
      rpc: vi.fn(async () => ({ data: null, error: null })),
    };

    mockGetAdminClient.mockReturnValue(client);

    const req = new NextRequest("http://localhost:3000/api/attendance/check-in", {
      method: "POST",
      headers: { Authorization: "Bearer test-token" },
      body: JSON.stringify({}),
    });

    const checkInRes = await checkInPost(req);
    const checkInJson = await checkInRes.json();

    expect(checkInRes.status).toBe(200);
    expect(checkInJson.success).toBe(true);
    expect(dbSessions).toHaveLength(1);
    expect(dbSessions[0].last_seen_at).toMatch(/Z$/);
    expect(dbSessions[0].check_in_at).toBe(dbSessions[0].last_seen_at);
    expect(empRow.last_seen_at).toBe(dbSessions[0].last_seen_at);

    // Immediately running processSessionTimeouts right after check-in must keep session active
    const timeoutRes = await processSessionTimeouts({
      adminClient: client,
      employeeId: "emp-1",
      now: new Date(Date.now() + 1_000),
    });
    expect(timeoutRes.timedOutCount).toBe(0);
    expect(dbSessions[0].check_out_at).toBeNull();
  });
});
