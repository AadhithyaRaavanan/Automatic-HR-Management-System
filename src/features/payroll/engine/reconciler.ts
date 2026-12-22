import { resolveAttendanceDayStatus } from "@/features/attendance/attendance-status";
import {
  computeLeaveBalanceBreakdown,
  normalizeLeaveCategoryCode,
} from "@/features/leave/zenxea-leave-engine";
import type {
  PayrollAttendanceDayInput,
  PayrollCalendarSummary,
  PayrollDayReconciliation,
  PayrollException,
  PayrollLeaveBalanceInput,
  PayrollLeaveRequestInput,
  PayrollQuotaStatus,
  PayrollRegularizationInput,
} from "./types";

export interface ReconcileAttendanceAndLeavesOutput {
  dailyReconciliations: PayrollDayReconciliation[];
  quotas: PayrollQuotaStatus[];
  exceptions: PayrollException[];
  actualWorkedDays: number;
  weeklyOffWorkedDays: number;
  paidLeaveDays: number;
  unpaidDays: number;
  unresolvedDays: number;
  sourceIds: {
    leaveRequestIds: string[];
    leaveBalanceIds: string[];
    regularizationIds: string[];
  };
}

function getLeaveDayFraction(dayPart?: string): number {
  return dayPart === "first_half" || dayPart === "second_half" ? 0.5 : 1.0;
}

function isApprovedStatus(status?: string | null): boolean {
  return String(status || "").trim().toLowerCase() === "approved";
}

function isPendingStatus(status?: string | null): boolean {
  const s = String(status || "").trim().toLowerCase();
  return s === "pending" || s === "submitted" || s === "under_review";
}

/**
 * Pure date-level reconciler across attendance, approved regularizations,
 * leave requests (CL, SL, EL, LOP), and authoritative leave balances.
 * Never mutates input objects or database ledgers.
 */
export function reconcilePayrollAttendanceAndLeaves(params: {
  calendar: PayrollCalendarSummary;
  attendanceDays: PayrollAttendanceDayInput[];
  regularizations?: PayrollRegularizationInput[];
  leaveRequests: PayrollLeaveRequestInput[];
  leaveBalances: PayrollLeaveBalanceInput[];
}): ReconcileAttendanceAndLeavesOutput {
  const { calendar } = params;
  const exceptions: PayrollException[] = [];

  // Index attendance rows by date and detect duplicate/conflicting attendance records
  const attendanceByDate = new Map<string, PayrollAttendanceDayInput[]>();
  for (const row of params.attendanceDays) {
    const key = String(row.work_date || "").slice(0, 10);
    if (!key) continue;
    const existing = attendanceByDate.get(key) || [];
    existing.push({ ...row, work_date: key });
    attendanceByDate.set(key, existing);
  }

  // Index approved regularizations by date
  const approvedRegByDate = new Map<string, PayrollRegularizationInput[]>();
  const usedRegIds = new Set<string>();
  for (const reg of params.regularizations || []) {
    if (isApprovedStatus(reg.status)) {
      const key = String(reg.work_date || "").slice(0, 10);
      if (!key) continue;
      const list = approvedRegByDate.get(key) || [];
      list.push({ ...reg, work_date: key });
      approvedRegByDate.set(key, list);
    }
  }

  // Build authoritative CL, SL, EL quota tracker (read-only, pure in-memory copy)
  const quotaMap = new Map<"CL" | "SL" | "EL", PayrollQuotaStatus>();
  const usedBalanceIds = new Set<string>();

  for (const code of ["CL", "SL", "EL"] as const) {
    const matchingRow = params.leaveBalances.find(
      (b) => normalizeLeaveCategoryCode(b.leave_type_code) === code
    );
    if (matchingRow?.id) usedBalanceIds.add(matchingRow.id);

    const priorUsed =
      matchingRow?.prior_used_before_month !== undefined
        ? Math.max(0, Number(matchingRow.prior_used_before_month || 0))
        : Math.max(0, Number(matchingRow?.used || 0));

    const breakdown = computeLeaveBalanceBreakdown(
      matchingRow
        ? {
            allocated: matchingRow.allocated,
            carried_forward: matchingRow.carried_forward ?? 0,
            adjusted: matchingRow.adjusted ?? 0,
            used: priorUsed,
          }
        : { allocated: 0, carried_forward: 0, adjusted: 0, used: 0 },
      0
    );

    quotaMap.set(code, {
      code,
      annualEntitled: breakdown.totalEntitled,
      priorUsed,
      availableEnteringMonth: breakdown.availableBeforePending,
      requestedInMonth: 0,
      redeemedInMonth: 0,
      uncoveredExcess: 0,
      remainingAfterMonth: breakdown.availableBeforePending,
      sourceBalanceId: matchingRow?.id,
    });
  }

  const holidayDateSet = new Set(calendar.holidayDates);
  const nonWorkingDateSet = new Set(calendar.uniquePaidNonWorkingDates);
  const eligibleWorkingSet = new Set(calendar.eligibleWorkingDates);
  const eligibleCalendarSet = new Set(calendar.eligibleCalendarDates);

  const usedLeaveIds = new Set<string>();
  const dailyReconciliations: PayrollDayReconciliation[] = [];

  for (const date of calendar.allDates) {
    const isPaidNonWorkingDay = nonWorkingDateSet.has(date);
    const isScheduledWorkingDay = !isPaidNonWorkingDay;
    const isEligibleDay = eligibleCalendarSet.has(date);

    // Non-eligible dates (before joined_on or after exit_date)
    if (!isEligibleDay) {
      dailyReconciliations.push({
        date,
        isScheduledWorkingDay,
        isPaidNonWorkingDay,
        isEligibleDay: false,
        attendanceStatus: "outside_employment_window",
        workedFraction: 0,
        paidLeaveFraction: 0,
        unpaidFraction: 0,
        payableFraction: 0,
        leaveBreakdown: { cl: 0, sl: 0, el: 0, lop: 0 },
        sourceIds: { regularizationIds: [], leaveRequestIds: [], holidayIds: [] },
        notes: ["Outside active employment window"],
      });
      continue;
    }

    // Paid non-working days (Sundays / declared paid holidays, counted once)
    if (!eligibleWorkingSet.has(date)) {
      const isOffAfterCutoff = !calendar.evaluationWindowEnd || date > calendar.evaluationWindowEnd;
      if (isOffAfterCutoff) {
        dailyReconciliations.push({
          date,
          isScheduledWorkingDay: false,
          isPaidNonWorkingDay: true,
          isEligibleDay: true,
          attendanceStatus: holidayDateSet.has(date) ? "holiday" : "weekend",
          workedFraction: 0,
          paidLeaveFraction: 0,
          unpaidFraction: 0,
          unresolvedFraction: 0,
          payableFraction: 0,
          leaveBreakdown: { cl: 0, sl: 0, el: 0, lop: 0 },
          sourceIds: {
            attendanceId: undefined,
            regularizationIds: [],
            leaveRequestIds: [],
            holidayIds: [],
          },
          notes: [
            `Future non-working day (${date}) after ${calendar.asOfDate}; excluded from open-period evaluation.`,
          ],
        });
        continue;
      }

      const attOnOffDay = (attendanceByDate.get(date) || [])[0];
      const regRows = approvedRegByDate.get(date) || [];
      const regIds = regRows.map((r) => r.id);
      regIds.forEach((id) => usedRegIds.add(id));
      const latestApprovedReg = regRows[regRows.length - 1];

      const regStatus = latestApprovedReg
        ? latestApprovedReg.resolved_status ||
          resolveAttendanceDayStatus({
            totalMinutes: latestApprovedReg.requested_minutes ?? 480,
            hasAnySession: true,
            isHoliday: holidayDateSet.has(date),
            isWeekend: !holidayDateSet.has(date),
          })
        : null;

      const offStatus = attOnOffDay
        ? resolveAttendanceDayStatus({
            totalMinutes: attOnOffDay.total_minutes ?? 0,
            existingStatus: attOnOffDay.status,
            hasAnySession: Boolean(attOnOffDay.status && attOnOffDay.status !== "unrecorded"),
            isHoliday: holidayDateSet.has(date),
            isWeekend: !holidayDateSet.has(date),
          })
        : null;

      const workedOnWeeklyOff = Boolean(
        (attOnOffDay &&
          (attOnOffDay.status === "present" ||
            attOnOffDay.status === "half_day" ||
            (attOnOffDay.total_minutes ?? 0) >= 240)) ||
          (latestApprovedReg &&
            (regStatus === "present" ||
              regStatus === "half_day" ||
              (latestApprovedReg.requested_minutes ?? 480) >= 240))
      );

      const workedOnWeeklyOffFraction = !workedOnWeeklyOff
        ? 0
        : latestApprovedReg
        ? regStatus === "half_day"
          ? 0.5
          : 1
        : offStatus === "half_day"
        ? 0.5
        : 1;

      const notes = [
        holidayDateSet.has(date)
          ? "Declared paid holiday (non-deductible)"
          : "Weekly off Sunday (non-deductible)",
      ];
      if (workedOnWeeklyOff) {
        if (latestApprovedReg) {
          notes.push(`Resolved via approved regularization (${latestApprovedReg.id})`);
        }
        notes.push(
          `Attendance logged on non-working day (${date}); excluded from ordinary scheduled working days and flagged for weekly-off/overtime review.`
        );
      }

      dailyReconciliations.push({
        date,
        isScheduledWorkingDay: false,
        isPaidNonWorkingDay: true,
        isEligibleDay: true,
        attendanceStatus: workedOnWeeklyOff
          ? "weekly_off_worked"
          : holidayDateSet.has(date)
          ? "holiday"
          : offStatus || "weekend",
        workedFraction: workedOnWeeklyOffFraction,
        paidLeaveFraction: 0,
        unpaidFraction: 0,
        payableFraction: 1,
        leaveBreakdown: { cl: 0, sl: 0, el: 0, lop: 0 },
        sourceIds: {
          attendanceId: attOnOffDay?.id,
          regularizationIds: regIds,
          leaveRequestIds: [],
          holidayIds: [],
        },
        notes,
      });
      continue;
    }

    // Eligible scheduled working day
    const isAfterCutoff = !calendar.evaluationWindowEnd || date > calendar.evaluationWindowEnd;
    if (isAfterCutoff) {
      dailyReconciliations.push({
        date,
        isScheduledWorkingDay: true,
        isPaidNonWorkingDay: false,
        isEligibleDay: true,
        attendanceStatus: "unrecorded",
        workedFraction: 0,
        paidLeaveFraction: 0,
        unpaidFraction: 0,
        unresolvedFraction: 0,
        payableFraction: 0,
        leaveBreakdown: { cl: 0, sl: 0, el: 0, lop: 0 },
        sourceIds: {
          attendanceId: undefined,
          regularizationIds: [],
          leaveRequestIds: [],
          holidayIds: [],
        },
        notes: [
          `Future scheduled working day (${date}) after ${calendar.asOfDate}; excluded from open-period evaluation.`,
        ],
      });
      continue;
    }

    const notes: string[] = [];
    const attRows = attendanceByDate.get(date) || [];
    const regRows = approvedRegByDate.get(date) || [];
    const regIds = regRows.map((r) => r.id);
    regIds.forEach((id) => usedRegIds.add(id));

    if (attRows.length > 1) {
      exceptions.push({
        code: "CONFLICTING_ATTENDANCE",
        severity: "blocking",
        date,
        message: `Multiple attendance records found on ${date}.`,
        sourceIds: attRows.map((a) => a.id || date),
      });
    }

    const primaryAtt = attRows[0];
    const latestApprovedReg = regRows[regRows.length - 1];

    // Resolve attendance status (approved regularization overrides raw attendance if present)
    let attendanceStatus: string;
    const isCheckedInToday = Boolean(
      !latestApprovedReg &&
        primaryAtt &&
        calendar.isOpenPeriod &&
        date === calendar.asOfDate &&
        (primaryAtt.has_open_session ||
          ["checked_in", "in_progress", "active"].includes(
            String(primaryAtt.status || "").trim().toLowerCase()
          ))
    );
    if (latestApprovedReg) {
      attendanceStatus =
        latestApprovedReg.resolved_status ||
        resolveAttendanceDayStatus({
          totalMinutes: latestApprovedReg.requested_minutes ?? 480,
          hasAnySession: true,
        });
      notes.push(`Resolved via approved regularization (${latestApprovedReg.id})`);
    } else if (primaryAtt) {
      attendanceStatus = resolveAttendanceDayStatus({
        totalMinutes: primaryAtt.total_minutes ?? 0,
        existingStatus: primaryAtt.status,
        hasOpenSession: isCheckedInToday,
        hasAnySession: Boolean(primaryAtt.status && primaryAtt.status !== "unrecorded"),
      });
    } else {
      attendanceStatus = "unrecorded";
    }

    if (attendanceStatus === "holiday" || attendanceStatus === "weekend") {
      dailyReconciliations.push({
        date,
        isScheduledWorkingDay: false,
        isPaidNonWorkingDay: true,
        isEligibleDay: true,
        attendanceStatus,
        workedFraction: 0,
        paidLeaveFraction: 0,
        unpaidFraction: 0,
        unresolvedFraction: 0,
        payableFraction: 1,
        leaveBreakdown: { cl: 0, sl: 0, el: 0, lop: 0 },
        sourceIds: {
          attendanceId: primaryAtt?.id,
          regularizationIds: regIds,
          leaveRequestIds: [],
          holidayIds: [],
        },
        notes: [
          attendanceStatus === "holiday"
            ? "Declared holiday from attendance record (excluded from scheduled working days / LOP)"
            : "Weekend from attendance record (excluded from scheduled working days / LOP)",
        ],
      });
      continue;
    }

    let rawWorked = 0;
    if (attendanceStatus === "present") rawWorked = 1.0;
    else if (attendanceStatus === "half_day") rawWorked = 0.5;

    // Collect overlapping leave requests for this working date (deduplicated by id)
    const seenOverlapIds = new Set<string>();
    const overlappingLeaves = params.leaveRequests.filter((lr) => {
      const overlaps =
        String(lr.start_date || "").slice(0, 10) <= date &&
        String(lr.end_date || "").slice(0, 10) >= date;
      if (!overlaps) return false;
      if (lr.id) {
        if (seenOverlapIds.has(lr.id)) return false;
        seenOverlapIds.add(lr.id);
      }
      return true;
    });
    const pendingLeaves = overlappingLeaves.filter((lr) => isPendingStatus(lr.status));
    const approvedLeaves = overlappingLeaves.filter((lr) => isApprovedStatus(lr.status));

    for (const pending of pendingLeaves) {
      usedLeaveIds.add(pending.id);
      exceptions.push({
        code: "PENDING_LEAVE",
        severity: "blocking",
        date,
        message: `Pending ${normalizeLeaveCategoryCode(pending.leave_type_code)} leave request overlaps ${date}.`,
        sourceIds: [pending.id],
      });
    }

    let requestedApprovedLeaveFraction = 0;
    const leaveRequestIds: string[] = [];
    for (const lr of approvedLeaves) {
      usedLeaveIds.add(lr.id);
      leaveRequestIds.push(lr.id);
      requestedApprovedLeaveFraction += getLeaveDayFraction(lr.day_part);
    }

    if (requestedApprovedLeaveFraction > 1.0) {
      exceptions.push({
        code: "CONFLICTING_LEAVE",
        severity: "blocking",
        date,
        message: `Overlapping approved leave requests exceed 1.0 day on ${date}.`,
        sourceIds: leaveRequestIds,
      });
    }

    if (rawWorked >= 1.0 && requestedApprovedLeaveFraction >= 1.0) {
      exceptions.push({
        code: "CONFLICTING_ATTENDANCE",
        severity: "blocking",
        date,
        message: `Full-day present attendance conflicts with full-day approved leave on ${date}.`,
        sourceIds: [
          ...(primaryAtt?.id ? [primaryAtt.id] : []),
          ...leaveRequestIds,
        ],
      });
    }

    // Reconcile non-overlapping day fractions:
    // Available day capacity after worked hours is (1 - rawWorked)
    let remainingDayCapacity = Math.max(0, 1 - rawWorked);
    let paidLeaveFraction = 0;
    let unpaidLeaveFraction = 0;
    const leaveBreakdown = { cl: 0, sl: 0, el: 0, lop: 0 };

    for (const lr of approvedLeaves) {
      const reqFrac = Math.min(remainingDayCapacity, getLeaveDayFraction(lr.day_part));
      if (reqFrac <= 0) continue;

      const normalizedCode = normalizeLeaveCategoryCode(lr.leave_type_code);
      const isPaidCategory =
        lr.is_paid !== false &&
        (normalizedCode === "CL" || normalizedCode === "SL" || normalizedCode === "EL");

      if (isPaidCategory) {
        const q = quotaMap.get(normalizedCode as "CL" | "SL" | "EL")!;
        q.requestedInMonth = Number((q.requestedInMonth + reqFrac).toFixed(2));
        const available = Math.max(0, q.availableEnteringMonth - q.redeemedInMonth);
        const covered = Math.min(reqFrac, available);
        const excess = Math.max(0, reqFrac - covered);

        q.redeemedInMonth = Number((q.redeemedInMonth + covered).toFixed(2));
        q.uncoveredExcess = Number((q.uncoveredExcess + excess).toFixed(2));
        q.remainingAfterMonth = Number(
          Math.max(0, q.availableEnteringMonth - q.redeemedInMonth).toFixed(2)
        );

        paidLeaveFraction += covered;
        unpaidLeaveFraction += excess;

        if (normalizedCode === "CL") leaveBreakdown.cl += covered;
        else if (normalizedCode === "SL") leaveBreakdown.sl += covered;
        else if (normalizedCode === "EL") leaveBreakdown.el += covered;
        leaveBreakdown.lop += excess;
      } else {
        unpaidLeaveFraction += reqFrac;
        leaveBreakdown.lop += reqFrac;
      }

      remainingDayCapacity = Math.max(0, remainingDayCapacity - reqFrac);
    }

    const isActiveCheckInPending = isCheckedInToday && attendanceStatus === "unrecorded";
    const isUnresolvedMissing =
      !isActiveCheckInPending && attendanceStatus === "unrecorded" && approvedLeaves.length === 0;

    // Check missing attendance when day isn't covered by approved leave
    if (isUnresolvedMissing) {
      exceptions.push({
        code: "MISSING_ATTENDANCE",
        severity: "blocking",
        date,
        message: `Missing attendance record on scheduled working day ${date}.`,
        sourceIds: [date],
      });
    }
    if (isActiveCheckInPending) {
      notes.push(`Active check-in in progress today (${date}); excluded from Unpaid LOP until checkout.`);
    }

    // Separate unlogged/missing or active in-progress days (Unresolved) from confirmed Unpaid/LOP days.
    const unresolvedFraction =
      isUnresolvedMissing || isActiveCheckInPending
        ? Number(Math.max(0, 1 - rawWorked - paidLeaveFraction - unpaidLeaveFraction).toFixed(4))
        : 0;
    const uncoveredRemainder =
      isUnresolvedMissing || isActiveCheckInPending
        ? 0
        : Math.max(0, 1 - rawWorked - paidLeaveFraction - unpaidLeaveFraction);
    const unpaidFraction = Number((unpaidLeaveFraction + uncoveredRemainder).toFixed(4));
    const workedFraction = Number(rawWorked.toFixed(4));
    const roundedPaidLeave = Number(paidLeaveFraction.toFixed(4));
    const payableFraction = Number(
      Math.min(1, workedFraction + roundedPaidLeave).toFixed(4)
    );

    dailyReconciliations.push({
      date,
      isScheduledWorkingDay: true,
      isPaidNonWorkingDay: false,
      isEligibleDay: true,
      attendanceStatus,
      workedFraction,
      paidLeaveFraction: roundedPaidLeave,
      unpaidFraction,
      unresolvedFraction,
      payableFraction,
      leaveBreakdown,
      sourceIds: {
        attendanceId: primaryAtt?.id,
        regularizationIds: regIds,
        leaveRequestIds,
        holidayIds: [],
      },
      notes,
    });
  }

  let actualWorkedDays = 0;
  let weeklyOffWorkedDays = 0;
  let paidLeaveDays = 0;
  let unpaidDays = 0;
  let unresolvedDays = 0;

  for (const day of dailyReconciliations) {
    if (day.isEligibleDay && day.isScheduledWorkingDay) {
      actualWorkedDays += day.workedFraction;
      paidLeaveDays += day.paidLeaveFraction;
      unpaidDays += day.unpaidFraction;
      unresolvedDays += day.unresolvedFraction || 0;
    } else if (day.isEligibleDay && day.attendanceStatus === "weekly_off_worked") {
      weeklyOffWorkedDays += day.workedFraction > 0 ? day.workedFraction : 1;
    }
  }

  return {
    dailyReconciliations,
    quotas: Array.from(quotaMap.values()),
    exceptions,
    actualWorkedDays: Number(actualWorkedDays.toFixed(4)),
    weeklyOffWorkedDays: Number(weeklyOffWorkedDays.toFixed(4)),
    paidLeaveDays: Number(paidLeaveDays.toFixed(4)),
    unpaidDays: Number(unpaidDays.toFixed(4)),
    unresolvedDays: Number(unresolvedDays.toFixed(4)),
    sourceIds: {
      leaveRequestIds: Array.from(usedLeaveIds),
      leaveBalanceIds: Array.from(usedBalanceIds),
      regularizationIds: Array.from(usedRegIds),
    },
  };
}
