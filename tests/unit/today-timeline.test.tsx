import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("sonner", () => ({
  toast: {
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      getUser: vi.fn().mockResolvedValue({ data: { user: null } }),
    },
  }),
}));

const mockActiveCheckInIso = "2026-11-30T04:16:00.000Z"; // 09:46 AM IST
const mockActiveBreakStartIso = "2026-11-30T05:25:00.000Z"; // 10:55 AM IST

vi.mock("@/features/attendance/hooks/use-attendance-today", () => ({
  useAttendanceToday: () => ({
    data: {
      workDate: "2026-11-30",
      timezone: "Asia/Kolkata",
      targetMinutes: 480,
      shiftStartTime: "09:00:00",
      shiftEndTime: "18:00:00",
      activeSession: {
        id: "sess-running",
        employee_id: "emp-1",
        work_date: "2026-11-30",
        check_in_at: mockActiveCheckInIso,
        check_out_at: null,
        source: "web",
        note: JSON.stringify({
          originalNote: "",
          breaks: [
            {
              id: "brk-active",
              type: "lunch_break",
              startTime: mockActiveBreakStartIso,
              endTime: null,
              durationMinutes: 0,
              status: "active",
            },
          ],
        }),
      },
      sessions: [],
      daySummary: null,
      weekTotalMinutes: 0,
      streakDays: 1,
    },
    isLoading: false,
    refetch: vi.fn(),
  }),
}));

import {
  TodayTimeline,
  buildTodayTimelineEvents,
} from "@/features/attendance/components/today-timeline";
import { HeroCheckInCard } from "@/features/attendance/components/hero-check-in-card";
import { AttendanceProvider } from "@/features/attendance/context/attendance-context";
import { useAttendanceTimer } from "@/features/attendance/hooks/use-attendance-timer";

function TimerProbe() {
  const timer = useAttendanceTimer();
  return (
    <div>
      <span data-testid="timer-running">{String(timer.isRunning)}</span>
      <span data-testid="timer-on-break">{String(timer.isOnBreak)}</span>
      <span data-testid="timer-elapsed">{timer.elapsedSeconds}</span>
    </div>
  );
}

describe("TodayTimeline events and continuous session timer during breaks", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-11-30T05:30:00.000Z")); // 11:00 AM IST
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ maxBreakMinutes: 60, timedOut: false, epoch: Date.now() }),
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("renders Logged in, Short break, Lunch break with exact time ranges, and Logged out separately in Asia/Kolkata", () => {
    const sessions = [
      {
        id: "sess-1",
        check_in_at: "2026-11-30T04:16:00.000Z", // 09:46 AM IST
        check_out_at: "2026-11-30T12:30:00.000Z", // 06:00 PM IST
        note: JSON.stringify({
          originalNote: "",
          breaks: [
            {
              id: "brk-short",
              type: "short_break",
              startTime: "2026-11-30T05:00:00.000Z", // 10:30 AM IST
              endTime: "2026-11-30T05:15:00.000Z", // 10:45 AM IST
              durationMinutes: 15,
              status: "completed",
            },
            {
              id: "brk-lunch",
              type: "lunch_break",
              startTime: "2026-11-30T08:00:00.000Z", // 01:30 PM IST
              endTime: "2026-11-30T09:00:00.000Z", // 02:30 PM IST
              durationMinutes: 60,
              status: "completed",
            },
          ],
        }),
      },
    ];

    const events = buildTodayTimelineEvents(sessions, null, "Asia/Kolkata");
    expect(events.map((e) => e.title)).toEqual([
      "Logged in",
      "Short break",
      "Lunch break",
      "Logged out",
    ]);
    expect(events[0].timeFormatted).toBe("09:46 AM");
    expect(events[1].subtitle).toBe("10:30 AM – 10:45 AM (15m)");
    expect(events[2].subtitle).toBe("01:30 PM – 02:30 PM (60m)");
    expect(events[3].timeFormatted).toBe("06:00 PM");

    render(
      <TodayTimeline
        sessions={sessions}
        activeSession={null}
        timezone="Asia/Kolkata"
      />
    );

    expect(screen.getByText("Logged in")).toBeTruthy();
    expect(screen.getByText("Short break")).toBeTruthy();
    expect(screen.getByText("Lunch break")).toBeTruthy();
    expect(screen.getByText("10:30 AM – 10:45 AM (15m)")).toBeTruthy();
    expect(screen.getByText("01:30 PM – 02:30 PM (60m)")).toBeTruthy();
    expect(screen.getByText("Logged out")).toBeTruthy();
    expect(screen.queryByText(/Session #1/i)).toBeNull();
  });

  it("shows <start> – Active for ongoing break and keeps HeroCheckInCard & session timer running", () => {
    const activeSessions = [
      {
        id: "sess-active",
        check_in_at: mockActiveCheckInIso,
        check_out_at: null,
        note: JSON.stringify({
          originalNote: "",
          breaks: [
            {
              id: "brk-live",
              type: "short_break",
              startTime: mockActiveBreakStartIso, // 10:55 AM IST (5m before fake now)
              endTime: null,
              durationMinutes: 0,
              status: "active",
            },
          ],
        }),
      },
    ];

    render(
      <div>
        <HeroCheckInCard
          isCheckedIn={true}
          isOnBreak={true}
          activeTime="01:14:00"
          workDate="2026-11-30"
          userTimezone="Asia/Kolkata"
        />
        <TodayTimeline
          sessions={activeSessions}
          activeSession={activeSessions[0]}
          timezone="Asia/Kolkata"
        />
      </div>
    );

    expect(screen.getByText("Active session")).toBeTruthy();
    expect(screen.getByText("Session running for 2026-11-30")).toBeTruthy();
    expect(screen.queryByText(/Shift paused/i)).toBeNull();
    expect(screen.queryByText(/Shift timer paused/i)).toBeNull();

    expect(screen.getByText("Short break")).toBeTruthy();
    expect(screen.getAllByText("10:55 AM – Active").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("5m 00s")).toBeTruthy();
  });

  it("continues incrementing session elapsedSeconds while isOnBreak is true", async () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <AttendanceProvider>
          <TimerProbe />
        </AttendanceProvider>
      </QueryClientProvider>
    );

    expect(screen.getByTestId("timer-running").textContent).toBe("true");
    expect(screen.getByTestId("timer-on-break").textContent).toBe("true");
    const initialElapsed = Number(screen.getByTestId("timer-elapsed").textContent);

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });

    const afterElapsed = Number(screen.getByTestId("timer-elapsed").textContent);
    expect(afterElapsed).toBe(initialElapsed + 3);
  });
});
