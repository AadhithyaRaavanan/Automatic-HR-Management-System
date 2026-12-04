import { describe, it, expect, vi } from "vitest";
import {
  evaluateLateArrival,
  LateArrivalEventRecord,
  updateLateArrivalHrReview,
} from "@/features/attendance/late-arrival";
import { DEFAULT_ZENXEA_POLICY_CONFIG } from "@/features/leave/policy-config";

function makePriorEvent(
  date: string,
  result: LateArrivalEventRecord["result"] = "grace_used"
): LateArrivalEventRecord {
  return {
    id: `ev-${date}`,
    organization_id: "00000000-0000-0000-0000-000000000001",
    employee_id: "emp-1",
    session_id: `sess-${date}`,
    scheduled_start: "09:00:00",
    scheduled_start_utc: `${date}T03:30:00.000Z`,
    actual_check_in: `${date}T03:38:00.000Z`,
    actual_check_in_local: "09:08:00",
    timezone: "Asia/Kolkata",
    minutes_late: 8,
    local_date: date,
    local_month: date.slice(0, 7),
    occurrence_number: 1,
    grace_occurrence_number: 1,
    monthly_late_count: 1,
    monthly_grace_allowance: 3,
    grace_threshold_minutes: 15,
    result,
    result_label: result === "grace_used" ? "Grace Used" : "HR Review",
    hr_review_status: result === "grace_used" ? "not_required" : "pending",
    hr_review_notes: null,
    hr_reviewed_by: null,
    hr_reviewed_at: null,
    auto_leave_deducted: false,
    created_at: `${date}T03:38:00.000Z`,
  };
}

describe("Zen Xea Late-Arrival & Monthly Grace Rules", () => {
  it("marks check-ins on or before scheduled start as On Time", () => {
    // 08:58 IST = 03:28 UTC
    const res = evaluateLateArrival({
      employeeId: "emp-1",
      checkInAt: new Date("2026-12-01T03:28:00.000Z"),
      shiftStartTime: "09:00:00",
      timezone: "Asia/Kolkata",
      config: DEFAULT_ZENXEA_POLICY_CONFIG,
    });

    expect(res.minutes_late).toBe(0);
    expect(res.result).toBe("on_time");
    expect(res.hr_review_status).toBe("not_required");
    expect(res.auto_leave_deducted).toBe(false);
  });

  it("uses Grace Used for occurrences 1-3 up to 15 min late (inclusive) and HR Review from occurrence 4 onward", () => {
    const occ1 = evaluateLateArrival({
      employeeId: "emp-1",
      checkInAt: new Date("2026-12-01T03:45:00.000Z"), // Exact 09:15:00 IST (15 min late)
      shiftStartTime: "09:00:00",
      timezone: "Asia/Kolkata",
      existingMonthEvents: [],
    });
    expect(occ1.minutes_late).toBe(15);
    expect(occ1.occurrence_number).toBe(1);
    expect(occ1.result).toBe("grace_used");
    expect(occ1.result_label).toBe("Grace Used");

    const priorThree = [
      makePriorEvent("2026-12-01", "grace_used"),
      makePriorEvent("2026-12-02", "grace_used"),
      makePriorEvent("2026-12-03", "grace_used"),
    ];
    const occ4 = evaluateLateArrival({
      employeeId: "emp-1",
      checkInAt: new Date("2026-12-04T03:35:00.000Z"), // 09:05:00 IST (5 min late)
      shiftStartTime: "09:00:00",
      timezone: "Asia/Kolkata",
      existingMonthEvents: priorThree,
    });
    expect(occ4.minutes_late).toBe(5);
    expect(occ4.occurrence_number).toBe(4);
    expect(occ4.result).toBe("hr_review");
    expect(occ4.result_label).toBe("HR Review");
    expect(occ4.hr_review_status).toBe("pending");
    expect(occ4.auto_leave_deducted).toBe(false);
  });

  it("flags Immediate Late-Arrival Exception when more than 15 minutes late (> 15 min)", () => {
    // 09:15:01 IST = 03:45:01 UTC -> strictly > 15 min
    const exc = evaluateLateArrival({
      employeeId: "emp-1",
      checkInAt: new Date("2026-12-05T03:45:01.000Z"),
      shiftStartTime: "09:00:00",
      timezone: "Asia/Kolkata",
      existingMonthEvents: [],
    });

    expect(exc.minutes_late).toBe(16);
    expect(exc.result).toBe("immediate_exception");
    expect(exc.result_label).toBe("Immediate Late-Arrival Exception");
    expect(exc.hr_review_status).toBe("pending");
    expect(exc.auto_leave_deducted).toBe(false);
  });

  it("anchors & resets monthly grace counter strictly in the employee's local calendar month and timezone", () => {
    // Employee in America/Los_Angeles (PST UTC-8).
    // 2026-12-01 01:10 UTC is STILL 2026-11-30 17:10 PST in November!
    const novPrior = [
      makePriorEvent("2026-11-05", "grace_used"),
      makePriorEvent("2026-11-12", "grace_used"),
      makePriorEvent("2026-11-19", "grace_used"),
    ].map((e) => ({ ...e, timezone: "America/Los_Angeles" }));

    const novLateInUtcDec = evaluateLateArrival({
      employeeId: "emp-1",
      checkInAt: new Date("2026-12-01T01:10:00.000Z"), // Nov 30 17:10 PST for a 17:00 PST shift
      shiftStartTime: "17:00:00",
      shiftEndTime: "23:00:00",
      timezone: "America/Los_Angeles",
      existingMonthEvents: novPrior,
    });
    expect(novLateInUtcDec.local_month).toBe("2026-11");
    expect(novLateInUtcDec.occurrence_number).toBe(4);
    expect(novLateInUtcDec.result).toBe("hr_review");

    // Same employee checking in on Dec 1 local time (2026-12-02T01:05:00Z = Dec 1 17:05 PST) resets to occurrence #1!
    const decFreshMonth = evaluateLateArrival({
      employeeId: "emp-1",
      checkInAt: new Date("2026-12-02T01:05:00.000Z"),
      shiftStartTime: "17:00:00",
      shiftEndTime: "23:00:00",
      timezone: "America/Los_Angeles",
      existingMonthEvents: novPrior,
    });
    expect(decFreshMonth.local_month).toBe("2026-12");
    expect(decFreshMonth.occurrence_number).toBe(1);
    expect(decFreshMonth.result).toBe("grace_used");
    expect(decFreshMonth.timezone).toBe("America/Los_Angeles");
  });

  it("persists immutable HR review decisions without mutating original event metadata", async () => {
    const auditPayloads: any[] = [];
    const mockDb = {
      from: vi.fn(() => ({
        insert: vi.fn(async (payload: any) => {
          auditPayloads.push(payload);
          return { error: null };
        }),
      })),
    };

    const res = await updateLateArrivalHrReview({
      db: mockDb,
      organizationId: "00000000-0000-0000-0000-000000000001",
      eventId: "sess-123",
      actorId: "hr-admin-1",
      actorName: "Priya HR",
      hrReviewStatus: "excused",
      hrReviewNotes: "Approved transit delay exception",
    });

    expect(res.ok).toBe(true);
    expect(res.review?.hr_review_status).toBe("excused");
    expect(res.review?.hr_review_notes).toBe("Approved transit delay exception");
    expect(res.review?.hr_reviewed_by).toBe("hr-admin-1");
    expect(res.review?.hr_reviewed_by_name).toBe("Priya HR");
    expect(res.review?.hr_reviewed_at).toBeTruthy();
    expect(auditPayloads).toHaveLength(1);
    expect(auditPayloads[0].action).toBe("ATTENDANCE_LATE_REVIEW_UPDATED");
    // Late-arrival HR review must only write to audit_logs and never deduct EL/CL/SL balances
    expect(mockDb.from).toHaveBeenCalledTimes(1);
    expect(mockDb.from).toHaveBeenCalledWith("audit_logs");
    expect(mockDb.from).not.toHaveBeenCalledWith("leave_balances");
    expect(mockDb.from).not.toHaveBeenCalledWith("leave_requests");
  });
});
