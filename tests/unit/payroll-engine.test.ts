import { describe, it, expect } from "vitest";
import {
  calculateEmployeePayroll,
  resolveExpectedPayoutDate,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine";
import { formatPayrollCalculationFormula } from "@/features/payroll/mock-data";
import { upsertPayrollDraftSnapshot } from "@/features/payroll/persistence";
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
    // Daily rate = 15000 / 25 = 600; 0.5 unpaid day = 300 deduction
    expect(result.divisorDays).toBe(25);
    expect(result.dailyRate).toBe(600);
    expect(result.totalDeductions).toBe(300);
    expect(result.netPay).toBe(14700);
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
    expect(recalc.netPay).toBe(14700);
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
    expect(result.dailyRate).toBe(600);
    expect(result.netPay).toBe(14400);
    // Input balances remained untouched
    expect(balances[0].used).toBe(5);
  });

  it("uses scheduled_working_days divisor (dailyRate = monthlySalary / scheduledWorkingDays) and deducts LOP for unpaid days without exceeding monthly salary", () => {
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: BASE_EMP,
      holidays: [],
    });

    for (const workedCount of [12, 20, 25]) {
      const workedDates = cal.scheduledWorkingDates.slice(0, workedCount);
      const absentDates = cal.scheduledWorkingDates.slice(workedCount);
      const unpaidDays = cal.scheduledWorkingDays - workedCount;
      const expectedNet = 15000 - 600 * unpaidDays;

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
        salaryProfile: { id: "p-25", employee_id: "emp-1", monthly_salary: 15000 },
        attendanceDays,
        regularizations: [],
        leaveRequests: [],
        leaveBalances: [],
        holidays: [],
      });

      expect(res.divisorMode).toBe("scheduled_working_days");
      expect(res.divisorDays).toBe(25);
      expect(res.dailyRate).toBe(600);
      expect(res.actualWorkedDays).toBe(workedCount);
      expect(res.grossPay).toBe(15000);
      expect(res.netPay).toBe(expectedNet);
    }
  });

  it("varies daily rate across months (25 vs 23 scheduled working days) across full attendance, paid leave, excess-leave LOP, mid-month join/exit, and extra deductions", () => {
    // 1. 25-day month (Nov 2026, no holidays) -> 25000 / 25 = 1000/day
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: BASE_EMP,
      holidays: [],
    });
    expect(novCal.scheduledWorkingDays).toBe(25);

    // 23-day month (Nov 2026 with 2 holidays: Nov 7 & Nov 9) -> 23000 / 23 = 1000/day
    const novHolidays = [
      { id: "h1", date: "2026-11-07", name: "Festival Day 1" },
      { id: "h2", date: "2026-11-09", name: "Festival Day 2" },
    ];
    const novHolCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: BASE_EMP,
      holidays: novHolidays,
    });
    expect(novHolCal.scheduledWorkingDays).toBe(23);

    // Full attendance + 1 paid CL + 1 excess unpaid leave + ₹500 extra fixed deduction on 23-day month
    const res23 = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: BASE_EMP,
      salaryProfile: {
        id: "p-23",
        employee_id: "emp-1",
        monthly_salary: 23000,
        fixed_deductions: [{ code: "PT", label: "Professional Tax", amount: 500 }],
      },
      attendanceDays: makePresentAttendance(novHolCal.scheduledWorkingDates.slice(0, 21)),
      leaveRequests: [
        {
          id: "lv-23",
          leave_type_code: "CL",
          start_date: novHolCal.scheduledWorkingDates[21],
          end_date: novHolCal.scheduledWorkingDates[22],
          status: "approved",
        },
      ],
      leaveBalances: [{ id: "lb-23", leave_type_code: "CL", allocated: 1, used: 0 }],
      holidays: novHolidays,
    });
    expect(res23.divisorDays).toBe(23);
    expect(res23.dailyRate).toBe(1000);
    expect(res23.paidLeaveDays).toBe(1);
    expect(res23.unpaidDays).toBe(1);
    expect(res23.grossPay).toBe(23000);
    expect(res23.lopAmount).toBe(1000);
    expect(res23.otherDeductionsTotal).toBe(500);
    expect(res23.totalDeductions).toBe(1500);
    expect(res23.netPay).toBe(21500);

    // Mid-month join & exit on 25-day month (Nov 10..20)
    const joinExitEmp: PayrollEmployeeInput = {
      ...BASE_EMP,
      joined_on: "2026-11-10",
      exit_date: "2026-11-20",
    };
    const jeCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: joinExitEmp,
      holidays: [],
    });
    const resJE = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: joinExitEmp,
      salaryProfile: { id: "p-je", employee_id: "emp-1", monthly_salary: 25000 },
      attendanceDays: makePresentAttendance(jeCal.eligibleWorkingDates),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
    });
    expect(resJE.divisorDays).toBe(25);
    expect(resJE.dailyRate).toBe(1000);
    expect(resJE.grossPay).toBe(jeCal.eligibleWorkingDays * 1000);
    expect(resJE.netPay).toBe(jeCal.eligibleWorkingDays * 1000);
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

  it("7. Open-period cutoff (2026-12 as of 2026-12-15) flags only <= asOfDate missing days and clears completely when resolved", () => {
    const asOfDate = "2026-12-15";
    const decCal = resolvePayrollMonthCalendar({
      monthKey: "2026-12",
      employee: BASE_EMP,
      holidays: [],
      asOfDate,
    });
    const elapsedDates = decCal.eligibleWorkingDates.filter((d) => d <= asOfDate);
    // Leave 2026-12-15 unrecorded while all earlier elapsed days are present
    const earlierDates = elapsedDates.filter((d) => d !== "2026-12-15");

    const withTodayMissing = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: BASE_EMP,
      salaryProfile: BASE_PROFILE,
      attendanceDays: makePresentAttendance(earlierDates),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate,
    });

    const missingDates = withTodayMissing.exceptions
      .filter((e) => e.code === "MISSING_ATTENDANCE")
      .map((e) => e.date);
    expect(missingDates).toEqual(["2026-12-15"]);
    // Future dates (>= 2026-12-16) must never appear as MISSING_ATTENDANCE
    expect(missingDates.some((d) => d > asOfDate)).toBe(false);

    // Completed past month (2026-10) with all scheduled working days present has zero blockers
    const octCal = resolvePayrollMonthCalendar({
      monthKey: "2026-10",
      employee: BASE_EMP,
      holidays: [],
      asOfDate,
    });
    const octResolved = calculateEmployeePayroll({
      monthKey: "2026-10",
      employee: BASE_EMP,
      salaryProfile: BASE_PROFILE,
      attendanceDays: makePresentAttendance(octCal.eligibleWorkingDates),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate,
    });
    expect(octResolved.hasBlockingExceptions).toBe(false);
    expect(octResolved.exceptions.filter((e) => e.code === "MISSING_ATTENDANCE")).toHaveLength(0);
  });

  it("permanently excludes interns from automatic KPI performance bonuses while allowing full-time bonuses and explicit manual overrides", () => {
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: BASE_EMP,
      holidays: [],
      asOfDate: "2026-12-01",
    });
    const attendanceDays = makePresentAttendance(cal.eligibleWorkingDates);

    const kpiPolicy = {
      kpiIncentiveConfig: {
        enabled: true,
        mode: "slab_bonus" as const,
        minScoreThreshold: 75,
        maxIncentiveCap: 5000,
        fixedBonusAmount: 1500,
        percentOfMonthlySalary: 5,
        // Even if "intern" is passed in config, interns must still be excluded
        eligibleCategories: ["full_time", "part_time", "intern"],
        evaluationPeriod: "payroll_month" as const,
        incompleteKpiHandling: "flag_for_review" as const,
        slabs: [
          { minScore: 90, bonusAmount: 3000, percentOfSalary: 10 },
          { minScore: 75, bonusAmount: 1500, percentOfSalary: 5 },
        ],
      },
    };

    // 1. Full-time employee with 95% KPI receives +₹3,000 tier bonus
    const fullTimeRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { ...BASE_EMP, employment_category: "full_time", designation: "Developer" },
      salaryProfile: BASE_PROFILE,
      attendanceDays,
      leaveRequests: [
        // Future post-cutoff LOP leave must not leak into open-period LOP
        {
          id: "lr-future-lop",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-22",
          end_date: "2026-12-22",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        // Cancelled/rejected leave must not affect LOP
        {
          id: "lr-cancelled",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-10",
          end_date: "2026-12-10",
          day_part: "full",
          total_days: 1,
          status: "cancelled",
        },
        // Duplicate LOP leave rows on already-absent 2026-12-09 must deduplicate to 1d total
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
      ],
      leaveBalances: [],
      holidays: [],
      policy: kpiPolicy,
      kpiSnapshot: {
        employeeId: BASE_EMP.id,
        employmentCategory: "full_time",
        evaluationMonthKey: "2026-11",
        periodFrom: "2026-11-01",
        periodTo: "2026-11-30",
        overallScore: 95,
        dataStatus: "complete",
      },
      asOfDate: "2026-12-01",
    });
    expect(fullTimeRes.kpiIncentive?.applied).toBe(true);
    expect(fullTimeRes.kpiIncentive?.incentiveAmount).toBe(3000);
    expect(fullTimeRes.netPay).toBe(18000);

    // 2. Intern (by designation "Tech Intern" even if employment_category is "full_time") gets ₹0 and no KPI_DATA_INCOMPLETE blocker
    const internByDesignationRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { ...BASE_EMP, employment_category: "full_time", designation: "Tech Intern" },
      salaryProfile: { ...BASE_PROFILE, monthly_salary: 5000 },
      attendanceDays,
      leaveRequests: [
        // Future post-cutoff LOP leave must not leak into open-period LOP
        {
          id: "lr-future-lop",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-22",
          end_date: "2026-12-22",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        // Cancelled/rejected leave must not affect LOP
        {
          id: "lr-cancelled",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-10",
          end_date: "2026-12-10",
          day_part: "full",
          total_days: 1,
          status: "cancelled",
        },
        // Duplicate LOP leave rows on already-absent 2026-12-09 must deduplicate to 1d total
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
      ],
      leaveBalances: [],
      holidays: [],
      policy: kpiPolicy,
      kpiSnapshot: {
        employeeId: BASE_EMP.id,
        employmentCategory: "full_time",
        evaluationMonthKey: "2026-11",
        periodFrom: "2026-11-01",
        periodTo: "2026-11-30",
        overallScore: 95,
        dataStatus: "complete",
      },
      asOfDate: "2026-12-01",
    });
    expect(internByDesignationRes.kpiIncentive?.applied).toBe(false);
    expect(internByDesignationRes.kpiIncentive?.incentiveAmount).toBe(0);
    expect(internByDesignationRes.kpiIncentive?.formulaNote).toMatch(/interns are permanently excluded/i);
    expect(internByDesignationRes.netPay).toBe(5000);
    expect(internByDesignationRes.exceptions.some((e) => e.code === "KPI_DATA_INCOMPLETE")).toBe(false);

    // 3. Explicit manual HR/Admin override on an intern is still honored
    const internOverrideRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { ...BASE_EMP, employment_category: "intern", designation: "Tech Intern" },
      salaryProfile: { ...BASE_PROFILE, monthly_salary: 5000 },
      attendanceDays,
      leaveRequests: [
        // Future post-cutoff LOP leave must not leak into open-period LOP
        {
          id: "lr-future-lop",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-22",
          end_date: "2026-12-22",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        // Cancelled/rejected leave must not affect LOP
        {
          id: "lr-cancelled",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-10",
          end_date: "2026-12-10",
          day_part: "full",
          total_days: 1,
          status: "cancelled",
        },
        // Duplicate LOP leave rows on already-absent 2026-12-09 must deduplicate to 1d total
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
      ],
      leaveBalances: [],
      holidays: [],
      policy: kpiPolicy,
      kpiSnapshot: {
        employeeId: BASE_EMP.id,
        employmentCategory: "intern",
        evaluationMonthKey: "2026-11",
        periodFrom: "2026-11-01",
        periodTo: "2026-11-30",
        overallScore: 95,
        dataStatus: "complete",
        manualOverrideAmount: 1000,
        manualOverrideReason: "Special intern project bonus",
      },
      asOfDate: "2026-12-01",
    });
    expect(internOverrideRes.kpiIncentive?.isOverridden).toBe(true);
    expect(internOverrideRes.kpiIncentive?.incentiveAmount).toBe(1000);
    expect(internOverrideRes.netPay).toBe(6000);
  });

  it("prorates KPI tier bonus for 5/25d mid-month joiner, enforces payable-salary % cap, surfaces formula, and blocks silent overwrite of APPROVED runs", async () => {
    // Nov 2026 has 25 scheduled working days; joining on 2026-11-25 leaves 5 working days (25, 26, 27, 28, 30)
    const midJoinEmp: PayrollEmployeeInput = {
      ...BASE_EMP,
      joined_on: "2026-11-25",
      employment_category: "full_time",
      designation: "Associate",
    };
    const cal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: midJoinEmp,
      holidays: [],
      asOfDate: "2026-12-01",
    });
    expect(cal.scheduledWorkingDays).toBe(25);
    expect(cal.eligibleWorkingDays).toBe(5);

    const attendanceDays = makePresentAttendance(cal.eligibleWorkingDates);
    const kpiSnapshot = {
      employeeId: midJoinEmp.id,
      employmentCategory: "full_time",
      evaluationMonthKey: "2026-11",
      periodFrom: "2026-11-01",
      periodTo: "2026-11-30",
      overallScore: 95,
      dataStatus: "complete" as const,
    };

    // 1. 5/25d attendance proration: ₹3,000 tier * (5/25) = ₹600
    const proratedRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: midJoinEmp,
      salaryProfile: { ...BASE_PROFILE, monthly_salary: 5000 },
      attendanceDays,
      leaveRequests: [
        // Future post-cutoff LOP leave must not leak into open-period LOP
        {
          id: "lr-future-lop",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-22",
          end_date: "2026-12-22",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        // Cancelled/rejected leave must not affect LOP
        {
          id: "lr-cancelled",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-10",
          end_date: "2026-12-10",
          day_part: "full",
          total_days: 1,
          status: "cancelled",
        },
        // Duplicate LOP leave rows on already-absent 2026-12-09 must deduplicate to 1d total
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
      ],
      leaveBalances: [],
      holidays: [],
      policy: {
        kpiIncentiveConfig: {
          enabled: true,
          mode: "slab_bonus",
          minScoreThreshold: 75,
          maxIncentiveCap: 5000,
          prorateByAttendance: true,
          maxPercentOfPayableSalary: null,
          evaluationPeriod: "payroll_month",
          incompleteKpiHandling: "flag_for_review",
          slabs: [{ minScore: 90, bonusAmount: 3000 }],
        },
      },
      kpiSnapshot,
      asOfDate: "2026-12-01",
    });

    expect(proratedRes.payableWorkingDays).toBe(5);
    expect(proratedRes.kpiIncentive?.incentiveAmount).toBe(600);
    expect(proratedRes.kpiIncentive?.formulaNote).toContain("Prorated 5/25d (20%)");
    expect(proratedRes.netPay).toBe(1600); // 1000 prorated base + 600 KPI

    const formula = formatPayrollCalculationFormula({
      monthlySalary: 5000,
      divisorMode: proratedRes.divisorMode,
      divisorDays: 25,
      dailyRate: proratedRes.dailyRate,
      payableWorkingDays: proratedRes.payableWorkingDays,
      scheduledWorkingDays: proratedRes.calendar.scheduledWorkingDays,
      eligibleWorkingDays: proratedRes.calendar.eligibleWorkingDays,
      kpiIncentiveAmount: proratedRes.kpiIncentive?.incentiveAmount ?? 0,
      kpiIncentiveNote: proratedRes.kpiIncentive?.formulaNote ?? null,
      netPay: proratedRes.netPay,
    });
    expect(formula).toContain("Prorated 5/25d (20%)");
    expect(formula).toContain("₹600 KPI incentive");

    // 2. With 20% payable salary cap (20% of ₹1,000 = ₹200), KPI bonus is capped at ₹200
    const cappedRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: midJoinEmp,
      salaryProfile: { ...BASE_PROFILE, monthly_salary: 5000 },
      attendanceDays,
      leaveRequests: [
        // Future post-cutoff LOP leave must not leak into open-period LOP
        {
          id: "lr-future-lop",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-22",
          end_date: "2026-12-22",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        // Cancelled/rejected leave must not affect LOP
        {
          id: "lr-cancelled",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-10",
          end_date: "2026-12-10",
          day_part: "full",
          total_days: 1,
          status: "cancelled",
        },
        // Duplicate LOP leave rows on already-absent 2026-12-09 must deduplicate to 1d total
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
      ],
      leaveBalances: [],
      holidays: [],
      policy: {
        kpiIncentiveConfig: {
          enabled: true,
          mode: "slab_bonus",
          minScoreThreshold: 75,
          maxIncentiveCap: 5000,
          prorateByAttendance: true,
          maxPercentOfPayableSalary: 20,
          evaluationPeriod: "payroll_month",
          incompleteKpiHandling: "flag_for_review",
          slabs: [{ minScore: 90, bonusAmount: 3000 }],
        },
      },
      kpiSnapshot,
      asOfDate: "2026-12-01",
    });
    expect(cappedRes.kpiIncentive?.incentiveAmount).toBe(200);
    expect(cappedRes.kpiIncentive?.formulaNote).toContain("capped at 20% of payable salary");
    expect(cappedRes.netPay).toBe(1200);

    // 3. Approved run cannot be silently overwritten — requires explicit revision
    const mockDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({
                      data: { id: "run-approved", run_version: 1, status: "APPROVED" },
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    };
    const upsertBlocked = await upsertPayrollDraftSnapshot({
      db: mockDb,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: proratedRes,
      inputFingerprint: "fp-1",
    });
    expect(upsertBlocked.ok).toBe(false);
    if (!upsertBlocked.ok) {
      expect(upsertBlocked.code).toBe("SNAPSHOT_IMMUTABLE");
    }
  });

  it("does not count an active check-in day on asOfDate as an extra Unpaid LOP day (14 present, 1 absent 2026-12-09, 1 active check-in => 1d LOP)", () => {
    const presentDates = [
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-07",
      "2026-12-08",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
    ];
    const attendanceDays: PayrollAttendanceDayInput[] = [
      ...makePresentAttendance(presentDates),
      { id: "att-abs", work_date: "2026-12-09", status: "absent", total_minutes: 0 },
      {
        id: "att-today",
        work_date: "2026-12-18",
        status: "checked_in",
        total_minutes: 120,
        has_open_session: true,
      },
    ];

    const res = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: {
        ...BASE_EMP,
        full_name: "Riya",
        employment_category: "intern",
        designation: "Tech Intern",
        joined_on: "2026-11-01",
      },
      salaryProfile: { ...BASE_PROFILE, monthly_salary: 5000 },
      attendanceDays,
      leaveRequests: [
        // Future post-cutoff LOP leave must not leak into open-period LOP
        {
          id: "lr-future-lop",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-22",
          end_date: "2026-12-22",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        // Cancelled/rejected leave must not affect LOP
        {
          id: "lr-cancelled",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-10",
          end_date: "2026-12-10",
          day_part: "full",
          total_days: 1,
          status: "cancelled",
        },
        // Duplicate LOP leave rows on already-absent 2026-12-09 must deduplicate to 1d total
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
        {
          id: "lr-dup-abs",
          leave_type_code: "LOP",
          is_paid: false,
          start_date: "2026-12-09",
          end_date: "2026-12-09",
          day_part: "full",
          total_days: 1,
          status: "approved",
        },
      ],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-18",
    });

    expect(res.actualWorkedDays).toBe(14);
    expect(res.unpaidDays).toBe(1);
    expect(res.unresolvedDays).toBe(1);
    expect(res.lopAmount).toBe(185); // 5000 / 27 = 185.19 -> 185
    expect(
      res.dailyReconciliations.filter((d) => d.unpaidFraction > 0).map((d) => d.date)
    ).toEqual(["2026-12-09"]);
    expect(
      res.exceptions.some((e) => e.code === "MISSING_ATTENDANCE" && e.date === "2026-12-18")
    ).toBe(false);
  });
});