import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const mockNotify = vi.fn().mockResolvedValue({ success: true, inAppCount: 1, emailCount: 1 });
vi.mock("@/features/notifications/notify", () => ({
  notify: (...args: any[]) => mockNotify(...args),
}));

vi.mock("@/lib/email/resend", () => ({
  sendInactivityAutoLogoutEmail: vi.fn().mockResolvedValue({ success: true }),
}));

import { processSessionTimeouts } from "@/features/attendance/session-timeout";
import { processShiftNotifications } from "@/features/attendance/shift-notifications";

describe("1-minute tab-close grace & shift notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.INACTIVITY_TIMEOUT_MINUTES;
    delete process.env.BREAK_OVERSTAY_GRACE_MINUTES;
  });

  it("keeps open sessions active during shift even if last_seen_at is stale, and closes 20m after shift end", async () => {
    const midShiftNow = new Date("2026-12-01T06:00:00.000Z"); // 11:30 IST (mid-shift for 09:00-17:00)
    const lastSeen30sAgo = new Date(midShiftNow.getTime() - 30_000).toISOString();
    const lastSeen65sAgo = new Date(midShiftNow.getTime() - 65_000).toISOString();

    const sessions: any[] = [
      {
        id: "sess-reopened-30s",
        employee_id: "emp-1",
        organization_id: "org-1",
        work_date: "2026-12-01",
        check_in_at: "2026-12-01T03:30:00.000Z",
        check_out_at: null,
        last_seen_at: lastSeen30sAgo,
        auto_logged_out: false,
        auto_logout_notified: false,
        note: JSON.stringify({ originalNote: "", breaks: [], lastSeenAt: lastSeen30sAgo }),
      },
      {
        id: "sess-closed-65s",
        employee_id: "emp-2",
        organization_id: "org-1",
        work_date: "2026-12-01",
        check_in_at: "2026-12-01T03:30:00.000Z",
        check_out_at: null,
        last_seen_at: lastSeen65sAgo,
        auto_logged_out: false,
        auto_logout_notified: false,
        note: JSON.stringify({ originalNote: "", breaks: [], lastSeenAt: lastSeen65sAgo }),
      },
    ];

    const adminClient: any = {
      rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
      from: vi.fn((table: string) => {
        if (table === "employees") {
          return {
            select: () => ({
              eq: (_col: string, id: string) => ({
                maybeSingle: async () => ({
                  data: {
                    id,
                    organization_id: "org-1",
                    full_name: id,
                    email: `${id}@example.com`,
                    timezone: "Asia/Kolkata",
                    shift_start_time: "09:00:00",
                    shift_end_time: "17:00:00",
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "attendance_sessions") {
          return {
            select: () => {
              const chain: any = {
                is: () => chain,
                eq: () => chain,
                then: (resolve: any) => resolve({ data: sessions, error: null }),
              };
              return chain;
            },
            update: (payload: any) => {
              const filters: Record<string, any> = {};
              const chain: any = {
                eq: (col: string, val: any) => {
                  filters[col] = val;
                  return chain;
                },
                is: () => chain,
                select: async () => {
                  const idx = sessions.findIndex((s) => s.id === filters.id && s.check_out_at === null);
                  if (idx === -1) return { data: [], error: null };
                  sessions[idx] = { ...sessions[idx], ...payload };
                  return { data: [{ id: filters.id }], error: null };
                },
              };
              return chain;
            },
          };
        }
        return {
          insert: async () => ({ data: null, error: null }),
        };
      }),
    };

    // During active shift (11:30 IST): neither session auto-closes
    const midResult = await processSessionTimeouts({
      adminClient,
      organizationId: "org-1",
      now: midShiftNow,
    });
    expect(midResult.inactivityTimeoutMinutes).toBe(20);
    expect(midResult.timedOutCount).toBe(0);
    expect(sessions[0].check_out_at).toBeNull();
    expect(sessions[1].check_out_at).toBeNull();

    // After shift end + 20m grace (17:25 IST = 11:55Z): both unclosed sessions auto-checkout cleanly
    const postShiftNow = new Date("2026-12-01T11:55:00.000Z");
    const postResult = await processSessionTimeouts({
      adminClient,
      organizationId: "org-1",
      now: postShiftNow,
    });
    expect(postResult.timedOutCount).toBe(2);
    expect(sessions[0].check_out_at).toBe("2026-12-01T11:50:00.000Z");
    expect(sessions[1].check_out_at).toBe("2026-12-01T11:50:00.000Z");
  });

  function createShiftMockClient(opts: {
    sessions: Array<{ id: string; check_out_at: string | null }>;
    existingDedupeKeys?: string[];
    graceMinutes?: number;
  }) {
    const existingKeys = new Set(opts.existingDedupeKeys || []);
    return {
      from: vi.fn((table: string) => {
        if (table === "employees") {
          return {
            select: () => {
              const chain: any = {
                eq: () => chain,
                then: (resolve: any) =>
                  resolve({
                    data: [
                      {
                        id: "emp-1",
                        organization_id: "org-1",
                        full_name: "Test User",
                        email: "test@example.com",
                        timezone: "Asia/Kolkata",
                        shift_start_time: "09:00:00",
                        shift_end_time: "18:00:00",
                        status: "active",
                      },
                    ],
                    error: null,
                  }),
              };
              return chain;
            },
          };
        }
        if (table === "attendance_policies") {
          return {
            select: () => {
              const chain: any = {
                eq: () => chain,
                order: () => chain,
                limit: () => chain,
                maybeSingle: async () => ({
                  data: { grace_minutes: opts.graceMinutes ?? 15 },
                  error: null,
                }),
              };
              return chain;
            },
          };
        }
        if (table === "attendance_sessions") {
          return {
            select: () => {
              const chain: any = {
                eq: () => chain,
                then: (resolve: any) => resolve({ data: opts.sessions, error: null }),
              };
              return chain;
            },
          };
        }
        if (table === "notifications") {
          return {
            select: () => {
              let dedupeKey = "";
              const chain: any = {
                eq: (col: string, val: string) => {
                  if (col === "dedupe_key") dedupeKey = val;
                  return chain;
                },
                limit: () => chain,
                maybeSingle: async () => ({
                  data: existingKeys.has(dedupeKey) ? { id: "notif-1" } : null,
                  error: null,
                }),
              };
              return chain;
            },
          };
        }
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
        };
      }),
    };
  }

  it("sends 'You should log in soon' notification + email 2 minutes before shift start and deduplicates", async () => {
    // 08:58 IST = 03:28 UTC
    const now = new Date("2026-12-01T03:28:00.000Z");
    const adminClient = createShiftMockClient({ sessions: [] });

    const res1 = await processShiftNotifications({ adminClient, employeeId: "emp-1", now });
    expect(res1.sent).toHaveLength(1);
    expect(res1.sent[0].kind).toBe("shift_starting_soon");
    expect(res1.sent[0].emailRequested).toBe(true);
    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Shift Starting Soon",
        body: expect.stringContaining("You should log in soon"),
        forceEmail: true,
        dedupeKey: "shift-starting-soon:emp-1:2026-12-01",
      })
    );

    // Second run with existing dedupe key does not send duplicate
    mockNotify.mockClear();
    const adminClientDup = createShiftMockClient({
      sessions: [],
      existingDedupeKeys: ["shift-starting-soon:emp-1:2026-12-01"],
    });
    const res2 = await processShiftNotifications({ adminClient: adminClientDup, employeeId: "emp-1", now });
    expect(res2.sent).toHaveLength(0);
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("sends 'You are late' notification + email after shift start + excused grace time", async () => {
    // 09:16 IST (16 mins after 09:00 with 15m grace) = 03:46 UTC
    const now = new Date("2026-12-01T03:46:00.000Z");
    const adminClient = createShiftMockClient({ sessions: [], graceMinutes: 15 });

    const res = await processShiftNotifications({ adminClient, employeeId: "emp-1", now });
    expect(res.sent).toHaveLength(1);
    expect(res.sent[0].kind).toBe("shift_late");
    expect(res.sent[0].emailRequested).toBe(true);
    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "You Are Late",
        body: expect.stringContaining("You are late"),
        forceEmail: true,
        dedupeKey: "shift-late:emp-1:2026-12-01",
      })
    );
  });

  it("sends shift-ending-soon notification 2 minutes before logout time while keeping timer running", async () => {
    // 17:58 IST = 12:28 UTC
    const now = new Date("2026-12-01T12:28:00.000Z");
    const adminClient = createShiftMockClient({
      sessions: [{ id: "sess-open", check_out_at: null }],
    });

    const res = await processShiftNotifications({ adminClient, employeeId: "emp-1", now });
    expect(res.sent).toHaveLength(1);
    expect(res.sent[0].kind).toBe("shift_ending_soon");
    expect(res.sent[0].emailRequested).toBe(false);
    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Shift Ending Soon",
        body: expect.stringContaining("about to be over in 2 minutes"),
        forceEmail: false,
        dedupeKey: "shift-ending-soon:emp-1:2026-12-01",
      })
    );
  });

  it("sends shift-ended notification 5 minutes after logout time while keeping timer running", async () => {
    // 18:05 IST = 12:35 UTC
    const now = new Date("2026-12-01T12:35:00.000Z");
    const adminClient = createShiftMockClient({
      sessions: [{ id: "sess-open", check_out_at: null }],
    });

    const res = await processShiftNotifications({ adminClient, employeeId: "emp-1", now });
    expect(res.sent).toHaveLength(1);
    expect(res.sent[0].kind).toBe("shift_ended");
    expect(res.sent[0].emailRequested).toBe(false);
    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Shift Is Over",
        body: expect.stringContaining("ended 5 minutes ago"),
        forceEmail: false,
        dedupeKey: "shift-ended-5m:emp-1:2026-12-01",
      })
    );
  });

  it("skips shift-late alerts on approved full-day leave, company days off, and Sundays", async () => {
    const buildClientWithSkip = (opts: { onLeave?: boolean; holiday?: boolean }) => ({
      from: vi.fn((table: string) => {
        if (table === "employees") {
          return {
            select: () => {
              const chain: any = {
                eq: () => chain,
                then: (resolve: any) =>
                  resolve({
                    data: [
                      {
                        id: "emp-1",
                        organization_id: "org-1",
                        full_name: "Leave User",
                        email: "leave@example.com",
                        timezone: "Asia/Kolkata",
                        shift_start_time: "09:00:00",
                        shift_end_time: "17:00:00",
                        status: "active",
                      },
                    ],
                    error: null,
                  }),
              };
              return chain;
            },
          };
        }
        if (table === "attendance_policies") {
          return {
            select: () => {
              const chain: any = {
                eq: () => chain,
                order: () => chain,
                limit: () => chain,
                maybeSingle: async () => ({ data: { grace_minutes: 15 }, error: null }),
              };
              return chain;
            },
          };
        }
        if (table === "attendance_sessions") {
          return {
            select: () => {
              const chain: any = {
                eq: () => chain,
                then: (resolve: any) => resolve({ data: [], error: null }),
              };
              return chain;
            },
          };
        }
        if (table === "leave_requests") {
          return {
            select: () => {
              const chain: any = {
                eq: () => chain,
                lte: () => chain,
                gte: () => chain,
                limit: () => chain,
                maybeSingle: async () => ({
                  data: opts.onLeave ? { id: "leave-1" } : null,
                  error: null,
                }),
              };
              return chain;
            },
          };
        }
        if (table === "company_days_off") {
          return {
            select: () => {
              const chain: any = {
                eq: () => chain,
                limit: () => chain,
                maybeSingle: async () => ({
                  data: opts.holiday ? { id: "hol-1" } : null,
                  error: null,
                }),
              };
              return chain;
            },
          };
        }
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
        };
      }),
    });

    // Tuesday 2026-12-01 09:30 IST on approved full-day leave
    const leaveRes = await processShiftNotifications({
      adminClient: buildClientWithSkip({ onLeave: true }),
      employeeId: "emp-1",
      now: new Date("2026-12-01T04:00:00.000Z"),
    });
    expect(leaveRes.sent).toHaveLength(0);

    // Tuesday 2026-12-01 09:30 IST on company holiday
    const holRes = await processShiftNotifications({
      adminClient: buildClientWithSkip({ holiday: true }),
      employeeId: "emp-1",
      now: new Date("2026-12-01T04:00:00.000Z"),
    });
    expect(holRes.sent).toHaveLength(0);

    // Sunday 2026-12-06 09:30 IST
    const sunRes = await processShiftNotifications({
      adminClient: buildClientWithSkip({}),
      employeeId: "emp-1",
      now: new Date("2026-12-06T04:00:00.000Z"),
    });
    expect(sunRes.sent).toHaveLength(0);
    expect(mockNotify).not.toHaveBeenCalled();
  });
});
