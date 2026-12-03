import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const mockGetAdminClient = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => mockGetAdminClient(),
  supabaseAdmin: {},
}));

vi.mock("@/features/auth/tenant-context", () => ({
  resolveTenantCaller: vi.fn(async () => ({
    user: { id: "emp-1", email: "emp@zenxea.com" },
    context: {
      userId: "emp-1",
      organizationId: "org-1",
      role: "employee",
      aal: "aal1",
    },
  })),
}));

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => false,
}));

vi.mock("@/features/notifications/birthdays", () => ({
  getVerifiedEmployeeBirthdays: async () => [],
}));

import {
  computeSessionWorkedMinutes,
  resolveSessionDateKey,
} from "@/features/attendance/session-intervals";
import { GET as calendarGet } from "@/app/api/attendance/calendar/route";

describe("Attendance session intervals & Asia/Kolkata date normalization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("computes live elapsed worked minutes for open sessions minus breaks", () => {
    const nowMs = new Date("2026-11-30T04:30:00.000Z").getTime();
    // Checked in 16 mins ago, took a completed 5m break -> 11m worked
    const mins = computeSessionWorkedMinutes(
      {
        check_in_at: "2026-11-30T04:14:00.000Z",
        check_out_at: null,
        note: JSON.stringify({
          originalNote: "",
          breaks: [
            {
              id: "brk-1",
              type: "short_break",
              startTime: "2026-11-30T04:20:00.000Z",
              endTime: "2026-11-30T04:25:00.000Z",
              durationMinutes: 5,
              status: "completed",
            },
          ],
        }),
      },
      nowMs
    );
    expect(mins).toBe(11);
  });

  it("normalizes UTC midnight crossover sessions to Asia/Kolkata calendar dates", () => {
    // 2026-11-29T19:30:00.000Z is 2026-11-30 01:00 AM IST
    const resolved = resolveSessionDateKey(
      {
        work_date: "2026-11-29",
        check_in_at: "2026-11-29T19:30:00.000Z",
        check_out_at: null,
      },
      "Asia/Kolkata"
    );
    expect(resolved).toBe("2026-11-30");
  });

  it("GET /api/attendance/calendar includes open active sessions and normalizes work_date in Asia/Kolkata", async () => {
    const activeSession = {
      id: "sess-open-today",
      employee_id: "emp-1",
      work_date: "2026-11-29", // UTC-skewed DB date, check-in is 2026-11-30 IST
      check_in_at: "2026-11-29T20:00:00.000Z",
      check_out_at: null,
      source: "web",
      note: null,
    };

    const fakeAdminClient = {
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: {
            user: {
              id: "emp-1",
              email: "emp@zenxea.com",
              user_metadata: { role: "employee" },
            },
          },
          error: null,
        }),
      },
      from: vi.fn((table: string) => {
        if (table === "organization_members") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { role: "employee" }, error: null }),
              }),
            }),
          };
        }
        if (table === "attendance_policies") {
          const chain: any = { eq: () => chain, order: () => chain, limit: () => chain, maybeSingle: async () => ({ data: null }) };
          return { select: () => chain };
        }
        if (table === "holidays" || table === "attendance_days") {
          const chain: any = {
            eq: () => chain,
            in: () => chain,
            gte: () => chain,
            order: () => chain,
            limit: async () => ({ data: [
              { date: "2026-11-05", name: "Company holiday" },
              { date: "2027-01-01", name: "New Year" },
            ], error: null }),
            lte: async () => ({ data: [], error: null }),
          };
          return { select: () => chain };
        }
        if (table === "attendance_sessions") {
          return {
            select: () => {
              const state: any = { isOpenQuery: false };
              const chain: any = {
                eq: () => chain,
                in: () => chain,
                gte: () => chain,
                lte: () => chain,
                is: (_col: string, val: any) => {
                  if (val === null) state.isOpenQuery = true;
                  return chain;
                },
                order: async () => ({
                  data: state.isOpenQuery ? [activeSession] : [],
                  error: null,
                }),
              };
              return chain;
            },
          };
        }
        if (table === "employees") {
          const empChain: any = {
            eq: () => empChain,
            maybeSingle: async () => ({
              data: {
                id: "emp-1",
                organization_id: "org-1",
                department_id: "dept-1",
                manager_id: null,
                full_name: "Test Employee",
                email: "emp@zenxea.com",
                timezone: "Asia/Kolkata",
                shift_start_time: "09:00:00",
                shift_end_time: "18:00:00",
                departments: { name: "Engineering" },
                job_titles: { title_name: "Developer" },
              },
              error: null,
            }),
          };
          return { select: () => empChain };
        }
        throw new Error(`Unexpected table: ${table}`);
      }),
    };

    mockGetAdminClient.mockReturnValue(fakeAdminClient);

    const req = new NextRequest(
      "http://localhost:3000/api/attendance/calendar?month=11&year=2026",
      { headers: { Authorization: "Bearer test-token" } }
    );
    const res = await calendarGet(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.holidays).toEqual([{ date: "2026-11-05", name: "Company holiday" }]);
    expect(json.nextHoliday.date).toBe("2027-01-01");
    expect(json.sessions).toHaveLength(1);
    expect(json.sessions[0]).toMatchObject({
      id: "sess-open-today",
      work_date: "2026-11-30",
      check_out_at: null,
    });
  });
});
