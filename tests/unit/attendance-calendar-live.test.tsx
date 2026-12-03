import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/attendance",
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({}),
}));

vi.mock("@/features/requests/hooks/use-regularizations", () => ({
  useSubmitRegularization: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useAppSession: () => ({
    userId: "emp-1",
    organizationId: "org-1",
    userRole: "employee",
    fullName: "Test Employee",
    timezone: "Asia/Kolkata",
    isLoaded: true,
  }),
}));

const activeCheckInIso = "2026-11-30T04:17:00.000Z"; // 09:47 AM IST (2 mins before fake now)

vi.mock("@/features/attendance/context/attendance-context", () => ({
  useOptionalAttendanceContext: () => ({
    data: {
      workDate: "2026-11-30",
      timezone: "Asia/Kolkata",
      targetMinutes: 480,
      shiftStartTime: "09:00:00",
      shiftEndTime: "18:00:00",
      activeSession: {
        id: "sess-live-1",
        employee_id: "emp-1",
        work_date: "2026-11-30",
        check_in_at: activeCheckInIso,
        check_out_at: null,
        source: "web",
        note: null,
      },
      sessions: [],
      daySummary: null,
      weekTotalMinutes: 33,
      streakDays: 1,
    },
    isLoading: false,
    activeSession: {
      id: "sess-live-1",
      employee_id: "emp-1",
      work_date: "2026-11-30",
      check_in_at: activeCheckInIso,
      check_out_at: null,
      source: "web",
      note: null,
    },
    isCheckedIn: true,
    isOnBreak: false,
    activeBreak: null,
    maxBreakMinutes: 60,
    elapsedSeconds: 120,
    formattedTime: "00:02:00",
    refetch: vi.fn(),
  }),
}));

import AttendanceCalendarPage from "@/app/attendance/page";

describe("/attendance Details & SESSION INTERVALS live open session sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-11-30T04:19:00.000Z")); // 09:49 AM IST (2m after check-in)

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          targetEmployee: {
            id: "emp-1",
            full_name: "Test Employee",
            timezone: "Asia/Kolkata",
          },
          days: [{ work_date: "2026-11-30", status: "present", total_minutes: 0, is_late: false, locked: false }],
          sessions: [
            {
              id: "sess-live-1",
              work_date: "2026-11-30",
              check_in_at: activeCheckInIso,
              check_out_at: null,
              source: "web",
              note: null,
            },
          ],
          holidays: [],
          birthdays: [],
          accessibleEmployees: [],
        }),
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("displays open active session in SESSION INTERVALS and non-zero live Logged Duration for 2026-11-30", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AttendanceCalendarPage />
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("Details for 2026-11-30")).toBeTruthy();
      expect(screen.getByText(/In: .* → Active/)).toBeTruthy();
    });

    expect(screen.queryByText("No sessions logged")).toBeNull();
    // Both Logged Duration card and session interval row show 00h 02m instead of 00h 00m
    expect(screen.getAllByText("00h 02m").length).toBeGreaterThanOrEqual(2);
  });
});
