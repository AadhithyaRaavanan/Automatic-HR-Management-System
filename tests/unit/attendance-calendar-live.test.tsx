import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/attendance",
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    channel: () => ({ on: () => ({ subscribe: () => ({}) }) }),
    removeChannel: vi.fn(),
  }),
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
  it("loads a manager's selected employee in the current workspace and retries a failed read", async () => {
    const employee = { id: "report-2", full_name: "Selected employee", timezone: "Asia/Kolkata" };
    let failSelected = true;
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      expect(options?.headers).toEqual({ "x-organization-id": "org-1" });
      const selected = String(url).includes("employeeId=report-2");
      if (selected && failSelected) {
        return { ok: false, status: 503, json: async () => ({ error: "Attendance unavailable" }) } as Response;
      }
      return { ok: true, json: async () => ({
        callerRole: "manager", accessibleEmployees: [employee],
        targetEmployee: selected ? employee : { id: "emp-1", full_name: "Manager" },
        liveSessions: selected ? [{
          id: "selected-session", work_date: "2026-11-30", check_in_at: activeCheckInIso,
          check_out_at: null, breaks: [{ id: "break-1", type: "lunch_break", status: "active", startTime: activeCheckInIso }],
        }] : [],
      }) } as Response;
    });
    render(<AttendanceCalendarPage />);
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: employee.id } });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Not Checked In")).toBeNull();
    expect(screen.queryByText("Total hours")).toBeNull();
    failSelected = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("On Lunch Break")).toBeTruthy();
    expect(screen.getByText("Lunch Break Started")).toBeTruthy();
    expect(screen.queryByText("Regularize This Day")).toBeNull();
  });

  it("opens an imported holiday in the next year from an empty month", async () => {
    const holiday = { date: "2027-01-01", name: "New Year's Day", region: "IN_TN" };
    vi.mocked(fetch).mockImplementation(async input => {
      const importedYear = String(input).includes("year=2027");
      return { ok: true, json: async () => ({
        holidays: importedYear ? [holiday] : [],
        nextHoliday: importedYear ? null : holiday,
      }) } as Response;
    });
    render(<AttendanceCalendarPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Next New Year's Day/ }));
    expect(await screen.findByText("Details for 2027-01-01")).toBeTruthy();
    expect(screen.getByRole("button", { name: /View New Year's Day/ })).toBeTruthy();
  });

  it("keeps all seven directory employees selectable when the calendar only knows two admins", async () => {
    const employees = Array.from({ length: 7 }, (_, index) => ({
      id: `emp-${index + 1}`, full_name: `Person ${index + 1}`, role: index < 2 ? "admin" : "employee",
    }));
    const directoryRead = vi.fn();
    vi.mocked(fetch).mockImplementation(async (input, options) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/employees") {
        expect(url.searchParams.get("view")).toBe("attendance");
        expect(options?.headers).toEqual({ "x-organization-id": "org-1" });
        directoryRead();
        return { ok: true, json: async () => ({ employees }) } as Response;
      }
      const target = employees.find(e => e.id === url.searchParams.get("employeeId")) || employees[0];
      return { ok: true, json: async () => ({
        callerRole: "admin", accessibleEmployees: employees.slice(0, 2), targetEmployee: target,
      }) } as Response;
    });
    render(<AttendanceCalendarPage />);
    await screen.findByRole("option", { name: "Person 7 (EMPLOYEE)" });
    expect(screen.getAllByRole("option")).toHaveLength(7);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "emp-7" } });
    expect(await screen.findByText("Viewing: Person 7")).toBeTruthy();
    expect(screen.getAllByRole("option")).toHaveLength(7);
    expect(directoryRead).toHaveBeenCalledTimes(1);
  });

  it("renders Absent on past elapsed working days and explicit ABSENT rows, without marking future days Absent", async () => {
    vi.setSystemTime(new Date("2026-11-10T05:00:00.000Z")); // 2026-11-10 IST
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        targetEmployee: {
          id: "emp-1",
          full_name: "Riya Kumari",
          timezone: "Asia/Kolkata",
          joined_on: "2026-11-01",
        },
        serverTodayKey: "2026-11-10",
        days: [
          { work_date: "2026-11-06", status: "ABSENT", total_minutes: 0, is_late: false, locked: false },
          { work_date: "2026-11-07", status: "present", total_minutes: 480, is_late: false, locked: false },
        ],
        sessions: [],
        liveSessions: [],
        holidays: [{ date: "2026-11-05", name: "Org Holiday", region: "IN" }],
        birthdays: [],
        accessibleEmployees: [],
      }),
    } as Response);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AttendanceCalendarPage />
      </QueryClientProvider>
    );

    // Past elapsed working days (Nov 2,3,4,6,9 = 5 days; Nov 1 & 8 are Sunday, Nov 5 is Holiday, Nov 7 is Present)
    await waitFor(() => {
      expect(screen.getAllByText(/^absent$/i)).toHaveLength(5);
    });

    // Clicking a future day (2026-11-12) must not show an Absent status pill
    fireEvent.click(screen.getByRole("button", { name: /^12$/ }));
    await waitFor(() => {
      expect(screen.getByText("Details for 2026-11-12")).toBeTruthy();
    });
    expect(screen.getAllByText(/^absent$/i)).toHaveLength(5);
  });

});
