import { describe, it, expect } from "vitest";
import {
  getEmployeeWorkDate,
  formatDurationMinutes,
  formatTimeInTimezone,
  calculateElapsedSeconds,
  isLateArrival,
  calculateSessionDuration,
} from "@/lib/date/timezone";
import { recordCheckInLateArrival } from "@/features/attendance/late-arrival";
import { resolveAttendanceDayStatus } from "@/features/attendance/attendance-status";

describe("Phase 2: Attendance Engine & Timezone Logic Suite", () => {
  describe("1. Authoritative Timezone Work Date Calculation", () => {
    it("computes correct local work date across midnight crossover", () => {
      // 2026-11-08 at 02:00:00 UTC
      const dateUtc = new Date("2026-11-08T02:00:00Z");

      // In Asia/Kolkata (UTC+5:30), it is 07:30 AM on Nov 8
      const dateIndia = getEmployeeWorkDate("Asia/Kolkata", dateUtc);
      expect(dateIndia).toBe("2026-11-08");

      // In America/New_York (UTC-5:00), it is 09:00 PM on Nov 7
      const dateNewYork = getEmployeeWorkDate("America/New_York", dateUtc);
      expect(dateNewYork).toBe("2026-11-07");

      // In Europe/London (UTC+0), it is 02:00 AM on Nov 8
      const dateLondon = getEmployeeWorkDate("Europe/London", dateUtc);
      expect(dateLondon).toBe("2026-11-08");
    });

    it("formats local time in employee timezone accurately", () => {
      const dateUtc = "2026-11-08T03:30:00Z";
      const formattedIndia = formatTimeInTimezone(dateUtc, "Asia/Kolkata", "hh:mm a");
      expect(formattedIndia).toBe("09:00 AM");

      const formattedUTC = formatTimeInTimezone(dateUtc, "UTC", "hh:mm a");
      expect(formattedUTC).toBe("03:30 AM");
    });
  });

  describe("2. Late Arrival Evaluation with Grace Period", () => {
    it("identifies punch within grace period as on-time", () => {
      // Check in at 09:12 AM in New York (9:00 start + 15 min grace = allowed up to 9:15)
      // 09:12 AM EST is 14:12 UTC
      const checkInIso = "2026-11-07T14:12:00Z";
      const late = isLateArrival(checkInIso, "America/New_York", 9, 0, 15);
      expect(late).toBe(false);
    });

    it("identifies punch after grace period as late arrival", () => {
      // Check in at 09:25 AM in New York
      // 09:25 AM EST is 14:25 UTC
      const checkInIso = "2026-11-07T14:25:00Z";
      const late = isLateArrival(checkInIso, "America/New_York", 9, 0, 15);
      expect(late).toBe(true);
    });
  });

  describe("3. Session Duration & 16-Hour Cap Enforcement", () => {
    it("accurately calculates standard 8-hour shift duration", () => {
      const start = "2026-11-07T09:00:00Z";
      const end = "2026-11-07T17:00:00Z";
      const { durationMinutes, wasCapped } = calculateSessionDuration(start, end, 16);

      expect(durationMinutes).toBe(480);
      expect(wasCapped).toBe(false);
    });

    it("caps anomalous run-away sessions exceeding 16 hours", () => {
      const start = "2026-11-07T09:00:00Z";
      // 22 hours later
      const end = "2026-11-08T07:00:00Z";
      const { durationMinutes, wasCapped } = calculateSessionDuration(start, end, 16);

      expect(durationMinutes).toBe(960); // 16 * 60 = 960 minutes
      expect(wasCapped).toBe(true);
    });
  });

  describe("4. Human-Readable Duration Formatter", () => {
    it("formats 0 minutes as '00h 00m'", () => {
      expect(formatDurationMinutes(0)).toBe("00h 00m");
    });

    it("formats 480 minutes as '08h 00m'", () => {
      expect(formatDurationMinutes(480)).toBe("08h 00m");
    });

    it("formats 135 minutes as '02h 15m'", () => {
      expect(formatDurationMinutes(135)).toBe("02h 15m");
    });
  });

  describe("5. Grace-Period & Post-Leave Punctuality Sync", () => {
    function createAttendanceMockDb() {
      const updates: Array<{ table: string; payload: any }> = [];
      const from = (table: string) => {
        let pendingUpdate: any = null;
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () => chain,
          insert: async () => ({ data: null, error: null }),
          update: (payload: any) => {
            pendingUpdate = payload;
            return chain;
          },
          then: (resolve: any) => {
            if (pendingUpdate) {
              updates.push({ table, payload: pendingUpdate });
              return resolve({ data: null, error: null });
            }
            return resolve({ data: [], error: null });
          },
        };
        return chain;
      };
      return { from, updates };
    }

    it("does NOT set attendance_days.is_late=true for 09:03:26 AM IST check-in within 15m grace period", async () => {
      const db = createAttendanceMockDb();
      // 09:03:26 AM IST = 03:33:26 UTC
      const ev = await recordCheckInLateArrival({
        db,
        employeeId: "emp-1",
        organizationId: "org-1",
        sessionId: "sess-1",
        checkInAt: new Date("2026-12-08T03:33:26Z"),
        shiftStartTime: "09:00:00",
        shiftEndTime: "17:00:00",
        timezone: "Asia/Kolkata",
        config: {
          lateGraceThresholdMinutes: 15,
          lateMonthlyGraceAllowance: 3,
          lateAutoLeaveDeductionEnabled: false,
        },
      });

      expect(ev?.result).toBe("grace_used");
      const dayUpdate = db.updates.find((u) => u.table === "attendance_days");
      expect(dayUpdate?.payload).toEqual({ is_late: false });
      expect(isLateArrival("2026-12-08T03:33:26Z", "Asia/Kolkata", 9, 0, 15)).toBe(false);
    });

    it("sets attendance_days.is_late=true only when check-in exceeds grace period (e.g. 09:20:00 AM IST)", async () => {
      const db = createAttendanceMockDb();
      // 09:20:00 AM IST = 03:50:00 UTC
      const ev = await recordCheckInLateArrival({
        db,
        employeeId: "emp-1",
        organizationId: "org-1",
        sessionId: "sess-2",
        checkInAt: new Date("2026-12-08T03:50:00Z"),
        shiftStartTime: "09:00:00",
        shiftEndTime: "17:00:00",
        timezone: "Asia/Kolkata",
        config: {
          lateGraceThresholdMinutes: 15,
          lateMonthlyGraceAllowance: 3,
          lateAutoLeaveDeductionEnabled: false,
        },
      });

      expect(ev?.result).toBe("immediate_exception");
      const dayUpdate = db.updates.find((u) => u.table === "attendance_days");
      expect(dayUpdate?.payload).toEqual({ is_late: true });
      expect(isLateArrival("2026-12-08T03:50:00Z", "Asia/Kolkata", 9, 0, 15)).toBe(true);
    });
  });

  describe("6. Open-Session & Full-Day Threshold Status Resolution", () => {
    it("does not mark an active open session at 05h 36m (336m) as half_day", () => {
      const status = resolveAttendanceDayStatus({
        totalMinutes: 336,
        targetMinutes: 480,
        halfDayMinutes: 240,
        graceMinutes: 15,
        hasOpenSession: true,
        hasAnySession: true,
      });
      expect(status).toBe("unrecorded");
    });

    it("marks completed 07h 49m (469m) on an 8h (480m) shift with 15m grace as present, and 05h 00m (300m) as half_day", () => {
      expect(
        resolveAttendanceDayStatus({
          totalMinutes: 469,
          targetMinutes: 480,
          halfDayMinutes: 240,
          graceMinutes: 15,
          hasOpenSession: false,
          hasAnySession: true,
        })
      ).toBe("present");

      expect(
        resolveAttendanceDayStatus({
          totalMinutes: 300,
          targetMinutes: 480,
          halfDayMinutes: 240,
          graceMinutes: 15,
          hasOpenSession: false,
          hasAnySession: true,
        })
      ).toBe("half_day");
    });

    it("prioritizes actual present attendance over default weekend status on Saturdays (2026-12-05 vs 2026-12-12)", () => {
      // Worked Saturday 2026-12-05 (08h 00m / 480m) -> Present even if isWeekend is true
      expect(
        resolveAttendanceDayStatus({
          totalMinutes: 480,
          targetMinutes: 480,
          halfDayMinutes: 240,
          graceMinutes: 15,
          hasOpenSession: false,
          hasAnySession: true,
          existingStatus: "present",
          isWeekend: true,
        })
      ).toBe("present");

      // Explicit present row without session minutes -> Present
      expect(
        resolveAttendanceDayStatus({
          totalMinutes: 0,
          hasOpenSession: false,
          hasAnySession: false,
          existingStatus: "present",
          isWeekend: true,
        })
      ).toBe("present");

      // Non-worked Saturday 2026-12-12 with weekend status -> Weekend
      expect(
        resolveAttendanceDayStatus({
          totalMinutes: 0,
          hasOpenSession: false,
          hasAnySession: false,
          existingStatus: "weekend",
          isWeekend: false,
        })
      ).toBe("weekend");
    });

    it("resolves explicit ABSENT and past elapsed unrecorded workdays as absent, while leaving future/today unrecorded", () => {
      // Explicit uppercase ABSENT status
      expect(
        resolveAttendanceDayStatus({
          totalMinutes: 0,
          hasOpenSession: false,
          hasAnySession: false,
          existingStatus: "ABSENT",
          isPastElapsedWorkday: false,
        })
      ).toBe("absent");

      // Past elapsed scheduled working day with no punches, leave, holiday, or weekend
      expect(
        resolveAttendanceDayStatus({
          totalMinutes: 0,
          hasOpenSession: false,
          hasAnySession: false,
          existingStatus: null,
          isHoliday: false,
          isWeekend: false,
          isPastElapsedWorkday: true,
        })
      ).toBe("absent");

      // Future or today unrecorded workday must remain unrecorded
      expect(
        resolveAttendanceDayStatus({
          totalMinutes: 0,
          hasOpenSession: false,
          hasAnySession: false,
          existingStatus: null,
          isHoliday: false,
          isWeekend: false,
          isPastElapsedWorkday: false,
        })
      ).toBe("unrecorded");

      // Past Sunday or holiday remains weekend/holiday even if isPastElapsedWorkday is true
      expect(
        resolveAttendanceDayStatus({
          totalMinutes: 0,
          hasOpenSession: false,
          hasAnySession: false,
          existingStatus: null,
          isHoliday: false,
          isWeekend: true,
          isPastElapsedWorkday: true,
        })
      ).toBe("weekend");
      expect(
        resolveAttendanceDayStatus({
          totalMinutes: 0,
          hasOpenSession: false,
          hasAnySession: false,
          existingStatus: null,
          isHoliday: true,
          isWeekend: false,
          isPastElapsedWorkday: true,
        })
      ).toBe("holiday");
    });
  });
});

