import type {
  KpiIncentiveConfig,
  PayrollCalendarSummary,
  PayrollEmployeeInput,
  PayrollHolidayInput,
  PayrollPolicyConfig,
} from "./types";

export const DEFAULT_KPI_INCENTIVE_CONFIG: KpiIncentiveConfig = {
  enabled: false,
  mode: "slab_bonus",
  minScoreThreshold: 75,
  maxIncentiveCap: 5000,
  maxPercentOfPayableSalary: null,
  prorateByAttendance: true,
  fixedBonusAmount: 1500,
  percentOfMonthlySalary: 5,
  eligibleCategories: ["full_time", "part_time"],
  evaluationPeriod: "payroll_month",
  incompleteKpiHandling: "flag_for_review",
  slabs: [
    { minScore: 90, bonusAmount: 3000, percentOfSalary: 10 },
    { minScore: 75, bonusAmount: 1500, percentOfSalary: 5 },
  ],
};

export const DEFAULT_PAYROLL_POLICY: PayrollPolicyConfig = {
  policyVersion: "2026.3.0",
  timezone: "Asia/Kolkata",
  weeklyOffDays: [0], // Sundays only; Saturdays remain working days by default
  divisorMode: "scheduled_working_days",
  roundingMode: "nearest_integer",
  payoutDayOfMonth: 7,
  payoutNonWorkingAdjustment: "next_working_day",
  kpiIncentiveConfig: DEFAULT_KPI_INCENTIVE_CONFIG,
};

const MONTH_KEY_REGEX = /^(\d{4})-(\d{2})$/;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function getDaysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

export function formatIsoDate(year: number, month1Based: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month1Based).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Returns 0 (Sunday) .. 6 (Saturday) for a YYYY-MM-DD calendar date in the target timezone.
 */
export function getDayOfWeekInTimezone(isoDate: string, timezone: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  // Noon UTC ensures calendar date never shifts backward/forward across standard global offsets (-11..+14)
  const anchor = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const weekdayShort = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
  }).format(anchor);
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return map[weekdayShort] ?? anchor.getUTCDay();
}

export function parseMonthKey(monthKey: string): { year: number; month: number } | null {
  const match = MONTH_KEY_REGEX.exec(monthKey.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { year, month };
}

export function getTodayIsoInTimezone(
  timezone: string = DEFAULT_PAYROLL_POLICY.timezone,
  referenceDate: Date = new Date()
): string {
  const safeTz = isValidTimezone(timezone) ? timezone : DEFAULT_PAYROLL_POLICY.timezone;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(referenceDate);
}

/**
 * Resolves calendar dates, Sundays/weekly-offs, declared paid holidays,
 * unique paid non-working union (Sunday + Holiday overlap counted once),
 * scheduled working days, and employee active employment window.
 */
export function resolvePayrollMonthCalendar(params: {
  monthKey: string;
  employee: PayrollEmployeeInput;
  holidays: PayrollHolidayInput[];
  policy?: Partial<PayrollPolicyConfig>;
  asOfDate?: string;
}): PayrollCalendarSummary {
  const parsed = parseMonthKey(params.monthKey);
  if (!parsed) {
    throw new Error(`Invalid payroll monthKey: ${params.monthKey}`);
  }

  const effectiveTimezone =
    params.policy?.timezone || params.employee.timezone || DEFAULT_PAYROLL_POLICY.timezone;
  const safeTimezone = isValidTimezone(effectiveTimezone)
    ? effectiveTimezone
    : DEFAULT_PAYROLL_POLICY.timezone;
  const baseWeeklyOffDays =
    params.policy?.weeklyOffDays && params.policy.weeklyOffDays.length > 0
      ? params.policy.weeklyOffDays
      : DEFAULT_PAYROLL_POLICY.weeklyOffDays;
  const empOfficeDays = Array.isArray(params.employee.expected_office_days)
    ? params.employee.expected_office_days.filter(
        (d) => Number.isInteger(d) && d >= 0 && d <= 6
      )
    : null;
  const weeklyOffDays =
    !params.policy?.weeklyOffDays && empOfficeDays && empOfficeDays.length > 0
      ? [0, 1, 2, 3, 4, 5, 6].filter((d) => !empOfficeDays.includes(d))
      : baseWeeklyOffDays;

  const calendarDays = getDaysInMonth(parsed.year, parsed.month);
  const monthStart = formatIsoDate(parsed.year, parsed.month, 1);
  const monthEnd = formatIsoDate(parsed.year, parsed.month, calendarDays);

  const allDates: string[] = [];
  const sundayDates: string[] = [];
  const weeklyOffDates: string[] = [];

  const saturdayRule = params.policy?.saturdayRule;
  let saturdayIndex = 0;

  for (let day = 1; day <= calendarDays; day++) {
    const iso = formatIsoDate(parsed.year, parsed.month, day);
    allDates.push(iso);
    const dow = getDayOfWeekInTimezone(iso, safeTimezone);
    if (dow === 0) sundayDates.push(iso);
    if (dow === 6) saturdayIndex += 1;

    const isConfiguredWeeklyOff = weeklyOffDays.includes(dow);
    const isSaturdayRuleOff =
      dow === 6 &&
      (saturdayRule === "all_off" ||
        (saturdayRule === "second_and_fourth_off" &&
          (saturdayIndex === 2 || saturdayIndex === 4)));

    if (isConfiguredWeeklyOff || isSaturdayRuleOff) {
      weeklyOffDates.push(iso);
    }
  }

  const activePaidHolidays = params.holidays.filter(
    (h) =>
      h.is_active !== false &&
      h.is_paid !== false &&
      ISO_DATE_REGEX.test(h.date) &&
      h.date >= monthStart &&
      h.date <= monthEnd
  );

  const holidayDateSet = new Set<string>();
  const holidaySourceIds: string[] = [];
  for (const h of activePaidHolidays) {
    holidayDateSet.add(h.date);
    holidaySourceIds.push(h.id);
  }
  const holidayDates = Array.from(holidayDateSet).sort();

  // Union of weekly-offs (Sundays) and declared paid holidays so Sunday holidays count once
  const uniqueNonWorkingSet = new Set<string>([...weeklyOffDates, ...holidayDates]);
  const uniquePaidNonWorkingDates = Array.from(uniqueNonWorkingSet).sort();

  const scheduledWorkingDates = allDates.filter((d) => !uniqueNonWorkingSet.has(d));

  // Employee active employment window intersection with [monthStart, monthEnd]
  const joinedOn = ISO_DATE_REGEX.test(params.employee.joined_on || "")
    ? params.employee.joined_on
    : monthStart;
  const exitDate =
    params.employee.exit_date && ISO_DATE_REGEX.test(params.employee.exit_date)
      ? params.employee.exit_date
      : monthEnd;

  // Mid-month proration applies ONLY in the employee's joining month (joined_on inside [monthStart, monthEnd]);
  // all subsequent months evaluate from monthStart (the 1st of the month).
  const isJoiningMonth = joinedOn > monthStart && joinedOn <= monthEnd;
  const eligibleWindowStart = isJoiningMonth
    ? joinedOn
    : joinedOn > monthEnd
    ? joinedOn
    : monthStart;
  const eligibleWindowEnd = exitDate < monthEnd ? exitDate : monthEnd;

  const hasValidWindow =
    eligibleWindowStart <= eligibleWindowEnd &&
    eligibleWindowStart <= monthEnd &&
    eligibleWindowEnd >= monthStart;

  const eligibleCalendarDates = hasValidWindow
    ? allDates.filter((d) => d >= eligibleWindowStart && d <= eligibleWindowEnd)
    : [];
  const eligiblePaidNonWorkingDates = eligibleCalendarDates.filter((d) =>
    uniqueNonWorkingSet.has(d)
  );
  const eligibleWorkingDates = eligibleCalendarDates.filter(
    (d) => !uniqueNonWorkingSet.has(d)
  );

  const todayInOrgTz =
    params.asOfDate && ISO_DATE_REGEX.test(params.asOfDate)
      ? params.asOfDate
      : getTodayIsoInTimezone(safeTimezone);
  const isFuturePeriod = monthStart > todayInOrgTz;
  const isOpenPeriod = !isFuturePeriod && monthEnd >= todayInOrgTz;
  const evaluationWindowEnd = isFuturePeriod
    ? null
    : isOpenPeriod
    ? todayInOrgTz
    : monthEnd;

  return {
    monthKey: params.monthKey,
    timezone: safeTimezone,
    monthStart,
    monthEnd,
    calendarDays,
    allDates,
    sundayDates,
    weeklyOffDates,
    holidayDates,
    uniquePaidNonWorkingDates,
    scheduledWorkingDates,
    scheduledWorkingDays: scheduledWorkingDates.length,
    eligibleWindowStart: hasValidWindow ? eligibleWindowStart : null,
    eligibleWindowEnd: hasValidWindow ? eligibleWindowEnd : null,
    eligibleCalendarDates,
    eligiblePaidNonWorkingDates,
    eligibleWorkingDates,
    eligibleWorkingDays: eligibleWorkingDates.length,
    holidaySourceIds,
    todayInOrgTz,
    asOfDate: todayInOrgTz,
    evaluationWindowEnd,
    isOpenPeriod,
    isFuturePeriod,
  };
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return formatIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/**
 * Computes the expected payout date (YYYY-MM-DD) for a payroll month:
 * - payoutDayOfMonth === 0: last working day of the payroll month
 * - payoutDayOfMonth >= 1: configured day of the following month (default 7th),
 *   adjusted to next/previous working day if it falls on a weekly-off Sunday or declared holiday.
 */
export function resolveExpectedPayoutDate(params: {
  monthKey: string;
  payoutDayOfMonth?: number;
  weeklyOffDays?: number[];
  holidays?: PayrollHolidayInput[];
  timezone?: string;
  nonWorkingAdjustment?: "previous_working_day" | "next_working_day";
}): string {
  const parsed = parseMonthKey(params.monthKey);
  if (!parsed) {
    throw new Error(`Invalid payroll monthKey: ${params.monthKey}`);
  }

  const safeTimezone =
    params.timezone && isValidTimezone(params.timezone)
      ? params.timezone
      : DEFAULT_PAYROLL_POLICY.timezone;
  const weeklyOffDays =
    params.weeklyOffDays && params.weeklyOffDays.length > 0
      ? params.weeklyOffDays
      : DEFAULT_PAYROLL_POLICY.weeklyOffDays;
  const payoutDay =
    typeof params.payoutDayOfMonth === "number" && params.payoutDayOfMonth >= 0
      ? Math.floor(params.payoutDayOfMonth)
      : 7;
  const holidayDates = new Set(
    (params.holidays || [])
      .filter((h) => h.is_active !== false && h.is_paid !== false && ISO_DATE_REGEX.test(h.date))
      .map((h) => h.date)
  );

  let candidate: string;
  let stepDir: number;

  if (payoutDay === 0) {
    const lastDay = getDaysInMonth(parsed.year, parsed.month);
    candidate = formatIsoDate(parsed.year, parsed.month, lastDay);
    stepDir = -1; // Always move backward for "last working day of payroll month"
  } else {
    const nextMonth = parsed.month === 12 ? 1 : parsed.month + 1;
    const nextYear = parsed.month === 12 ? parsed.year + 1 : parsed.year;
    const daysInNext = getDaysInMonth(nextYear, nextMonth);
    const clampedDay = Math.min(payoutDay, daysInNext);
    candidate = formatIsoDate(nextYear, nextMonth, clampedDay);
    stepDir = params.nonWorkingAdjustment === "previous_working_day" ? -1 : 1;
  }

  for (let i = 0; i < 14; i++) {
    const dow = getDayOfWeekInTimezone(candidate, safeTimezone);
    if (!weeklyOffDays.includes(dow) && !holidayDates.has(candidate)) {
      return candidate;
    }
    candidate = shiftIsoDate(candidate, stepDir);
  }

  return candidate;
}
