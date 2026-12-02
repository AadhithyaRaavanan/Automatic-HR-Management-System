import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockSendInactivityAutoLogoutEmail } = vi.hoisted(() => ({
  mockSendInactivityAutoLogoutEmail: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/lib/email/resend", () => ({
  sendInactivityAutoLogoutEmail: (...args: any[]) =>
    mockSendInactivityAutoLogoutEmail(...args),
}));

import { processSessionTimeouts } from "@/features/attendance/session-timeout";

function makeClient(options: {
  session: any;
  employee: any;
}) {
  const notifications: any[] = [];
  const audits: any[] = [];
  const client: any = {
    from: vi.fn((table: string) => {
      let mode: "select" | "update" | "insert" = "select";
      let payload: any = null;
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        is: () => chain,
        update: (u: any) => {
          mode = "update";
          payload = u;
          return chain;
        },
        insert: (row: any) => {
          mode = "insert";
          payload = row;
          if (table === "notifications") notifications.push(row);
          if (table === "audit_logs") audits.push(row);
          return Promise.resolve({ data: row, error: null });
        },
        maybeSingle: async () => {
          if (table === "employees") return { data: options.employee, error: null };
          return { data: null, error: null };
        },
        then: (resolve: any) => {
          if (table === "attendance_sessions" && mode === "select") {
            return resolve({
              data: options.session.check_out_at ? [] : [options.session],
              error: null,
            });
          }
          if (table === "attendance_sessions" && mode === "update") {
            Object.assign(options.session, payload);
            return resolve({ data: [{ id: options.session.id }], error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    }),
    rpc: vi.fn(async () => ({ data: null, error: null })),
  };
  return { client, notifications, audits };
}

describe("Shift-end +20m auto-checkout policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSendInactivityAutoLogoutEmail.mockResolvedValue({ success: true });
  });

  it("never auto-logs out during the shift even with stale heartbeat or within 19m after shift end", async () => {
    const session = {
      id: "sess-1",
      employee_id: "emp-1",
      organization_id: "org-1",
      work_date: "2026-12-02",
      check_in_at: "2026-12-02T03:30:00.000Z", // 09:00 IST
      check_out_at: null,
      last_seen_at: "2026-12-02T03:31:00.000Z", // stale by hours
      note: "",
      auto_logged_out: false,
      auto_logout_notified: false,
    };
    const employee = {
      id: "emp-1",
      organization_id: "org-1",
      full_name: "James",
      email: "james@zenxea.com",
      timezone: "Asia/Kolkata",
      shift_start_time: "09:00:00",
      shift_end_time: "17:00:00",
    };

    const { client, notifications } = makeClient({ session, employee });

    // 13:00 IST (mid-shift, hours since last_seen_at): must stay open
    const midShiftRes = await processSessionTimeouts({
      adminClient: client,
      employeeId: "emp-1",
      now: new Date("2026-12-02T07:30:00.000Z"),
    });
    expect(midShiftRes.timedOutCount).toBe(0);
    expect(session.check_out_at).toBeNull();

    // 17:19 IST (19 mins after 17:00 shift end): must stay open
    const beforeGraceRes = await processSessionTimeouts({
      adminClient: client,
      employeeId: "emp-1",
      now: new Date("2026-12-02T11:49:00.000Z"),
    });
    expect(beforeGraceRes.timedOutCount).toBe(0);
    expect(session.check_out_at).toBeNull();
    expect(notifications).toHaveLength(0);
    expect(mockSendInactivityAutoLogoutEmail).not.toHaveBeenCalled();
  });

  it("auto-checks out 20 minutes after shift end and sends 'log out next time properly' message", async () => {
    const session = {
      id: "sess-2",
      employee_id: "emp-1",
      organization_id: "org-1",
      work_date: "2026-12-02",
      check_in_at: "2026-12-02T03:30:00.000Z", // 09:00 IST
      check_out_at: null,
      last_seen_at: "2026-12-02T11:30:00.000Z",
      note: "",
      auto_logged_out: false,
      auto_logout_notified: false,
    };
    const employee = {
      id: "emp-1",
      organization_id: "org-1",
      full_name: "James",
      email: "james@zenxea.com",
      timezone: "Asia/Kolkata",
      shift_start_time: "09:00:00",
      shift_end_time: "17:00:00",
    };

    const { client, notifications } = makeClient({ session, employee });

    // 17:20 IST (11:50 UTC) = shift_end (17:00 IST) + 20 mins
    const afterGraceRes = await processSessionTimeouts({
      adminClient: client,
      employeeId: "emp-1",
      now: new Date("2026-12-02T11:50:00.000Z"),
    });

    expect(afterGraceRes.timedOutCount).toBe(1);
    expect(session.check_out_at).toBe("2026-12-02T11:50:00.000Z");
    expect(notifications).toHaveLength(1);
    expect(notifications[0].body.toLowerCase()).toContain("log out next time properly");
    expect(mockSendInactivityAutoLogoutEmail).toHaveBeenCalledTimes(1);
    expect(
      mockSendInactivityAutoLogoutEmail.mock.calls[0][0].reasonText.toLowerCase()
    ).toContain("log out next time properly");
  });

  it("handles overnight shifts by adding 1 day to shift_end_time", async () => {
    const session = {
      id: "sess-night",
      employee_id: "emp-2",
      organization_id: "org-1",
      work_date: "2026-12-02",
      check_in_at: "2026-12-02T16:30:00.000Z", // 22:00 IST on Dec 2
      check_out_at: null,
      last_seen_at: "2026-12-02T16:30:00.000Z",
      note: "",
      auto_logged_out: false,
      auto_logout_notified: false,
    };
    const employee = {
      id: "emp-2",
      organization_id: "org-1",
      full_name: "Night",
      email: "night@zenxea.com",
      timezone: "Asia/Kolkata",
      shift_start_time: "22:00:00",
      shift_end_time: "06:00:00",
    };

    const { client } = makeClient({ session, employee });

    // 06:10 IST on Dec 3 (00:40 UTC) -> still within 20m grace
    const beforeRes = await processSessionTimeouts({
      adminClient: client,
      employeeId: "emp-2",
      now: new Date("2026-12-03T00:40:00.000Z"),
    });
    expect(beforeRes.timedOutCount).toBe(0);

    // 06:20 IST on Dec 3 (00:50 UTC) -> auto-checkout triggers
    const afterRes = await processSessionTimeouts({
      adminClient: client,
      employeeId: "emp-2",
      now: new Date("2026-12-03T00:50:00.000Z"),
    });
    expect(afterRes.timedOutCount).toBe(1);
    expect(session.check_out_at).toBe("2026-12-03T00:50:00.000Z");
  });
});
