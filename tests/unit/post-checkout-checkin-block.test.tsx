import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const mockRequireApprovedUser = vi.fn();
vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: (...args: any[]) => mockRequireApprovedUser(...args),
}));

vi.mock("@/lib/api/idempotency", () => ({
  checkIdempotency: vi.fn().mockResolvedValue(null),
  recordIdempotency: vi.fn().mockResolvedValue(undefined),
}));

const mockToastError = vi.fn();
const mockToastInfo = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    error: (...args: any[]) => mockToastError(...args),
    success: vi.fn(),
    info: (...args: any[]) => mockToastInfo(...args),
  },
}));

const { mockState, mockSupabaseAdmin } = vi.hoisted(() => {
  const state = {
    sessions: [] as Array<{
      id: string;
      organization_id: string;
      employee_id: string;
      work_date: string;
      check_in_at: string;
      check_out_at: string | null;
    }>,
    insertedCount: 0,
  };

  const admin: any = {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: "emp-1", email: "emp@example.com" } },
        error: null,
      })),
    },
    from: vi.fn((table: string) => {
      if (table === "employees") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "emp-1",
                  organization_id: "org-1",
                  shift_start_time: "09:00:00",
                  shift_end_time: "18:00:00",
                  timezone: "Asia/Kolkata",
                },
                error: null,
              }),
            }),
          }),
        };
      }

      if (table === "organization_members") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    shift_start_time: "09:00:00",
                    shift_end_time: "18:00:00",
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "attendance_sessions") {
        return {
          select: () => {
            const filters: Record<string, any> = {};
            let checkOutIsNull: boolean | null = null;

            const chain: any = {
              eq: (col: string, val: any) => {
                filters[col] = val;
                return chain;
              },
              is: (col: string, val: any) => {
                if (col === "check_out_at" && val === null) {
                  checkOutIsNull = true;
                }
                return chain;
              },
              not: (col: string, op: string, val: any) => {
                if (col === "check_out_at" && op === "is" && val === null) {
                  checkOutIsNull = false;
                }
                return chain;
              },
              limit: () => chain,
              maybeSingle: async () => {
                const match = state.sessions.find((s) => {
                  if (filters.employee_id && s.employee_id !== filters.employee_id) return false;
                  if (filters.organization_id && s.organization_id !== filters.organization_id) return false;
                  if (filters.work_date && s.work_date !== filters.work_date) return false;
                  if (checkOutIsNull === true && s.check_out_at !== null) return false;
                  if (checkOutIsNull === false && s.check_out_at === null) return false;
                  return true;
                });
                return { data: match || null, error: null };
              },
            };
            return chain;
          },
          insert: (row: any) => ({
            select: () => ({
              single: async () => {
                state.insertedCount += 1;
                const created = {
                  id: `sess-${state.insertedCount}`,
                  organization_id: row.organization_id,
                  employee_id: row.employee_id,
                  work_date: row.work_date,
                  check_in_at: row.check_in_at,
                  check_out_at: null,
                };
                state.sessions.push(created);
                return { data: created, error: null };
              },
            }),
          }),
        };
      }

      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      };
    }),
  };

  return { mockState: state, mockSupabaseAdmin: admin };
});

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: mockSupabaseAdmin,
  getAdminClient: () => mockSupabaseAdmin,
  isSupabaseAdminConfigured: () => true,
}));

import { POST as checkInPost } from "@/app/api/attendance/check-in/route";
import { HeroCheckInCard } from "@/features/attendance/components/hero-check-in-card";

describe("Post-checkout check-in blocking", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 2026-12-01T06:00:00Z = 11:30 AM Asia/Kolkata (inside 09:00 - 18:00 shift)
    vi.setSystemTime(new Date("2026-12-01T06:00:00.000Z"));
    mockState.sessions = [];
    mockState.insertedCount = 0;
    mockToastError.mockReset();
    mockToastInfo.mockReset();
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "emp-1", email: "emp@example.com" },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("allows initial check-in during shift hours when no session exists for today", async () => {
    const req = new NextRequest("http://localhost:3000/api/attendance/check-in", {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ note: "Morning punch" }),
    });

    const res = await checkInPost(req);
    expect(res.status).toBe(200);
    expect(mockState.insertedCount).toBe(1);
  });

  it("blocks check-in during shift hours once the employee has already checked out for today", async () => {
    mockState.sessions.push({
      id: "sess-completed-1",
      organization_id: "org-1",
      employee_id: "emp-1",
      work_date: "2026-12-01",
      check_in_at: "2026-12-01T03:30:00.000Z",
      check_out_at: "2026-12-01T05:30:00.000Z",
    });

    const req = new NextRequest("http://localhost:3000/api/attendance/check-in", {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ note: "Second punch" }),
    });

    const res = await checkInPost(req);
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("ALREADY_CHECKED_OUT");
    expect(mockState.insertedCount).toBe(0);
  });

  it("still returns ACTIVE_SESSION_EXISTS when an open session exists", async () => {
    mockState.sessions.push({
      id: "sess-open-1",
      organization_id: "org-1",
      employee_id: "emp-1",
      work_date: "2026-12-01",
      check_in_at: "2026-12-01T03:30:00.000Z",
      check_out_at: null,
    });

    const req = new NextRequest("http://localhost:3000/api/attendance/check-in", {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    });

    const res = await checkInPost(req);
    const json = await res.json();

    expect(res.status).toBe(409);
    expect(json.code).toBe("ACTIVE_SESSION_EXISTS");
    expect(mockState.insertedCount).toBe(0);
  });

  it("renders HeroCheckInCard with Check in disabled after checkout even within shift hours", () => {
    const onCheckIn = vi.fn();

    render(
      <HeroCheckInCard
        isCheckedIn={false}
        hasCheckedOutToday={true}
        workDate="2026-12-01"
        shiftStartTime="09:00:00"
        shiftEndTime="18:00:00"
        userTimezone="Asia/Kolkata"
        onCheckIn={onCheckIn}
      />
    );

    const button = screen.getByRole("button", { name: /Checked out for today/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Shift completed for today/i)).toBeTruthy();
    expect(screen.queryByText(/Ready to start your work day\?/i)).toBeNull();
    expect(mockToastInfo).not.toHaveBeenCalled();

    fireEvent.click(button);
    expect(onCheckIn).not.toHaveBeenCalled();
  });

  it("does not trigger shift-start toast while attendance state is still loading", () => {
    render(
      <HeroCheckInCard
        isCheckedIn={false}
        hasCheckedOutToday={false}
        isLoading={true}
        workDate="2026-12-01"
        shiftStartTime="09:00:00"
        shiftEndTime="18:00:00"
        userTimezone="Asia/Kolkata"
      />
    );

    expect(mockToastInfo).not.toHaveBeenCalled();
  });

  it("renders HeroCheckInCard with Check in enabled before checking in during shift hours", () => {
    const onCheckIn = vi.fn();

    render(
      <HeroCheckInCard
        isCheckedIn={false}
        hasCheckedOutToday={false}
        workDate="2026-12-01"
        shiftStartTime="09:00:00"
        shiftEndTime="18:00:00"
        userTimezone="Asia/Kolkata"
        onCheckIn={onCheckIn}
      />
    );

    const button = screen.getByRole("button", { name: /Check in/i });
    expect((button as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(button);
    expect(onCheckIn).toHaveBeenCalledTimes(1);
  });
});
