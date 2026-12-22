import {
  DEFAULT_KPI_INCENTIVE_CONFIG,
  DEFAULT_PAYROLL_POLICY,
  isValidTimezone,
  resolveExpectedPayoutDate,
  resolvePayrollMonthCalendar,
} from "./calendar";
import { reconcilePayrollAttendanceAndLeaves } from "./reconciler";
import { isInternForRetentionCredits } from "./retention-credits";
import type {
  KpiIncentiveConfig,
  PayrollCalculationInput,
  PayrollCalculationResult,
  PayrollException,
  PayrollKpiIncentiveSummary,
  PayrollPolicyConfig,
  PayrollRoundingMode,
} from "./types";

export function applyPayrollRounding(value: number, mode: PayrollRoundingMode): number {
  const safe = Number.isFinite(value) ? value : 0;
  switch (mode) {
    case "half_up_2dp":
      return Math.round((safe + Number.EPSILON) * 100) / 100;
    case "floor_integer":
      return Math.floor(safe);
    case "ceil_integer":
      return Math.ceil(safe);
    case "nearest_integer":
    default:
      return Math.round(safe);
  }
}

/**
 * Pure, deterministic Phase 2 payroll calculation & reconciliation entrypoint.
 * Performs full-precision calculations before applying the configured rounding mode.
 * Does NOT mutate leave balances, attendance logs, or trigger payouts.
 */
export function calculateEmployeePayroll(
  input: PayrollCalculationInput
): PayrollCalculationResult {
  const policy: PayrollPolicyConfig = {
    ...DEFAULT_PAYROLL_POLICY,
    ...input.policy,
  };

  const exceptions: PayrollException[] = [];

  if (
    policy.timezone &&
    !isValidTimezone(policy.timezone)
  ) {
    exceptions.push({
      code: "INVALID_POLICY",
      severity: "blocking",
      message: `Invalid payroll policy timezone: "${policy.timezone}".`,
      sourceIds: [policy.policyVersion],
    });
  }

  if (
    !["24_days", "30_days", "calendar_days", "scheduled_working_days"].includes(policy.divisorMode)
  ) {
    exceptions.push({
      code: "INVALID_POLICY",
      severity: "blocking",
      message: `Unsupported payroll divisor mode: "${policy.divisorMode}".`,
      sourceIds: [policy.policyVersion],
    });
  }

  const holidayDateSet = new Set(
    (input.holidays || []).map((h) => String(h.date || "").slice(0, 10)).filter(Boolean)
  );
  const attendanceHolidayInputs = (input.attendanceDays || [])
    .filter((d) => String(d.status || "").trim().toLowerCase() === "holiday" && d.work_date)
    .filter((d) => !holidayDateSet.has(String(d.work_date).slice(0, 10)))
    .map((d) => {
      const iso = String(d.work_date).slice(0, 10);
      holidayDateSet.add(iso);
      return {
        id: d.id || `att-holiday-${iso}`,
        date: iso,
        name: "Holiday",
        is_active: true,
        is_paid: true,
      };
    });
  const effectiveHolidays = [...(input.holidays || []), ...attendanceHolidayInputs];

  const calendar = resolvePayrollMonthCalendar({
    monthKey: input.monthKey,
    employee: input.employee,
    holidays: effectiveHolidays,
    policy,
    asOfDate: input.asOfDate,
  });

  if (calendar.scheduledWorkingDays === 0) {
    exceptions.push({
      code: "ZERO_SCHEDULED_DAYS",
      severity: "blocking",
      message: `Month ${input.monthKey} has zero scheduled working days under the active holiday/weekly-off policy.`,
      sourceIds: calendar.holidaySourceIds,
    });
  }

  if (calendar.isFuturePeriod) {
    exceptions.push({
      code: "FUTURE_PERIOD_BLOCKED",
      severity: "blocking",
      message: `Month ${input.monthKey} is a future period (as of ${calendar.asOfDate}); future-month payroll cannot be approved or paid.`,
      sourceIds: [input.monthKey],
    });
  }

  const activeSegments = (
    input.salarySegments && input.salarySegments.length > 0
      ? input.salarySegments
      : input.salaryProfile
      ? [input.salaryProfile]
      : []
  ).filter((s) => Number(s.monthly_salary) > 0);

  if (activeSegments.length === 0) {
    exceptions.push({
      code: "MISSING_SALARY_PROFILE",
      severity: "blocking",
      message: `Active salary profile with positive monthly salary is missing for ${input.employee.full_name || "this employee"}.`,
      sourceIds: [input.employee.id],
    });
  }

  const reconciled = reconcilePayrollAttendanceAndLeaves({
    calendar,
    attendanceDays: input.attendanceDays,
    regularizations: input.regularizations,
    leaveRequests: input.leaveRequests,
    leaveBalances: input.leaveBalances,
  });

  exceptions.push(...reconciled.exceptions);

  const primaryProfile = activeSegments[0] || input.salaryProfile;
  const monthlySalary = Math.max(0, Number(primaryProfile?.monthly_salary || 0));

  let divisorDays = 24;
  if (policy.divisorMode === "30_days") {
    divisorDays = 30;
  } else if (policy.divisorMode === "calendar_days") {
    divisorDays = calendar.calendarDays;
  } else if (policy.divisorMode === "scheduled_working_days") {
    divisorDays = calendar.scheduledWorkingDays;
  }
  if (
    (policy.divisorMode === "24_days" || policy.divisorMode === "30_days") &&
    typeof policy.customDivisorDays === "number" &&
    Number.isFinite(policy.customDivisorDays) &&
    policy.customDivisorDays > 0
  ) {
    divisorDays = Math.round(policy.customDivisorDays);
  }

  // Full-precision daily rate & proration math BEFORE rounding
  const dailyRateRaw = divisorDays > 0 ? monthlySalary / divisorDays : 0;

  const calendarRatio =
    calendar.calendarDays > 0
      ? calendar.eligibleCalendarDates.length / calendar.calendarDays
      : 0;
  const eligibleWorkingRatio =
    calendar.scheduledWorkingDays > 0
      ? Math.min(1, calendar.eligibleWorkingDays / calendar.scheduledWorkingDays)
      : 0;
  // If the employee was eligible for every scheduled working day in the month
  // (e.g., joined on Monday Nov 2 when Nov 1 was a Sunday), pay 100% without dropping a non-working day.
  const eligibleRatio =
    calendar.scheduledWorkingDays > 0 &&
    calendar.eligibleWorkingDays >= calendar.scheduledWorkingDays
      ? 1
      : calendarRatio;

  const weeklyOffWorkRule = policy.weeklyOffWorkRule || "exclude_from_payable";
  const extraWeeklyOffDays =
    weeklyOffWorkRule === "count_as_extra_day" ? reconciled.weeklyOffWorkedDays : 0;

  let proratedBaseBeforeUnpaidRaw = 0;
  let unpaidDeductionRaw = 0;
  const payableWorkingDays =
    reconciled.actualWorkedDays + reconciled.paidLeaveDays + extraWeeklyOffDays;

  if (calendar.isFuturePeriod) {
    proratedBaseBeforeUnpaidRaw = 0;
    unpaidDeductionRaw = 0;
  } else if (activeSegments.length > 1 && calendar.eligibleCalendarDates.length > 0) {
    // Mid-month salary revision: validate coverage and compute daily contribution per effective salary segment
    const reconByDate = new Map(reconciled.dailyReconciliations.map((d) => [d.date, d]));
    let uncoveredSegmentDates = 0;
    let overlappingSegmentDates = 0;
    for (const date of calendar.eligibleCalendarDates) {
      const matchingSegments = activeSegments.filter(
        (s) =>
          (!s.effective_from || date >= s.effective_from) &&
          (!s.effective_to || date <= s.effective_to)
      );
      if (matchingSegments.length === 0) uncoveredSegmentDates += 1;
      if (matchingSegments.length > 1) overlappingSegmentDates += 1;
      const seg = matchingSegments[0] || primaryProfile;
      const segSalary = Math.max(0, Number(seg?.monthly_salary || 0));
      const segDaily = divisorDays > 0 ? segSalary / divisorDays : 0;
      const dayRecon = reconByDate.get(date);

      if (policy.divisorMode === "24_days") {
        if (dayRecon?.isScheduledWorkingDay && dayRecon.payableFraction > 0) {
          proratedBaseBeforeUnpaidRaw += segDaily * dayRecon.payableFraction;
        }
      } else if (policy.divisorMode === "scheduled_working_days") {
        if (dayRecon?.isScheduledWorkingDay) {
          proratedBaseBeforeUnpaidRaw += segDaily;
          unpaidDeductionRaw += segDaily * (dayRecon.unpaidFraction || 0);
        }
      } else {
        const calendarShare = calendar.calendarDays > 0 ? segSalary / calendar.calendarDays : 0;
        proratedBaseBeforeUnpaidRaw += calendarShare;
        if (dayRecon?.isScheduledWorkingDay) {
          unpaidDeductionRaw += segDaily * (dayRecon.unpaidFraction || 0);
        }
      }
    }
    if (uncoveredSegmentDates > 0 || overlappingSegmentDates > 0) {
      exceptions.push({
        code: "INVALID_POLICY",
        severity: "warning",
        message: `Salary segment coverage anomaly (${uncoveredSegmentDates} uncovered, ${overlappingSegmentDates} overlapping day(s)).`,
        sourceIds: activeSegments.map((s) => s.id),
      });
    }
    if (extraWeeklyOffDays > 0) {
      proratedBaseBeforeUnpaidRaw += dailyRateRaw * extraWeeklyOffDays;
    }
  } else if (policy.divisorMode === "24_days") {
    // 24-day divisor: dailyRate = monthlySalary / 24;
    // Prorate base by eligible working days when mid-month join/exit applies,
    // and deduct unpaid/LOP days at dailyRateRaw (never exceeding monthlySalary for full eligible attendance).
    const eligibleWorkingRatio =
      calendar.scheduledWorkingDays > 0
        ? Math.min(1, calendar.eligibleWorkingDays / calendar.scheduledWorkingDays)
        : 0;
    proratedBaseBeforeUnpaidRaw =
      monthlySalary * eligibleWorkingRatio + dailyRateRaw * extraWeeklyOffDays;
    unpaidDeductionRaw = dailyRateRaw * reconciled.unpaidDays;
  



  } else if (policy.divisorMode === "scheduled_working_days") {
    const elapsedWorkingDays =
      reconciled.actualWorkedDays +
      reconciled.paidLeaveDays +
      reconciled.unpaidDays +
      reconciled.unresolvedDays;
    const baseWorkingDays = calendar.isOpenPeriod
      ? Math.min(calendar.eligibleWorkingDays, elapsedWorkingDays)
      : calendar.eligibleWorkingDays;
    proratedBaseBeforeUnpaidRaw =
      dailyRateRaw * (baseWorkingDays + extraWeeklyOffDays);
    unpaidDeductionRaw =
      dailyRateRaw * (reconciled.unpaidDays + reconciled.unresolvedDays);
  } else {
    // 30-day or calendar-day divisor: Sundays & declared paid holidays are non-deductible;
    // base is prorated by active employment window and only unpaid days are deducted at dailyRateRaw.
    proratedBaseBeforeUnpaidRaw =
      monthlySalary * eligibleRatio + dailyRateRaw * extraWeeklyOffDays;
    unpaidDeductionRaw = dailyRateRaw * reconciled.unpaidDays;
  }

  const calculatedBaseAfterUnpaidRaw = Math.max(
    0,
    proratedBaseBeforeUnpaidRaw - unpaidDeductionRaw
  );

  // Additional earnings (prorated by active window if earnings.prorate !== false)
  const rawEarnings = (primaryProfile?.earnings || []).map((e) => {
    const rawAmount =
      e.prorate === false ? Number(e.amount || 0) : Number(e.amount || 0) * eligibleRatio;
    return {
      code: e.code,
      label: e.label,
      rawAmount: Math.max(0, rawAmount),
    };
  });

  if (weeklyOffWorkRule === "overtime_1_5x" && reconciled.weeklyOffWorkedDays > 0 && dailyRateRaw > 0) {
    rawEarnings.push({
      code: "WEEKLY_OFF_OT",
      label: `Weekly-Off Overtime (${reconciled.weeklyOffWorkedDays}d @ 1.5x)`,
      rawAmount: dailyRateRaw * 1.5 * reconciled.weeklyOffWorkedDays,
    });
  }

  // Strictly additive, opt-in KPI Performance Incentive (never reduces contractual base pay)
  let kpiIncentiveSummary: PayrollKpiIncentiveSummary | null = null;
  const kpiCfg: KpiIncentiveConfig = {
    ...DEFAULT_KPI_INCENTIVE_CONFIG,
    ...(policy.kpiIncentiveConfig || {}),
  };

  if (kpiCfg.enabled) {
    const snap = input.kpiSnapshot ?? null;
    const empCat = String(
      snap?.employmentCategory || input.employee.employment_category || "full_time"
    )
      .trim()
      .toLowerCase();
    const isIntern = isInternForRetentionCredits({
      employment_category: empCat,
      designation: input.employee.designation,
    });
    const eligibleList = (kpiCfg.eligibleCategories || [])
      .map((c) => String(c || "").trim().toLowerCase())
      .filter((c) => Boolean(c) && c !== "intern");
    const isEligibleCategory =
      !isIntern && (eligibleList.length === 0 || eligibleList.includes(empCat));
    const hasManualOverride =
      typeof snap?.manualOverrideAmount === "number" &&
      Number.isFinite(snap.manualOverrideAmount) &&
      snap.manualOverrideAmount >= 0;
    const rawScore =
      snap && typeof snap.overallScore === "number" && Number.isFinite(snap.overallScore)
        ? snap.overallScore
        : null;
    const dataStatus = snap?.dataStatus || (rawScore !== null ? "complete" : "unavailable");
    const isKpiIncomplete =
      rawScore === null ||
      dataStatus === "partial" ||
      dataStatus === "insufficient" ||
      dataStatus === "unavailable";

    let rawIncentive = 0;
    let formulaNote = "";

    if (hasManualOverride) {
      if (isIntern) {
        rawIncentive = 0;
        formulaNote = "Interns are permanently excluded from KPI performance incentives";
      } else if (
        snap?.manualOverrideActorId &&
        snap.manualOverrideActorId === input.employee.id
      ) {
        rawIncentive = 0;
        formulaNote = "Self-approved KPI manual override is prohibited";
        exceptions.push({
          code: "INVALID_POLICY",
          severity: "blocking",
          message: "Maker-checker separation prohibits approving your own KPI incentive override.",
          sourceIds: [input.employee.id],
        });
      } else {
        rawIncentive = Math.max(0, Number(snap!.manualOverrideAmount));
        formulaNote = `Manual HR/Admin override (${snap?.manualOverrideReason || "approved"})`;
        if (
          typeof kpiCfg.maxIncentiveCap === "number" &&
          Number.isFinite(kpiCfg.maxIncentiveCap) &&
          kpiCfg.maxIncentiveCap >= 0 &&
          rawIncentive > kpiCfg.maxIncentiveCap
        ) {
          rawIncentive = kpiCfg.maxIncentiveCap;
          formulaNote = `${formulaNote} (capped at Rs. ${Math.round(kpiCfg.maxIncentiveCap)})`;
        }
      }
    } else if (isIntern) {
      rawIncentive = 0;
      formulaNote = "Interns are permanently excluded from automatic KPI performance incentives";
    } else if (!isEligibleCategory) {
      formulaNote = `Category "${empCat}" excluded by KPI incentive policy`;
    } else if (isKpiIncomplete) {
      rawIncentive = 0;
      formulaNote = "KPI data incomplete for incentive evaluation";
      if (kpiCfg.incompleteKpiHandling === "flag_for_review") {
        exceptions.push({
          code: "KPI_DATA_INCOMPLETE",
          severity: "blocking",
          message: `KPI score is incomplete (${dataStatus}) for ${snap?.evaluationMonthKey || input.monthKey}; review KPI or enter a manual incentive override.`,
          sourceIds: [input.employee.id],
        });
      }
    } else if (rawScore < Number(kpiCfg.minScoreThreshold || 0)) {
      rawIncentive = 0;
      formulaNote = `KPI ${rawScore}% below ${kpiCfg.minScoreThreshold}% threshold (base salary unaffected)`;
    } else {
      if (kpiCfg.mode === "fixed_bonus") {
        rawIncentive = Math.max(0, Number(kpiCfg.fixedBonusAmount || 0));
        formulaNote = `KPI ${rawScore}% >= ${kpiCfg.minScoreThreshold}% · Fixed bonus`;
      } else if (kpiCfg.mode === "percent_of_salary") {
        const pct = Math.max(0, Number(kpiCfg.percentOfMonthlySalary || 0));
        rawIncentive = (monthlySalary * pct) / 100;
        formulaNote = `KPI ${rawScore}% >= ${kpiCfg.minScoreThreshold}% · ${pct}% of monthly salary`;
      } else {
        const sortedSlabs = [...(kpiCfg.slabs || [])].sort(
          (a, b) => Number(b.minScore || 0) - Number(a.minScore || 0)
        );
        const matchedSlab = sortedSlabs.find(
          (s) => rawScore >= Number(s.minScore || 0)
        );
        if (matchedSlab) {
          if (typeof matchedSlab.bonusAmount === "number" && matchedSlab.bonusAmount > 0) {
            rawIncentive = matchedSlab.bonusAmount;
            formulaNote = `KPI ${rawScore}% (tier >= ${matchedSlab.minScore}%) · Tier bonus`;
          } else if (
            typeof matchedSlab.percentOfSalary === "number" &&
            matchedSlab.percentOfSalary > 0
          ) {
            rawIncentive = (monthlySalary * matchedSlab.percentOfSalary) / 100;
            formulaNote = `KPI ${rawScore}% (tier >= ${matchedSlab.minScore}%) · ${matchedSlab.percentOfSalary}% bonus`;
          }
        }
      }

      if (kpiCfg.prorateByAttendance !== false && rawIncentive > 0) {
        const kpiPayableDays = Math.max(
          0,
          reconciled.actualWorkedDays + reconciled.paidLeaveDays
        );
        const denom = calendar.scheduledWorkingDays > 0 ? calendar.scheduledWorkingDays : 1;
        const paidRatio = Math.min(1, Math.max(0, kpiPayableDays / denom));
        if (paidRatio < 1) {
          rawIncentive = rawIncentive * paidRatio;
          formulaNote = `${formulaNote} · Prorated ${kpiPayableDays}/${denom}d (${Math.round(
            paidRatio * 100
          )}%)`;
        }
      }

      if (
        typeof kpiCfg.maxPercentOfPayableSalary === "number" &&
        Number.isFinite(kpiCfg.maxPercentOfPayableSalary) &&
        kpiCfg.maxPercentOfPayableSalary >= 0
      ) {
        const payableSalaryRaw = Math.max(0, proratedBaseBeforeUnpaidRaw - unpaidDeductionRaw);
        const pctCap = (payableSalaryRaw * kpiCfg.maxPercentOfPayableSalary) / 100;
        if (pctCap < rawIncentive) {
          rawIncentive = pctCap;
          formulaNote = `${formulaNote} (capped at ${kpiCfg.maxPercentOfPayableSalary}% of payable salary)`;
        }
      }

      if (
        typeof kpiCfg.maxIncentiveCap === "number" &&
        Number.isFinite(kpiCfg.maxIncentiveCap) &&
        kpiCfg.maxIncentiveCap >= 0
      ) {
        const capped = Math.min(rawIncentive, kpiCfg.maxIncentiveCap);
        if (capped < rawIncentive) {
          formulaNote = `${formulaNote} (capped at Rs. ${Math.round(kpiCfg.maxIncentiveCap)})`;
        }
        rawIncentive = capped;
      }
    }

    rawIncentive = Math.max(0, rawIncentive);
    const roundedIncentive = applyPayrollRounding(rawIncentive, policy.roundingMode);
    if (rawIncentive > 0) {
      rawEarnings.push({
        code: "KPI_INCENTIVE",
        label: "KPI Performance Incentive",
        rawAmount: rawIncentive,
      });
    }

    kpiIncentiveSummary = {
      enabled: true,
      applied: roundedIncentive > 0,
      incentiveAmount: roundedIncentive,
      scoreUsed: rawScore,
      minScoreThreshold: Number(kpiCfg.minScoreThreshold || 0),
      mode: kpiCfg.mode,
      evaluationMonthKey: snap?.evaluationMonthKey || input.monthKey,
      dataStatus,
      eligibleCategory: empCat,
      isOverridden: hasManualOverride,
      overrideReason: hasManualOverride ? snap?.manualOverrideReason || null : null,
      formulaNote,
    };
  }

  const rawFixedDeductions = (primaryProfile?.fixed_deductions || []).map((d) => ({
    code: d.code,
    label: d.label,
    rawAmount: Math.max(0, Number(d.amount || 0)),
  }));

  const earningsSumRaw = rawEarnings.reduce((sum, e) => sum + e.rawAmount, 0);
  const fixedDeductionsSumRaw = rawFixedDeductions.reduce((sum, d) => sum + d.rawAmount, 0);

  const grossPayRaw = proratedBaseBeforeUnpaidRaw + earningsSumRaw;
  const totalDeductionsRaw = unpaidDeductionRaw + fixedDeductionsSumRaw;
  const netPayRaw = Math.max(0, grossPayRaw - totalDeductionsRaw);

  const proratedBaseSalary = applyPayrollRounding(
    calculatedBaseAfterUnpaidRaw,
    policy.roundingMode
  );
  const dailyRate = applyPayrollRounding(dailyRateRaw, "half_up_2dp");
  const earnings = rawEarnings.map((e) => ({
    code: e.code,
    label: e.label,
    amount: applyPayrollRounding(e.rawAmount, policy.roundingMode),
  }));

  const confirmedLopRaw =
    policy.divisorMode === "scheduled_working_days" && calendar.isOpenPeriod
      ? dailyRateRaw * reconciled.unpaidDays
      : unpaidDeductionRaw;
  const unresolvedDeductionRaw =
    policy.divisorMode === "scheduled_working_days" && calendar.isOpenPeriod
      ? dailyRateRaw * reconciled.unresolvedDays
      : 0;

  const deductions: Array<{ code: string; label: string; amount: number }> = [];
  if (confirmedLopRaw > 0) {
    deductions.push({
      code: "UNPAID_DAYS",
      label: `Unpaid / LOP Days (${reconciled.unpaidDays}d)`,
      amount: applyPayrollRounding(confirmedLopRaw, policy.roundingMode),
    });
  }
  if (unresolvedDeductionRaw > 0) {
    deductions.push({
      code: "UNRESOLVED_DAYS",
      label: `Unresolved / Pending Days (${reconciled.unresolvedDays}d)`,
      amount: applyPayrollRounding(unresolvedDeductionRaw, policy.roundingMode),
    });
  }
  for (const d of rawFixedDeductions) {
    deductions.push({
      code: d.code,
      label: d.label,
      amount: applyPayrollRounding(d.rawAmount, policy.roundingMode),
    });
  }

  const grossPay = applyPayrollRounding(grossPayRaw, policy.roundingMode);
  const lopAmount = applyPayrollRounding(confirmedLopRaw, policy.roundingMode);
  const otherDeductionsTotal = applyPayrollRounding(fixedDeductionsSumRaw, policy.roundingMode);
  const totalDeductions = applyPayrollRounding(totalDeductionsRaw, policy.roundingMode);
  const netPay = applyPayrollRounding(netPayRaw, policy.roundingMode);
  const roundingDelta = Number((netPay - (grossPay - totalDeductions)).toFixed(2));

  const hasBlockingExceptions = exceptions.some((e) => e.severity === "blocking");
  const payoutDayOfMonth =
    typeof policy.payoutDayOfMonth === "number" ? policy.payoutDayOfMonth : 7;
  const expectedPayoutDate = resolveExpectedPayoutDate({
    monthKey: input.monthKey,
    payoutDayOfMonth,
    weeklyOffDays: policy.weeklyOffDays,
    holidays: effectiveHolidays,
    timezone: calendar.timezone,
    nonWorkingAdjustment: policy.payoutNonWorkingAdjustment,
  });

  return {
    employeeId: input.employee.id,
    monthKey: input.monthKey,
    policyVersion: policy.policyVersion,
    divisorMode: policy.divisorMode,
    roundingMode: policy.roundingMode,
    calendar,
    dailyReconciliations: reconciled.dailyReconciliations,
    quotas: reconciled.quotas,
    exceptions,
    hasBlockingExceptions,
    actualWorkedDays: reconciled.actualWorkedDays,
    weeklyOffWorkedDays: reconciled.weeklyOffWorkedDays,
    paidLeaveDays: reconciled.paidLeaveDays,
    unpaidDays: reconciled.unpaidDays,
    unresolvedDays: reconciled.unresolvedDays,
    payableWorkingDays: Number(payableWorkingDays.toFixed(4)),
    divisorDays,
    monthlySalary,
    dailyRate,
    payoutDayOfMonth,
    expectedPayoutDate,
    proratedBaseSalary,
    earnings,
    deductions,
    grossPay,
    lopAmount,
    otherDeductionsTotal,
    totalDeductions,
    roundingDelta,
    netPay,
    ...(kpiIncentiveSummary ? { kpiIncentive: kpiIncentiveSummary } : {}),
    sourceIds: {
      employeeId: input.employee.id,
      salaryProfileId: input.salaryProfile?.id || null,
      holidayIds: calendar.holidaySourceIds,
      leaveRequestIds: reconciled.sourceIds.leaveRequestIds,
      leaveBalanceIds: reconciled.sourceIds.leaveBalanceIds,
      regularizationIds: reconciled.sourceIds.regularizationIds,
    },
  };
}
