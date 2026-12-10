// @vitest-environment jsdom
import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

import { KpiAttendanceCalendar } from "@/features/kpi/components/kpi-attendance-calendar";
import type { KpiCalendarDay } from "@/features/kpi/compute";

afterEach(() => {
  cleanup();
});

describe("KpiAttendanceCalendar Day States & Blank Pre-Join Rendering", () => {
  it("renders pre-join days blank, distinguishes Present/Half Day/Leave/Weekly off/Holiday/Missing, and keeps future days non-missing", () => {
    const calendarDays: KpiCalendarDay[] = [
      { date: "2026-12-01", weekday: 2, status: "not_employed", label: "Before join date (2026-12-03)", workedMinutes: 0, leaveFraction: 0 },
      { date: "2026-12-02", weekday: 3, status: "not_employed", label: "Before join date (2026-12-03)", workedMinutes: 0, leaveFraction: 0 },
      { date: "2026-12-03", weekday: 4, status: "present", label: "Present", workedMinutes: 480, leaveFraction: 0 },
      { date: "2026-12-04", weekday: 5, status: "half_day", label: "Half Day", workedMinutes: 240, leaveFraction: 0 },
      { date: "2026-12-05", weekday: 6, status: "leave", label: "Approved Leave", workedMinutes: 0, leaveFraction: 1 },
      { date: "2026-12-06", weekday: 0, status: "weekend", label: "Weekend", workedMinutes: 0, leaveFraction: 0 },
      { date: "2026-12-07", weekday: 1, status: "holiday", label: "Holiday", workedMinutes: 0, leaveFraction: 0, holidayName: "Holiday" },
      { date: "2026-12-08", weekday: 2, status: "missing", label: "Missing Check-In", workedMinutes: 0, leaveFraction: 0 },
      { date: "2026-12-09", weekday: 3, status: "future", label: "Upcoming", workedMinutes: 0, leaveFraction: 0 },
    ];

    render(
      <KpiAttendanceCalendar
        calendarDays={calendarDays}
        periodLabel="December 2026"
        actionableMissingDates={["2026-12-08"]}
        pendingCorrectionDates={[]}
        isSelfView={true}
        employeeId="emp-1"
        onInspectAttendanceDays={vi.fn()}
      />
    );

    // Pre-join days must render blank (no button/link, no text/aria-label for 2026-12-01 or 2026-12-02)
    expect(screen.queryByLabelText(/2026-12-01/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/2026-12-02/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Not yet joined/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Before join date/i)).not.toBeInTheDocument();

    // Active states must be present and labeled accurately
    expect(screen.getByLabelText("2026-12-03: Present")).toBeInTheDocument();
    expect(screen.getByLabelText("2026-12-04: Half Day")).toBeInTheDocument();
    expect(screen.getByLabelText("2026-12-05: Approved Leave")).toBeInTheDocument();
    expect(screen.getByLabelText("2026-12-06: Weekend")).toBeInTheDocument();
    expect(screen.getByLabelText("2026-12-07: Holiday")).toBeInTheDocument();
    expect(screen.getByLabelText("2026-12-08: Missing Check-In. Open correction request.")).toBeInTheDocument();
    expect(screen.getByLabelText("2026-12-09: Upcoming")).toBeInTheDocument();

    // Legend counts reflect explicit states and exclude pre-join & future days from Missing
    expect(screen.getByText("Present (1)")).toBeInTheDocument();
    expect(screen.getByText("Half Day (1)")).toBeInTheDocument();
    expect(screen.getByText("Missing (1)")).toBeInTheDocument();
    expect(screen.getByText("Weekly off / Holiday / Leave (3)")).toBeInTheDocument();
  });
});
