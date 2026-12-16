import {
  DEFAULT_ZENXEA_POLICY_CONFIG,
  ZenXeaPolicyConfig,
} from "./policy-config";
import {
  CanonicalLeaveCategory,
  LeaveBalanceBreakdown,
  LeaveBalanceNumbers,
  computeLeaveBalanceBreakdown,
  normalizeLeaveCategoryCode,
} from "./leave-ledger";

export {
  LEAVE_LEDGER_ACTION,
  computeLeaveBalanceBreakdown,
  deriveLeaveLedgerFromState,
  extractUnpaidLeaveUsage,
  formatShortDateRange,
  getBalance,
  groupOperations,
  isUnpaidLeaveCategory,
  listLeaveLedgerEntries,
  normalizeLeaveCategoryCode,
  normalizeLedgerEntryType,
  normalizeLedgerRecordsForView,
  postAdjustment,
  postCredit,
  postDebit,
  postReversal,
  recomputeLedgerRunningBalances,
  recordLeaveLedgerEntry,
  sanitizeLedgerReasonText,
  summarizeLedgerByType,
  type CanonicalLeaveCategory,
  type CanonicalLedgerEventType,
  type LeaveBalanceBreakdown,
  type LeaveBalanceNumbers,
  type LeaveLedgerEntryInput,
  type LeaveLedgerOperationGroup,
  type LeaveLedgerRecord,
  type LeaveLedgerStatementSummary,
  type RawLedgerInputRow,
  type UnpaidLeaveUsageSummary,
} from "./leave-ledger";

export interface PolicyFlag {
  code: string;
  severity: "info" | "warning" | "error";
  message: string;
}

export interface LeaveApplicationEvaluation {
  categoryCode: string;
  deductibleDays: number;
  calendarDays: number;
  excludedWeeklyOffDays: number;
  excludedHolidayDays: number;
  isRetrospective: boolean;
  exceedsAvailableBalance: boolean;
  availableBalance: number;
  eligibleForElAccrualOrUse: boolean;
  monthsOfContinuousService: number | null;
  advanceNoticeDays: number;
  longBreaksUsedInYear: number;
  longBreaksAfterThisRequest: number;
  flags: PolicyFlag[];
  blockingErrors: string[];
  allowed: boolean;
}

/**
 * Counts working/deductible days under confirmed Zen Xea rules:
 * - EL, CL, and SL ALL exclude Sundays (or configured weeklyOffDays) and declared public holidays.
 * - Only actual working days count toward leave deduction.
 */
export function countPolicyLeaveDays(params: {
  startDate: string;
  endDate: string;
  dayPart?: "full" | "first_half" | "second_half";
  categoryCode: string;
  holidays?: Array<{ date: string }>;
  config?: ZenXeaPolicyConfig;
}): {
  deductibleDays: number;
  calendarDays: number;
  excludedWeeklyOffDays: number;
  excludedHolidayDays: number;
} {
  const {
    startDate,
    endDate,
    dayPart = "full",
    categoryCode,
    holidays = [],
    config = DEFAULT_ZENXEA_POLICY_CONFIG,
  } = params;

  if (!startDate || !endDate || startDate > endDate) {
    return {
      deductibleDays: 0,
      calendarDays: 0,
      excludedWeeklyOffDays: 0,
      excludedHolidayDays: 0,
    };
  }

  const normalizedCat = normalizeLeaveCategoryCode(categoryCode);
  const weeklyOffSet = new Set(
    Array.isArray(config.weeklyOffDays) && config.weeklyOffDays.length > 0
      ? config.weeklyOffDays
      : [0]
  );
  const holidaySet = new Set(holidays.map((h) => String(h.date || "").slice(0, 10)));

  // Confirmed policy across EL, CL, and SL: Sundays, configured weekly offs,
  // and declared public holidays are never deducted.
  const excludeNonWorking =
    normalizedCat === "EL" || normalizedCat === "CL" || normalizedCat === "SL"
      ? true
      : config.elExcludesWeeklyOffsAndHolidays !== false;

  const [sy, sm, sd] = startDate.slice(0, 10).split("-").map(Number);
  const [ey, em, ed] = endDate.slice(0, 10).split("-").map(Number);
  const current = new Date(Date.UTC(sy, sm - 1, sd));
  const end = new Date(Date.UTC(ey, em - 1, ed));

  let calendarDays = 0;
  let workingDays = 0;
  let excludedWeeklyOffDays = 0;
  let excludedHolidayDays = 0;

  while (current <= end) {
    calendarDays++;
    const dow = current.getUTCDay();
    const y = current.getUTCFullYear();
    const m = String(current.getUTCMonth() + 1).padStart(2, "0");
    const d = String(current.getUTCDate()).padStart(2, "0");
    const dateStr = `${y}-${m}-${d}`;

    const isWeeklyOff = weeklyOffSet.has(dow);
    const isHoliday = holidaySet.has(dateStr);

    if (excludeNonWorking && isWeeklyOff) {
      excludedWeeklyOffDays++;
    } else if (excludeNonWorking && isHoliday) {
      excludedHolidayDays++;
    } else {
      workingDays++;
    }
    current.setUTCDate(current.getUTCDate() + 1);
  }

  const rawDays = excludeNonWorking ? workingDays : calendarDays;
  const deductibleDays =
    dayPart === "first_half" || dayPart === "second_half"
      ? rawDays > 0
        ? 0.5
        : 0
      : rawDays;

  return {
    deductibleDays,
    calendarDays,
    excludedWeeklyOffDays,
    excludedHolidayDays,
  };
}

/**
 * Calculates whole completed months between joiningDate (YYYY-MM-DD) and referenceDate (YYYY-MM-DD).
 */
export function calculateCompletedServiceMonths(
  joiningDate?: string | null,
  referenceDate?: string | null
): number | null {
  if (!joiningDate || !referenceDate) return null;
  const jMatch = String(joiningDate).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const rMatch = String(referenceDate).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!jMatch || !rMatch) return null;

  const jy = Number(jMatch[1]);
  const jm = Number(jMatch[2]);
  const jd = Number(jMatch[3]);
  const ry = Number(rMatch[1]);
  const rm = Number(rMatch[2]);
  const rd = Number(rMatch[3]);

  if (ry < jy || (ry === jy && rm < jm) || (ry === jy && rm === jm && rd < jd)) {
    return 0;
  }

  let months = (ry - jy) * 12 + (rm - jm);
  if (rd < jd) months -= 1;
  return Math.max(0, months);
}

/**
 * Computes monthly accrual credit for EL, CL, or SL respecting:
 * - Separate 1 day/month (12 days/year each) credits
 * - EL 45-day max accumulation cap across opening + credits + adjustments - used?
 *   Spec: "EL capped at a 45-day maximum accumulation" -> available/accumulated balance cannot exceed 45 days.
 */
export function computeMonthlyAccrualCredit(params: {
  categoryCode: string;
  currentAllocated: number;
  currentCarriedForward: number;
  currentAdjusted: number;
  currentUsed?: number;
  joiningDate?: string | null;
  referenceLocalDate: string;
  config?: ZenXeaPolicyConfig;
}): {
  credit: number;
  cappedByElMax: boolean;
  blockedByServiceEligibility: boolean;
  flaggedServiceEligibility: boolean;
  reason: string;
} {
  const {
    categoryCode,
    currentAllocated,
    currentCarriedForward,
    currentAdjusted,
    currentUsed = 0,
    joiningDate,
    referenceLocalDate,
    config = DEFAULT_ZENXEA_POLICY_CONFIG,
  } = params;

  const cat = normalizeLeaveCategoryCode(categoryCode);

  if (joiningDate && String(joiningDate).slice(0, 10) > referenceLocalDate.slice(0, 10)) {
    return {
      credit: 0,
      cappedByElMax: false,
      blockedByServiceEligibility: true,
      flaggedServiceEligibility: false,
      reason: "Future joining date",
    };
  }

  const baseCredit =
    cat === "EL"
      ? config.elMonthlyAccrualDays
      : cat === "CL"
      ? config.clMonthlyAccrualDays
      : cat === "SL"
      ? config.slMonthlyAccrualDays
      : 0;

  if (baseCredit <= 0) {
    return {
      credit: 0,
      cappedByElMax: false,
      blockedByServiceEligibility: false,
      flaggedServiceEligibility: false,
      reason: "Accrual disabled for category",
    };
  }

  // Check EL 12-month continuous service handling (configurable accrual vs usability)
  let flaggedServiceEligibility = false;
  if (
    cat === "EL" &&
    config.elContinuousServiceMonthsRequired > 0 &&
    config.elFirstYearAccrualMode !== "accrue_and_use_immediately"
  ) {
    const completedMonths = calculateCompletedServiceMonths(joiningDate, referenceLocalDate);
    if (completedMonths !== null && completedMonths < config.elContinuousServiceMonthsRequired) {
      if (
        config.elFirstYearAccrualMode === "defer_until_12m" ||
        config.elServiceEligibilityEnforcement === "block"
      ) {
        return {
          credit: 0,
          cappedByElMax: false,
          blockedByServiceEligibility: true,
          flaggedServiceEligibility: true,
          reason: `EL accrual deferred until ${config.elContinuousServiceMonthsRequired} months continuous service (${completedMonths}m completed)`,
        };
      }
      if (config.elServiceEligibilityEnforcement === "flag") {
        flaggedServiceEligibility = true;
      }
    }
  }

  const annualMax = baseCredit * 12;
  if (currentAllocated >= annualMax) {
    return {
      credit: 0,
      cappedByElMax: false,
      blockedByServiceEligibility: false,
      flaggedServiceEligibility,
      reason: `Annual credit limit (${annualMax}d/yr) reached for ${cat}`,
    };
  }

  let credit = Math.min(baseCredit, annualMax - currentAllocated);
  let cappedByElMax = false;

  if (cat === "EL") {
    const netAccumulated = Math.max(
      0,
      currentCarriedForward + currentAllocated + currentAdjusted - currentUsed
    );
    const remainingHeadroom = Math.max(0, config.elMaxAccumulationDays - netAccumulated);
    if (remainingHeadroom <= 0) {
      return {
        credit: 0,
        cappedByElMax: true,
        blockedByServiceEligibility: false,
        flaggedServiceEligibility,
        reason: `EL maximum accumulation cap (${config.elMaxAccumulationDays}d) reached (${config.elCapOverflowTreatment.replace(/_/g, " ")})`,
      };
    }
    if (credit > remainingHeadroom) {
      credit = Number(remainingHeadroom.toFixed(2));
      cappedByElMax = true;
    }
  }

  return {
    credit: Number(credit.toFixed(2)),
    cappedByElMax,
    blockedByServiceEligibility: false,
    flaggedServiceEligibility,
    reason: cappedByElMax
      ? `Partial ${cat} credit (${credit}d) due to ${config.elMaxAccumulationDays}d EL accumulation cap (${config.elCapOverflowTreatment.replace(/_/g, " ")})`
      : `Monthly ${cat} accrual (+${credit}d)`,
  };
}

/**
 * Evaluates a leave application against all Zen Xea category rules, eligibility,
 * advance notice, working-day exclusion, long-break limits, and TBD policy switches.
 */
export function evaluateLeaveApplication(params: {
  categoryCode: string;
  startDate: string;
  endDate: string;
  dayPart?: "full" | "first_half" | "second_half";
  holidays?: Array<{ date: string }>;
  joiningDate?: string | null;
  referenceLocalDate: string;
  existingYearElRequests?: Array<{ start_date: string; end_date: string; total_days: number; status: string }>;
  balanceRow?: Partial<LeaveBalanceNumbers> | null;
  pendingDays?: number;
  config?: ZenXeaPolicyConfig;
}): LeaveApplicationEvaluation {
  const {
    categoryCode,
    startDate,
    endDate,
    dayPart = "full",
    holidays = [],
    joiningDate = null,
    referenceLocalDate,
    existingYearElRequests = [],
    balanceRow = null,
    pendingDays = 0,
    config = DEFAULT_ZENXEA_POLICY_CONFIG,
  } = params;

  const cat = normalizeLeaveCategoryCode(categoryCode);
  const flags: PolicyFlag[] = [];
  const blockingErrors: string[] = [];

  if (!startDate || !endDate || startDate > endDate) {
    blockingErrors.push("Start date cannot be after end date.");
  }

  if (dayPart !== "full") {
    if (!config.halfDayEnabled) {
      blockingErrors.push("Half-day leave requests are currently disabled by HR policy.");
    } else if (
      (cat === "EL" || cat === "CL" || cat === "SL") &&
      !config.halfDayEligibleCategories.includes(cat)
    ) {
      blockingErrors.push(`Half-day requests are not enabled for ${cat} under organization policy.`);
    }
    if (startDate !== endDate) {
      blockingErrors.push("Half-day leave must start and end on the same date.");
    }
  }

  const dayCounts = countPolicyLeaveDays({
    startDate,
    endDate,
    dayPart,
    categoryCode: cat,
    holidays,
    config,
  });

  if (startDate && endDate && startDate <= endDate && dayCounts.deductibleDays <= 0) {
    blockingErrors.push("Selected range contains 0 deductible working days (Sundays / holidays excluded).");
  }

  // Advance notice / retrospective calculation using calendar YYYY-MM-DD strings
  let advanceNoticeDays = 0;
  if (startDate && referenceLocalDate) {
    const [sy, sm, sd] = startDate.slice(0, 10).split("-").map(Number);
    const [ry, rm, rd] = referenceLocalDate.slice(0, 10).split("-").map(Number);
    const startUtc = Date.UTC(sy, sm - 1, sd);
    const refUtc = Date.UTC(ry, rm - 1, rd);
    advanceNoticeDays = Math.round((startUtc - refUtc) / (1000 * 60 * 60 * 24));
  }
  const isRetrospective = advanceNoticeDays < 0;

  const breakdown = computeLeaveBalanceBreakdown(balanceRow || {}, pendingDays, config);
  const availableBalance = breakdown.availableBalance;
  const exceedsAvailableBalance =
    balanceRow !== null && dayCounts.deductibleDays > availableBalance;

  if (exceedsAvailableBalance) {
    blockingErrors.push(
      `Requested ${dayCounts.deductibleDays} day(s) exceeds available ${cat} balance (${availableBalance}d).`
    );
  }

  // Continuous service calculation
  const monthsOfContinuousService = calculateCompletedServiceMonths(joiningDate, startDate || referenceLocalDate);
  let eligibleForElAccrualOrUse = true;

  // Category-specific Zen Xea policy checks
  let longBreaksUsedInYear = 0;
  let longBreaksAfterThisRequest = 0;

  if (cat === "EL") {
    // 1. 12-month continuous service check
    if (
      config.elFirstYearAccrualMode !== "accrue_and_use_immediately" &&
      monthsOfContinuousService !== null &&
      monthsOfContinuousService < config.elContinuousServiceMonthsRequired
    ) {
      eligibleForElAccrualOrUse = false;
      const msg = `EL requires ${config.elContinuousServiceMonthsRequired} months continuous service (${monthsOfContinuousService}m completed).`;
      if (config.elServiceEligibilityEnforcement === "block") {
        blockingErrors.push(msg);
      } else if (config.elServiceEligibilityEnforcement === "flag") {
        flags.push({ code: "EL_SERVICE_ELIGIBILITY_EXCEPTION", severity: "warning", message: `${msg} Flagged for HR exception review.` });
      }
    }

    // 2. 14-day advance notice check
    if (advanceNoticeDays < config.elAdvanceNoticeDays) {
      const msg = `EL requires ${config.elAdvanceNoticeDays} days advance notice (submitted ${Math.max(0, advanceNoticeDays)}d ahead).`;
      if (config.elAdvanceNoticeEnforcement === "block") {
        blockingErrors.push(msg);
      } else if (config.elAdvanceNoticeEnforcement === "flag") {
        flags.push({ code: "EL_SHORT_NOTICE", severity: "warning", message: `${msg} Flagged for HR exception review.` });
      }
    }

    // 3. Up to 6 consecutive working days guidance & 2 long breaks/year guidance
    const targetYear = String(startDate || referenceLocalDate).slice(0, 4);
    longBreaksUsedInYear = existingYearElRequests.filter((r) => {
      const yr = String(r.start_date || "").slice(0, 4);
      const isCountedStatus = r.status === "approved" || r.status === "pending";
      return yr === targetYear && isCountedStatus && Number(r.total_days) >= config.elLongBreakMinDays;
    }).length;
    const isThisLongBreak = dayCounts.deductibleDays >= config.elLongBreakMinDays;
    longBreaksAfterThisRequest = longBreaksUsedInYear + (isThisLongBreak ? 1 : 0);

    if (dayCounts.deductibleDays > config.elMaxConsecutiveWorkingDays) {
      const msg = `EL spans ${dayCounts.deductibleDays} working days (policy guideline: up to ${config.elMaxConsecutiveWorkingDays} consecutive working days per break).`;
      if (config.elLongBreakEnforcement === "block") {
        blockingErrors.push(msg);
      } else if (config.elLongBreakEnforcement === "flag") {
        flags.push({ code: "EL_MAX_CONSECUTIVE_DAYS_EXCEEDED", severity: "warning", message: msg });
      }
    }

    if (isThisLongBreak && longBreaksAfterThisRequest > config.elMaxLongBreaksPerYear) {
      const msg = `Exceeds ${config.elMaxLongBreaksPerYear} long EL breaks in ${targetYear} (used/pending: ${longBreaksUsedInYear}).`;
      if (config.elLongBreakEnforcement === "block") {
        blockingErrors.push(msg);
      } else if (config.elLongBreakEnforcement === "flag") {
        flags.push({ code: "EL_LONG_BREAK_LIMIT_EXCEEDED", severity: "warning", message: msg });
      }
    }
  } else if (cat === "CL") {
    if (advanceNoticeDays < config.clAdvanceNoticeDays) {
      const msg = `CL guideline: at least ${config.clAdvanceNoticeDays} day advance notice for foreseeable absences (emergency CL flagged for HR review).`;
      if (config.clAdvanceNoticeEnforcement === "block") {
        blockingErrors.push(msg);
      } else if (config.clAdvanceNoticeEnforcement === "flag") {
        flags.push({ code: "CL_SHORT_NOTICE", severity: "info", message: msg });
      }
    }
  } else if (cat === "SL") {
    if (isRetrospective) {
      if (!config.slAllowRetrospective) {
        blockingErrors.push("Retrospective Sick Leave submissions are disabled by organization policy.");
      } else {
        flags.push({
          code: "SL_RETROSPECTIVE_HEALTH",
          severity: "info",
          message: "Retrospective / urgent health leave accepted under SL policy.",
        });
      }
    }
  }

  return {
    categoryCode: cat,
    deductibleDays: dayCounts.deductibleDays,
    calendarDays: dayCounts.calendarDays,
    excludedWeeklyOffDays: dayCounts.excludedWeeklyOffDays,
    excludedHolidayDays: dayCounts.excludedHolidayDays,
    isRetrospective,
    exceedsAvailableBalance,
    availableBalance,
    eligibleForElAccrualOrUse,
    monthsOfContinuousService,
    advanceNoticeDays,
    longBreaksUsedInYear,
    longBreaksAfterThisRequest,
    flags,
    blockingErrors,
    allowed: blockingErrors.length === 0,
  };
}

export const ALLOWED_PERMISSION_TYPES = [
  "personal",
  "medical",
  "official",
  "emergency",
] as const;

export type CanonicalPermissionType = (typeof ALLOWED_PERMISSION_TYPES)[number];

export function normalizePermissionType(value?: string | null): CanonicalPermissionType {
  const normalized = String(value || "").trim().toLowerCase();
  if (
    normalized === "personal" ||
    normalized === "medical" ||
    normalized === "official" ||
    normalized === "emergency"
  ) {
    return normalized;
  }
  return "personal";
}

function parseClockTimeToMinutes(value?: string | null): number | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(value || "").trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * Computes positive short-time permission duration in minutes from start/end wall-clock strings.
 * Returns null if invalid or end <= start (never fabricates a magic fallback such as 120m).
 */
export function computePermissionDurationMinutes(
  startTime?: string | null,
  endTime?: string | null
): number | null {
  const startMins = parseClockTimeToMinutes(startTime);
  const endMins = parseClockTimeToMinutes(endTime);
  if (startMins === null || endMins === null) return null;
  const diff = endMins - startMins;
  if (diff <= 0) return null;
  return diff;
}

export interface PermissionEvaluationResult {
  allowed: boolean;
  durationMinutes: number;
  permissionType: CanonicalPermissionType;
  monthCountBefore: number;
  monthCountAfter: number;
  monthMinutesBefore: number;
  monthMinutesAfter: number;
  excessDetected: boolean;
  excessReasons: string[];
  excessTreatment: ZenXeaPolicyConfig["permissionExcessTreatment"];
  autoDeductLeaveEnabled: boolean;
  approvalFlowMode: ZenXeaPolicyConfig["permissionApprovalFlow"];
  lateClassificationMode: ZenXeaPolicyConfig["permissionLateClassificationMode"];
  requestTimingRule: ZenXeaPolicyConfig["permissionRequestTimingRule"];
  unconfirmedRules: string[];
  flags: PolicyFlag[];
}

/**
 * Evaluates a short-time permission request strictly against HR-configured Section 5 settings.
 * Unconfirmed fields (null caps or "tbd" modes) never enforce silent limits or balance deductions.
 */
export function evaluatePermissionRequest(params: {
  durationMinutes: number;
  permissionDate: string;
  permissionType?: string | null;
  existingMonthCount?: number;
  existingMonthMinutes?: number;
  todayDate?: string;
  config?: ZenXeaPolicyConfig;
}): PermissionEvaluationResult {
  const cfg = params.config || DEFAULT_ZENXEA_POLICY_CONFIG;
  const permissionType = normalizePermissionType(params.permissionType);
  const monthCountBefore = Math.max(0, Math.floor(params.existingMonthCount || 0));
  const monthMinutesBefore = Math.max(0, Math.round(params.existingMonthMinutes || 0));
  const durationMinutes = Math.max(0, Math.round(params.durationMinutes || 0));
  const monthCountAfter = monthCountBefore + 1;
  const monthMinutesAfter = monthMinutesBefore + durationMinutes;
  const todayIso = (params.todayDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const reqDateIso = String(params.permissionDate || "").slice(0, 10);

  const flags: PolicyFlag[] = [];
  const excessReasons: string[] = [];
  const unconfirmedRules: string[] = [];

  if (cfg.permissionMonthlyCapCount === null) {
    unconfirmedRules.push("permissionMonthlyCapCount");
  } else if (monthCountAfter > cfg.permissionMonthlyCapCount) {
    const msg = `Monthly permission count (${monthCountAfter}) exceeds configured limit of ${cfg.permissionMonthlyCapCount} (${cfg.permissionExcessTreatment}).`;
    excessReasons.push(msg);
    flags.push({
      code: "PERMISSION_MONTHLY_COUNT_EXCEEDED",
      severity: "warning",
      message: msg,
    });
  }

  if (cfg.permissionMaxMinutes === null) {
    unconfirmedRules.push("permissionMaxMinutes");
  } else if (durationMinutes > cfg.permissionMaxMinutes) {
    const msg = `Permission duration (${durationMinutes} mins) exceeds configured max of ${cfg.permissionMaxMinutes} mins (${cfg.permissionExcessTreatment}).`;
    excessReasons.push(msg);
    flags.push({
      code: "PERMISSION_MAX_DURATION_EXCEEDED",
      severity: "warning",
      message: msg,
    });
  }

  if (cfg.permissionMonthlyHoursCap === null) {
    unconfirmedRules.push("permissionMonthlyHoursCap");
  } else {
    const capMins = Math.round(cfg.permissionMonthlyHoursCap * 60);
    if (monthMinutesAfter > capMins) {
      const msg = `Monthly permission total (${monthMinutesAfter} mins) exceeds configured ${cfg.permissionMonthlyHoursCap}h cap (${cfg.permissionExcessTreatment}).`;
      excessReasons.push(msg);
      flags.push({
        code: "PERMISSION_MONTHLY_HOURS_EXCEEDED",
        severity: "warning",
        message: msg,
      });
    }
  }

  if (cfg.permissionRequestTimingRule === "tbd") {
    unconfirmedRules.push("permissionRequestTimingRule");
  } else if (reqDateIso && reqDateIso <= todayIso) {
    const isEmergencyOrMedical = permissionType === "emergency" || permissionType === "medical";
    if (
      cfg.permissionRequestTimingRule === "advance_only" ||
      (cfg.permissionRequestTimingRule === "advance_required_except_emergency" &&
        !isEmergencyOrMedical)
    ) {
      flags.push({
        code: "PERMISSION_ADVANCE_NOTICE_REQUIRED",
        severity: "warning",
        message:
          "Submitted on/before current date without prior advance notice per configured permission timing rule; flagged for reviewer.",
      });
    }
  }

  if (cfg.permissionApprovalFlow === "tbd") {
    unconfirmedRules.push("permissionApprovalFlow");
  }
  if (cfg.permissionLateClassificationMode === "tbd") {
    unconfirmedRules.push("permissionLateClassificationMode");
  }

  if (unconfirmedRules.length > 0) {
    flags.push({
      code: "PERMISSION_POLICY_TBD_PARTIAL",
      severity: "info",
      message: `Unconfirmed Section 5 permission rules (${unconfirmedRules.join(", ")}) remain TBD with no hard-coded cap or deduction.`,
    });
  }

  return {
    allowed: true,
    durationMinutes,
    permissionType,
    monthCountBefore,
    monthCountAfter,
    monthMinutesBefore,
    monthMinutesAfter,
    excessDetected: excessReasons.length > 0,
    excessReasons,
    excessTreatment: cfg.permissionExcessTreatment,
    autoDeductLeaveEnabled: Boolean(cfg.permissionAutoDeductLeave),
    approvalFlowMode: cfg.permissionApprovalFlow,
    lateClassificationMode: cfg.permissionLateClassificationMode,
    requestTimingRule: cfg.permissionRequestTimingRule,
    unconfirmedRules,
    flags,
  };
}
