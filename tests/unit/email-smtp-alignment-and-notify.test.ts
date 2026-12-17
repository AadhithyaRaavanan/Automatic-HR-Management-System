import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockSendNotificationEmail, mockState, fakeAdmin } = vi.hoisted(() => {
  const state = {
    notifications: [] as Array<{ id: string; user_id: string; dedupe_key: string | null }>,
    inserts: 0,
    emailCalls: 0,
  };

  const admin = {
    from(table: string) {
      if (table === "organization_members") {
        let rows = [{ user_id: "u1", organization_id: "org-1", status: "active" }];
        const q: any = {
          select: () => q,
          eq: () => q,
          in: (_col: string, vals: string[]) => {
            rows = rows.filter((r) => vals.includes(r.user_id));
            return q;
          },
          then: (res: any, rej: any) => Promise.resolve({ data: rows, error: null }).then(res, rej),
        };
        return q;
      }
      if (table === "notification_preferences") {
        const q: any = {
          select: () => q,
          in: () => q,
          eq: () => q,
          then: (res: any, rej: any) => Promise.resolve({ data: [], error: null }).then(res, rej),
        };
        return q;
      }
      if (table === "notifications") {
        let op: "select" | "upsert" | "insert" = "select";
        let payload: any[] = [];
        let dedupeFilter: string | null = null;
        let userIdsFilter: string[] | null = null;
        const q: any = {
          select: () => q,
          upsert: (rows: any[]) => {
            op = "upsert";
            payload = rows;
            return q;
          },
          insert: (rows: any[]) => {
            op = "insert";
            payload = rows;
            return q;
          },
          eq: (col: string, val: string) => {
            if (col === "dedupe_key") dedupeFilter = val;
            return q;
          },
          in: (col: string, vals: string[]) => {
            if (col === "user_id") userIdsFilter = vals;
            return q;
          },
          then: (res: any, rej: any) => {
            if (op === "upsert") {
              // Simulate partial unique index mismatch (Postgres 42P10)
              return Promise.resolve({
                data: null,
                error: { code: "42P10", message: "there is no unique or exclusion constraint matching the ON CONFLICT specification" },
              }).then(res, rej);
            }
            if (op === "select") {
              const matched = state.notifications.filter(
                (n) =>
                  (dedupeFilter === null || n.dedupe_key === dedupeFilter) &&
                  (userIdsFilter === null || userIdsFilter.includes(n.user_id))
              );
              return Promise.resolve({ data: matched, error: null }).then(res, rej);
            }
            state.inserts += payload.length;
            const created = payload.map((r, i) => ({
              id: `notif-${state.notifications.length + i + 1}`,
              user_id: r.user_id,
              dedupe_key: r.dedupe_key ?? null,
            }));
            state.notifications.push(...created);
            return Promise.resolve({ data: created, error: null }).then(res, rej);
          },
        };
        return q;
      }
      if (table === "employees") {
        const q: any = {
          select: () => q,
          in: () => q,
          eq: () => q,
          then: (res: any, rej: any) =>
            Promise.resolve({
              data: [{ id: "u1", email: "user1@example.com", full_name: "User One" }],
              error: null,
            }).then(res, rej),
        };
        return q;
      }
      throw new Error(`Unexpected table: ${table}`);
    },
    auth: {
      admin: {
        getUserById: vi.fn(async () => ({ data: { user: null }, error: null })),
      },
    },
  };

  return {
    mockSendNotificationEmail: vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 25));
      state.emailCalls++;
      return { success: true, messageId: "msg-1" };
    }),
    mockState: state,
    fakeAdmin: admin,
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: fakeAdmin,
}));

vi.mock("@/lib/email/resend", () => ({
  sendNotificationEmail: (...args: any[]) => (mockSendNotificationEmail as any)(...args),
}));

import { notify } from "@/features/notifications/notify";
import { checkRateLimit, recordFailure, clearRateLimit } from "@/features/auth/rate-limiter";

describe("notify() awaited email delivery, partial-index deduplication, and rate-limiter window reset", () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    mockState.notifications = [];
    mockState.inserts = 0;
    mockState.emailCalls = 0;
    process.env = { ...origEnv };
    delete process.env.DISABLE_AUTH_RATE_LIMIT;
    delete process.env.NEXT_PUBLIC_DEMO_MODE;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    (process.env as any).NODE_ENV = "test";
  });

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it("awaits email dispatch so emailCount is populated before notify() returns", async () => {
    const res = await notify({
      userIds: ["u1"],
      organizationId: "org-1",
      type: "reminder_shift_missed_checkin",
      typeGroup: "reminders",
      title: "You Are Late",
      body: "Please check in now.",
      dedupeKey: "shift-late:u1:2026-12-17",
      forceEmail: true,
    });

    expect(res.success).toBe(true);
    expect(res.inAppCount).toBe(1);
    expect(res.emailCount).toBe(1);
    expect(mockState.emailCalls).toBe(1);
    expect(mockSendNotificationEmail).toHaveBeenCalledTimes(1);
  });

  it("deduplicates inserts when Postgres returns 42P10 for the partial unique index", async () => {
    await notify({
      userIds: ["u1"],
      organizationId: "org-1",
      type: "reminder_shift_missed_checkin",
      typeGroup: "reminders",
      title: "You Are Late",
      body: "First",
      dedupeKey: "shift-late:u1:2026-12-17",
      forceEmail: false,
    });

    const second = await notify({
      userIds: ["u1"],
      organizationId: "org-1",
      type: "reminder_shift_missed_checkin",
      typeGroup: "reminders",
      title: "You Are Late",
      body: "Duplicate",
      dedupeKey: "shift-late:u1:2026-12-17",
      forceEmail: false,
    });

    expect(second.success).toBe(true);
    expect(second.inAppCount).toBe(0);
    expect(mockState.notifications).toHaveLength(1);
    expect(mockState.inserts).toBe(1);
  });

  it("resets rate-limit attempts after the 15-minute window expires instead of locking on 1 strike", async () => {
    vi.useFakeTimers();
    try {
      const key = "forgot_password::email::window-reset@example.com";
      await clearRateLimit(key);

      for (let i = 0; i < 4; i++) {
        await recordFailure(key);
      }
      expect((await checkRateLimit(key)).allowed).toBe(true);

      // Advance past 15-minute window
      vi.advanceTimersByTime(15 * 60 * 1000 + 1000);

      // A single attempt after window expiry must start fresh (not lock out at 5)
      await recordFailure(key);
      expect((await checkRateLimit(key)).allowed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
