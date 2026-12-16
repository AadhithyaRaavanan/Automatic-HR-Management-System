import { describe, it, expect } from "vitest";
import { resolveAttendanceDayStatus } from "@/features/attendance/attendance-status";

describe("Attendance Present / Half Day / Absent criteria", () => {
  it("marks a 1-minute completed check-in/check-out as absent (below half-day threshold)", () => {
    expect(
      resolveAttendanceDayStatus({
        totalMinutes: 1,
        targetMinutes: 480,
        halfDayMinutes: 240,
        hasOpenSession: false,
        hasAnySession: true,
        existingStatus: "half_day", // even if legacy recalculate_day wrote half_day
      })
    ).toBe("absent");
  });

  it("marks 4h-7h44m (240..464 mins) as half_day under default 15m grace, and 465..479m as present (or half_day with graceMinutes=0)", () => {
    expect(
      resolveAttendanceDayStatus({
        totalMinutes: 240,
        targetMinutes: 480,
        halfDayMinutes: 240,
        hasOpenSession: false,
        hasAnySession: true,
      })
    ).toBe("half_day");

    expect(
      resolveAttendanceDayStatus({
        totalMinutes: 464,
        targetMinutes: 480,
        halfDayMinutes: 240,
        hasOpenSession: false,
        hasAnySession: true,
      })
    ).toBe("half_day");

    expect(
      resolveAttendanceDayStatus({
        totalMinutes: 479,
        targetMinutes: 480,
        halfDayMinutes: 240,
        hasOpenSession: false,
        hasAnySession: true,
      })
    ).toBe("present");

    expect(
      resolveAttendanceDayStatus({
        totalMinutes: 479,
        targetMinutes: 480,
        halfDayMinutes: 240,
        graceMinutes: 0,
        hasOpenSession: false,
        hasAnySession: true,
      })
    ).toBe("half_day");
  });

  it("marks >= targetMinutes (480 mins / 8h) as present", () => {
    expect(
      resolveAttendanceDayStatus({
        totalMinutes: 480,
        targetMinutes: 480,
        halfDayMinutes: 240,
        hasOpenSession: false,
        hasAnySession: true,
      })
    ).toBe("present");
  });

  it("keeps an active open session below half-day threshold as unrecorded until threshold or checkout", () => {
    expect(
      resolveAttendanceDayStatus({
        totalMinutes: 5,
        targetMinutes: 480,
        halfDayMinutes: 240,
        hasOpenSession: true,
        hasAnySession: true,
      })
    ).toBe("unrecorded");
  });

  it("preserves holiday and approved leave statuses", () => {
    expect(
      resolveAttendanceDayStatus({
        totalMinutes: 0,
        isHoliday: true,
      })
    ).toBe("holiday");

    expect(
      resolveAttendanceDayStatus({
        totalMinutes: 0,
        existingStatus: "leave",
      })
    ).toBe("leave");
  });
});
