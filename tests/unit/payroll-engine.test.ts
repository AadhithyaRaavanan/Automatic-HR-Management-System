import { describe, it, expect } from "vitest";
import {
  calculateEmployeePayroll,
  resolveExpectedPayoutDate,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine";
import type {
  PayrollAttendanceDayInput,
  PayrollEmployeeInput,
  PayrollHolidayInput,
  PayrollLeaveBalanceInput,
  PayrollLeaveRequestInput,
  PayrollSalaryProfileInput,
} from "@/features/payroll/engine";

const BASE_EMP: PayrollEmployeeInput = {
  id: "emp-1",
  full_name: "Aarav Sharma",
  email: "aarav.sharma@zenxea.com",
  joined_on: "2025-01-01",
  status: "active",
  timezone: "Asia/Kolkata",
};

const BASE_PROFILE: PayrollSalaryProfileInput = {
  id: "prof-1",
  employee_id: "emp-1",
  monthly_salary: 15000,
};

function makePresentAttendance(dates: string[]): PayrollAttendanceDayInput[] {
  return dates.map((d, idx) => ({
    id: `att-${idx + 1}`,
    work_date: d,
    status: "present",
    total_minutes: 480,
  }));
}

describe("Phase 2 Payroll Engine (Calendar, Reconciliation, Quotas, Calculator)", () => {
  it("resolves leap years, keeps Saturdays working, and counts Sunday+holiday overlap once", () => {
    const leapCal = resolvePayrollMonthCalendar({
      monthKey: "2024-02",
      employee: BASE_EMP,
      holidays: [],
    });
    expect(leapCal.calendarDays).toBe(29);
    // Feb 2024 has 4 Sundays (4, 11, 18, 25); Saturdays (3, 10, 17, 24) stay working
    expect(leapCal.sundayDates).toEqual(["2024-02-04", "2024-02-11", "2024-02-18", "2024-02-25"]);
    expect(leapCal.scheduledWorkingDays).toBe(25);

    // Nov 2026: Sundays are 1, 8, 15, 22, 29 (5 Sundays).
    // If a holiday falls on Sunday 2026-11-01 AND another on Monday 2026-11-02:
    const holidays: PayrollHolidayInput[] = [
      { id: "h-sun", date: "2026-11-01", name: "Sunday Festival", is_active: true, is_paid: true },
      { id: "h-mon", date: "2026-11-02", name: "Monday Holiday", is_active: true, is_paid: true },
    ];
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: BASE_EMP,
      holidays,
    });
    expect(novCal.calendarDays).toBe(30);
    expect(novCal.sundayDates).toHaveLength(5);
    expect(novCal.holidayDates).toEqual(["2026-11-01", "2026-11-02"]);
    // Union must count 2026-11-01 once -> 5 Sundays + 1 weekday holiday = 6 unique non-working days
    expect(novCal.uniquePaidNonWorkingDates).toHaveLength(6);
    expect(novCal.scheduledWorkingDays).toBe(24);
  });

  it("reconciles half-day + paid leave (1.0 payable) and half-day + unpaid half-day (0.5 unpaid), plus approved regularization", () => {
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: BASE_EMP,
      holidays: [],
    });
    // Nov 2026 has 5 Sundays -> 25 scheduled working days
    expect(cal.scheduledWorkingDays).toBe(25);

    const attendanceDays = makePresentAttendance(cal.scheduledWorkingDates);
    // 2026-11-03: half_day attendance + 0.5 EL approved leave -> 0.5 worked, 0.5 paidLeave, 0 unpaid
    const idx1 = attendanceDays.findIndex((a) => a.work_date === "2026-11-03");
    attendanceDays[idx1] = { id: "att-hd-1", work_date: "2026-11-03", status: "half_day", total_minutes: 240 };

    // 2026-11-04: half_day attendance + no paid leave -> 0.5 worked, 0 paidLeave, 0.5 unpaid
    const idx2 = attendanceDays.findIndex((a) => a.work_date === "2026-11-04");
    attendanceDays[idx2] = { id: "att-hd-2", work_date: "2026-11-04", status: "half_day", total_minutes: 240 };

    // 2026-11-05: raw absent, fixed by approved regularization -> 1.0 worked
    const idx3 = attendanceDays.findIndex((a) => a.work_date === "2026-11-05");
    attendanceDays[idx3] = { id: "att-abs", work_date: "2026-11-05", status: "absent", total_minutes: 0 };

    const leaveRequests: PayrollLeaveRequestInput[] = [
      {
        id: "lr-el-half",
        leave_type_code: "EL",
        is_paid: true,
        start_date: "2026-11-03",
        end_date: "2026-11-03",
        day_part: "first_half",
        status: "approved",
      },
    ];
    const leaveBalances: PayrollLeaveBalanceInput[] = [
      { id: "bal-cl", leave_type_code: "CL", allocated: 6, used: 0 },
      { id: "bal-sl", leave_type_code: "SL", allocated: 6, used: 0 },
      { id: "bal-el", leave_type_code: "EL", allocated: 12, used: 2 },
    ];

    const result = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: BASE_EMP,
      salaryProfile: BASE_PROFILE,
      attendanceDays,
      regularizations: [
        {
          id: "reg-1",
          work_date: "2026-11-05",
          status: "approved",
          resolved_status: "present",
        },
      ],
      leaveRequests,
      leaveBalances,
      holidays: [],
    });

    // 22 full present + 1 regularized full present + 2 half-days (0.5 + 0.5) = 24.0 worked
    expect(result.actualWorkedDays).toBe(24);
    expect(result.paidLeaveDays).toBe(0.5);
    expect(result.unpaidDays).toBe(0.5);
    expect(result.payableWorkingDays).toBe(24.5);
    // Daily rate = 15000 / 24 = 625; 0.5 unpaid day = 312.5 (rounds to 313 deduction)
    expect(result.divisorDays).toBe(24);
    expect(result.dailyRate).toBe(625);
    expect(result.totalDeductions).toBe(313);
    expect(result.netPay).toBe(14688);
    expect(result.hasBlockingExceptions).toBe(false);

    // Recalculating again yields identical balances (no double-consumption)
    const recalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: BASE_EMP,
      salaryProfile: BASE_PROFILE,
      attendanceDays,
      regularizations: [{ id: "reg-1", work_date: "2026-11-05", status: "approved", resolved_status: "present" }],
      leaveRequests,
      leaveBalances,
      holidays: [],
    });
    expect(recalc.netPay).toBe(14688);
    expect(recalc.quotas.find((q) => q.code === "EL")?.redeemedInMonth).toBe(0.5);
    expect(recalc.quotas.find((q) => q.code === "EL")?.remainingAfterMonth).toBe(9.5);
  });

  it("caps CL/SL/EL redemption to available quota, deducts uncovered excess, and never mutates input balances", () => {
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: BASE_EMP,
      holidays: [],
    });
    const attendanceDays = makePresentAttendance(
      cal.scheduledWorkingDates.filter((d) => !["2026-11-03", "2026-11-04", "2026-11-06"].includes(d))
    );
    // Mark those 3 days absent (taken as leaves)
    attendanceDays.push(
      { id: "a1", work_date: "2026-11-03", status: "absent", total_minutes: 0 },
      { id: "a2", work_date: "2026-11-04", status: "absent", total_minutes: 0 },
      { id: "a3", work_date: "2026-11-06", status: "absent", total_minutes: 0 }
    );

    const balances: PayrollLeaveBalanceInput[] = [
      { id: "b-cl", leave_type_code: "CL", allocated: 6, used: 5 }, // only 1 left
      { id: "b-sl", leave_type_code: "SL", allocated: 6, used: 6 }, // 0 left
      { id: "b-el", leave_type_code: "EL", allocated: 12, used: 11 }, // only 1 left
    ];

    const leaves: PayrollLeaveRequestInput[] = [
      { id: "l-cl", leave_type_code: "CL", start_date: "2026-11-03", end_date: "2026-11-04", day_part: "full", status: "approved" }, // 2d requested -> 1 covered, 1 excess
      { id: "l-el", leave_type_code: "EL", start_date: "2026-11-06", end_date: "2026-11-06", day_part: "full", status: "approved" }, // 1d requested -> 1 covered
    ];

    const result = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: BASE_EMP,
      salaryProfile: BASE_PROFILE,
      attendanceDays,
      leaveRequests: leaves,
      leaveBalances: balances,
      holidays: [],
    });

    const clQ = result.quotas.find((q) => q.code === "CL")!;
    const elQ = result.quotas.find((q) => q.code === "EL")!;
    expect(clQ.availableEnteringMonth).toBe(1);
    expect(clQ.redeemedInMonth).toBe(1);
    expect(clQ.uncoveredExcess).toBe(1);
    expect(clQ.remainingAfterMonth).toBe(0);
    expect(elQ.redeemedInMonth).toBe(1);
    expect(elQ.remainingAfterMonth).toBe(0);
    expect(result.paidLeaveDays).toBe(2);
    expect(result.unpaidDays).toBe(1);
    expect(result.dailyRate).toBe(625);
    expect(result.netPay).toBe(14375);
    // Input balances remained untouched
    expect(balances[0].used).toBe(5);
  });

  it("uses 24-day divisor (dailyRate = 15000 / 24 = 625) and deducts LOP for unpaid days without exceeding monthly salary", () => {
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: BASE_EMP,
      holidays: [],
    });

    for (const workedCount of [12, 20, 24]) {
      const workedDates = cal.scheduledWorkingDates.slice(0, workedCount);
      const absentDates = cal.scheduledWorkingDates.slice(workedCount);
      const unpaidDays = cal.scheduledWorkingDays - workedCount;
      const expectedNet = 15000 - 625 * unpaidDays;

      const attendanceDays: PayrollAttendanceDayInput[] = [
        ...makePresentAttendance(workedDates),
        ...absentDates.map((d, i) => ({
          id: `abs-${workedCount}-${i}`,
          work_date: d,
          status: "absent",
          total_minutes: 0,
        })),
      ];
      const res = calculateEmployeePayroll({
        monthKey: "2026-11",
        employee: BASE_EMP,
        salaryProfile: { id: "p-24", employee_id: "emp-1", monthly_salary: 15000 },
        attendanceDays,
        regularizations: [],
        leaveRequests: [],
        leaveBalances: [],
        holidays: [],
      });

      expect(res.divisorMode).toBe("24_days");
      expect(res.divisorDays).toBe(24);
      expect(res.dailyRate).toBe(625);
      expect(res.actualWorkedDays).toBe(workedCount);
      expect(res.grossPay).toBe(15000);
      expect(res.netPay).toBe(expectedNet);
    }
  });

  it("prorates mid-month joiner window and surfaces explicit exceptions with source IDs and dates", () => {
    const midMonthJoinEmp: PayrollEmployeeInput = {
      ...BASE_EMP,
      joined_on: "2026-11-16", // Half of 30-day November (Nov 16..30 = 15 calendar days)
    };
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: midMonthJoinEmp,
      holidays: [],
    });
    expect(cal.eligibleCalendarDates).toHaveLength(15);

    // Provide attendance for all eligible working days EXCEPT 2026-11-18 (missing) and add a pending leave on 2026-11-19
    const eligibleExceptMissing = cal.eligibleWorkingDates.filter((d) => d !== "2026-11-18");
    const attendanceDays = makePresentAttendance(eligibleExceptMissing);

    const res = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: midMonthJoinEmp,
      salaryProfile: null,
      attendanceDays,
      leaveRequests: [
        {
          id: "lr-pend-1",
          leave_type_code: "CL",
          start_date: "2026-11-19",
          end_date: "2026-11-19",
          status: "pending",
        },
      ],
      leaveBalances: [],
      holidays: [],
      policy: { divisorMode: "scheduled_working_days" },
    });

    const codes = res.exceptions.map((e) => e.code);
    expect(codes).toContain("MISSING_SALARY_PROFILE");
    expect(codes).toContain("MISSING_ATTENDANCE");
    expect(codes).toContain("PENDING_LEAVE");
    expect(res.hasBlockingExceptions).toBe(true);
    expect(res.exceptions.find((e) => e.code === "MISSING_ATTENDANCE")?.date).toBe("2026-11-18");
    expect(res.exceptions.find((e) => e.code === "PENDING_LEAVE")?.sourceIds).toContain("lr-pend-1");
  });

  it("computes expected payout dates with Sunday/holiday adjustments and last-working-day mode", () => {
    // Default 7th of following month: Nov 2026 -> Monday Dec 7, 2026
    expect(resolveExpectedPayoutDate({ monthKey: "2026-11" })).toBe("2026-12-07");

    // Target 7th falls on Sunday (2026-06-07 for May 2026) -> next_working_day moves to 2026-06-08
    expect(
      resolveExpectedPayoutDate({
        monthKey: "2026-05",
        payoutDayOfMonth: 7,
        nonWorkingAdjustment: "next_working_day",
      })
    ).toBe("2026-06-08");

    // Same Sunday target with previous_working_day moves back to Saturday 2026-06-06
    expect(
      resolveExpectedPayoutDate({
        monthKey: "2026-05",
        payoutDayOfMonth: 7,
        nonWorkingAdjustment: "previous_working_day",
      })
    ).toBe("2026-06-06");

    // Declared paid holiday on Dec 7 shifts next_working_day payout to Dec 8
    expect(
      resolveExpectedPayoutDate({
        monthKey: "2026-11",
        payoutDayOfMonth: 7,
        holidays: [
          {
            id: "hol-dec-7",
            date: "2026-12-07",
            name: "Special Holiday",
            is_active: true,
            is_paid: true,
          },
        ],
      })
    ).toBe("2026-12-08");

    // Last working day of May 2026 (May 31 is Sunday) -> shifts back to Saturday May 30
    expect(
      resolveExpectedPayoutDate({
        monthKey: "2026-05",
        payoutDayOfMonth: 0,
      })
    ).toBe("2026-05-30");

    // Year boundary December 2026 -> January 7, 2027 (Thursday)
    expect(resolveExpectedPayoutDate({ monthKey: "2026-12", payoutDayOfMonth: 7 })).toBe("2027-01-07");

    // calculateEmployeePayroll embeds expectedPayoutDate & payoutDayOfMonth
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: BASE_EMP,
      holidays: [],
      policy: { divisorMode: "scheduled_working_days" },
    });
    const res = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: BASE_EMP,
      salaryProfile: BASE_PROFILE,
      attendanceDays: makePresentAttendance(cal.eligibleWorkingDates),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      policy: { divisorMode: "scheduled_working_days", payoutDayOfMonth: 7 },
    });
    expect(res.payoutDayOfMonth).toBe(7);
    expect(res.expectedPayoutDate).toBe("2026-12-07");
  });
});