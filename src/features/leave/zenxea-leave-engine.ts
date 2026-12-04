import {
  DEFAULT_ZENXEA_POLICY_CONFIG,
  ZenXeaPolicyConfig,
  insertAuditLogSafe,
  normalizeOrgRecordUuid,
} from "./policy-config";

export type CanonicalLeaveCategory = "EL" | "CL" | "SL";

export interface LeaveBalanceNumbers {
  allocated: number;
  carried_forward: number;
  adjusted: number;
  used: number;
}

export interface LeaveBalanceBreakdown {
  openingBalance: number;
  credits: number;
  adjustments: number;
  approvedDeductions: number;
  pendingRequests: number;
  totalEntitled: number;
  availableBeforePending: number;
  availableAfterPending: number;
  availableBalance: number;
  reservesPending: boolean;
  formulaLabel: string;
}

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

export interface LeaveLedgerEntryInput {
  dedupeKey: string;
  organizationId?: string | null;
  employeeId: string;
  leaveBalanceId?: string | null;
  leaveTypeId?: string | null;
  leaveTypeCode: string;
  entryType:
    | "opening"
    | "accrual"
    | "adjustment"
    | "approved_deduction"
    | "cancellation_reversal"
    | "cap_skip"
    | "late_auto_deduction";
  delta: number;
  balanceBefore: number;
  balanceAfter: number;
  requestId?: string | null;
  actorId?: string | null;
  reason: string;
  metadata?: Record<string, any>;
}

export interface LeaveLedgerRecord extends LeaveLedgerEntryInput {
  id: string;
  recordedAt: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const LEAVE_LEDGER_ACTION = "LEAVE_LEDGER_ENTRY";

/**
 * Normalizes leave category codes while strictly keeping EL, CL, and SL separate.
 */
export function normalizeLeaveCategoryCode(code?: string | null): CanonicalLeaveCategory | string {
  const upper = String(code || "").trim().toUpperCase();
  if (upper === "EL" || upper === "PL" || upper === "EARNED" || upper === "PRIVILEGE") return "EL";
  if (upper === "CL" || upper === "CASUAL") return "CL";
  if (upper === "SL" || upper === "SICK" || upper === "MEDICAL") return "SL";
  return upper || "LEAVE";
}

/**
 * Computes the Zen Xea balance equation:
 * Available balance = Opening balance + Credits + Adjustments - Approved deductions
 * Keeps pending requests strictly separate unless policy explicitly enables reservation.
 */
export function computeLeaveBalanceBreakdown(
  row: Partial<LeaveBalanceNumbers>,
  pendingDays: number = 0,
  config: Pick<ZenXeaPolicyConfig, "reservePendingBalances"> = DEFAULT_ZENXEA_POLICY_CONFIG
): LeaveBalanceBreakdown {
  const openingBalance = Number(row.carried_forward || 0);
  const credits = Number(row.allocated || 0);
  const adjustments = Number(row.adjusted || 0);
  const approvedDeductions = Number(row.used || 0);
  const pendingRequests = Math.max(0, Number(pendingDays || 0));

  const totalEntitled = Number((openingBalance + credits + adjustments).toFixed(2));
  const rawAvailable = totalEntitled - approvedDeductions;
  const availableBeforePending = Number(Math.max(0, rawAvailable).toFixed(2));
  const availableAfterPending = Number(
    Math.max(0, availableBeforePending - pendingRequests).toFixed(2)
  );
  const reservesPending = Boolean(config.reservePendingBalances);
  const availableBalance = reservesPending ? availableAfterPending : availableBeforePending;

  return {
    openingBalance,
    credits,
    adjustments,
    approvedDeductions,
    pendingRequests,
    totalEntitled,
    availableBeforePending,
    availableAfterPending,
    availableBalance,
    reservesPending,
    formulaLabel: reservesPending
      ? "Opening + Credits + Adjustments - Approved - Pending"
      : "Opening + Credits + Adjustments - Approved",
  };
}

/**
 * Counts working/deductible days under Zen Xea rules:
 * - EL always excludes Sundays (or configured weeklyOffDays) and active holidays.
 * - CL and SL respect configurable TBD modes (default excludes weekly offs & holidays).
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

  const excludeNonWorking =
    normalizedCat === "EL"
      ? config.elExcludesWeeklyOffsAndHolidays
      : normalizedCat === "CL"
      ? config.clHolidayDeductionMode === "exclude_weekly_offs_and_holidays"
      : normalizedCat === "SL"
      ? config.slHolidayDeductionMode === "exclude_weekly_offs_and_holidays"
      : true;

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

/**
 * Records an immutable append-only ledger entry for leave balances (idempotent on dedupeKey).
 * Never overwrites past ledger rows; works even if optional DB columns/tables are absent.
 */
export async function recordLeaveLedgerEntry(
  db: any,
  input: LeaveLedgerEntryInput
): Promise<{ recorded: boolean; duplicate: boolean }> {
  if (!db || typeof db.from !== "function") {
    return { recorded: false, duplicate: false };
  }

  const orgUuid = normalizeOrgRecordUuid(input.organizationId);
  const recordUuid =
    input.leaveBalanceId && UUID_REGEX.test(input.leaveBalanceId)
      ? input.leaveBalanceId
      : UUID_REGEX.test(input.employeeId)
      ? input.employeeId
      : orgUuid;

  // Idempotency guard via audit_logs when readable
  try {
    const auditTable = db.from("audit_logs");
    if (auditTable && typeof auditTable.select === "function") {
      const existing = await auditTable
        .select("id")
        .eq("action", LEAVE_LEDGER_ACTION)
        .eq("table_name", "leave_balances")
        .contains("new_data", { dedupe_key: input.dedupeKey })
        .limit(1);
      if (Array.isArray(existing?.data) && existing.data.length > 0) {
        return { recorded: false, duplicate: true };
      }
    }
  } catch {
    // Proceed cleanly when audit_logs mock only exposes insert()
  }

  const recordedAt = new Date().toISOString();
  const payload = {
    dedupe_key: input.dedupeKey,
    employee_id: input.employeeId,
    leave_balance_id: input.leaveBalanceId || null,
    leave_type_id: input.leaveTypeId || null,
    leave_type_code: normalizeLeaveCategoryCode(input.leaveTypeCode),
    entry_type: input.entryType,
    delta: Number(input.delta),
    balance_before: Number(input.balanceBefore),
    balance_after: Number(input.balanceAfter),
    request_id: input.requestId || null,
    actor_id: input.actorId || null,
    reason: input.reason,
    recorded_at: recordedAt,
    metadata: input.metadata || {},
  };

  await insertAuditLogSafe(db, {
    organization_id: orgUuid,
    actor_id: input.actorId && UUID_REGEX.test(input.actorId) ? input.actorId : null,
    action: LEAVE_LEDGER_ACTION,
    table_name: "leave_balances",
    record_id: recordUuid,
    new_data: payload,
  });

  return { recorded: true, duplicate: false };
}

/**
 * Queries immutable ledger entries in reverse-chronological order, retrying via fallbackDb
 * on permission denial (42501) and degrading gracefully to [] if audit_logs is restricted/absent.
 */
export async function listLeaveLedgerEntries(
  db: any,
  opts: {
    organizationId?: string | null;
    employeeId?: string | null;
    limit?: number;
    fallbackDb?: any;
  }
): Promise<LeaveLedgerRecord[]> {
  const clients = [db, opts.fallbackDb].filter((c) => c && typeof c.from === "function");

  for (const client of clients) {
    try {
      const tableRef = client.from("audit_logs");
      if (!tableRef || typeof tableRef.select !== "function") continue;

      let query = tableRef
        .select("id, created_at, new_data, organization_id")
        .eq("action", LEAVE_LEDGER_ACTION)
        .eq("table_name", "leave_balances")
        .order("created_at", { ascending: false })
        .limit(opts.limit || 100);

      if (opts.organizationId && UUID_REGEX.test(opts.organizationId)) {
        query = query.eq("organization_id", opts.organizationId);
      }
      if (opts.employeeId) {
        query = query.contains("new_data", { employee_id: opts.employeeId });
      }

      const { data, error } = await query;
      if (error || !Array.isArray(data)) continue;

      return data
        .filter((row: any) => row?.new_data && typeof row.new_data === "object")
        .map((row: any) => {
          const d = row.new_data;
          return {
            id: String(row.id),
            dedupeKey: String(d.dedupe_key || row.id),
            organizationId: row.organization_id || null,
            employeeId: String(d.employee_id || ""),
            leaveBalanceId: d.leave_balance_id || null,
            leaveTypeId: d.leave_type_id || null,
            leaveTypeCode: String(d.leave_type_code || "LEAVE"),
            entryType: d.entry_type || "adjustment",
            delta: Number(d.delta || 0),
            balanceBefore: Number(d.balance_before || 0),
            balanceAfter: Number(d.balance_after || 0),
            requestId: d.request_id || null,
            actorId: d.actor_id || null,
            reason: String(d.reason || ""),
            metadata: d.metadata || {},
            recordedAt: String(d.recorded_at || row.created_at || ""),
          } as LeaveLedgerRecord;
        });
    } catch {
      continue;
    }
  }

  return [];
}

/**
 * Deterministically derives immutable chronological ledger entries from balances,
 * adjustments, and leave requests (deduplicated by dedupeKey) so ledgers remain complete
 * even when audit_logs is restricted (42501) or unmigrated (PGRST205).
 */
export function deriveLeaveLedgerFromState(params: {
  balances?: Array<{
    id?: string;
    organization_id?: string | null;
    employee_id: string;
    leave_type_id?: string | null;
    allocated?: number;
    carried_forward?: number;
    adjusted?: number;
    used?: number;
    period_start?: string;
    leave_types?: { code?: string | null; name?: string | null } | null;
  }>;
  requests?: Array<{
    id: string;
    organization_id?: string | null;
    employee_id: string;
    leave_type_id?: string | null;
    start_date: string;
    end_date: string;
    total_days: number;
    status: string;
    reason?: string | null;
    review_note?: string | null;
    reviewed_at?: string | null;
    cancelled_at?: string | null;
    created_at: string;
    leave_types?: { code?: string | null; name?: string | null } | null;
  }>;
  adjustments?: Array<{
    id?: string;
    organization_id?: string | null;
    employee_id: string;
    leave_type_id?: string | null;
    leave_type_code?: string | null;
    amount: number;
    reason?: string | null;
    adjusted_by?: string | null;
    idempotency_key?: string | null;
    created_at?: string;
  }>;
  existingEntries?: LeaveLedgerRecord[];
  employeeId?: string | null;
}): LeaveLedgerRecord[] {
  const {
    balances = [],
    requests = [],
    adjustments = [],
    existingEntries = [],
    employeeId = null,
  } = params;

  const byDedupeKey = new Map<string, LeaveLedgerRecord>();
  const existingKeys = new Set<string>();
  for (const entry of existingEntries) {
    if (employeeId && entry.employeeId !== employeeId) continue;
    const key = entry.dedupeKey || entry.id;
    if (!existingKeys.has(key)) {
      existingKeys.add(key);
      byDedupeKey.set(key, entry);
    }
  }

  const categoryMap = new Map<string, string>();
  for (const b of balances) {
    if (b.leave_type_id && b.leave_types?.code) {
      categoryMap.set(b.leave_type_id, normalizeLeaveCategoryCode(b.leave_types.code));
    }
  }
  for (const r of requests) {
    if (r.leave_type_id && r.leave_types?.code) {
      categoryMap.set(r.leave_type_id, normalizeLeaveCategoryCode(r.leave_types.code));
    }
  }

  const events: Array<{
    dedupeKey: string;
    id: string;
    organizationId: string | null;
    employeeId: string;
    leaveBalanceId: string | null;
    leaveTypeId: string | null;
    leaveTypeCode: string;
    entryType: LeaveLedgerEntryInput["entryType"];
    delta: number;
    requestId: string | null;
    actorId: string | null;
    reason: string;
    recordedAt: string;
  }> = [];

  for (const b of balances) {
    if (employeeId && b.employee_id !== employeeId) continue;
    const code = normalizeLeaveCategoryCode(b.leave_types?.code || categoryMap.get(b.leave_type_id || ""));
    const periodDate = b.period_start ? `${b.period_start}T00:00:00.000Z` : new Date(0).toISOString();

    const opening = Number(b.carried_forward || 0);
    if (opening > 0) {
      const dedupeKey = `derived_opening_${b.employee_id}_${code}_${b.period_start || "curr"}`;
      events.push({
        dedupeKey,
        id: dedupeKey,
        organizationId: b.organization_id || null,
        employeeId: b.employee_id,
        leaveBalanceId: b.id || null,
        leaveTypeId: b.leave_type_id || null,
        leaveTypeCode: code,
        entryType: "opening",
        delta: opening,
        requestId: null,
        actorId: null,
        reason: `Opening ${code} carry-forward balance`,
        recordedAt: periodDate,
      });
    }

    const allocated = Number(b.allocated || 0);
    if (allocated > 0) {
      const dedupeKey = `derived_accrual_${b.employee_id}_${code}_${b.period_start || "curr"}`;
      // Avoid duplicating if existing audit accrual entries already cover this category
      const hasAuditAccrual = existingEntries.some(
        (e) =>
          e.employeeId === b.employee_id &&
          normalizeLeaveCategoryCode(e.leaveTypeCode) === code &&
          e.entryType === "accrual"
      );
      if (!hasAuditAccrual) {
        events.push({
          dedupeKey,
          id: dedupeKey,
          organizationId: b.organization_id || null,
          employeeId: b.employee_id,
          leaveBalanceId: b.id || null,
          leaveTypeId: b.leave_type_id || null,
          leaveTypeCode: code,
          entryType: "accrual",
          delta: allocated,
          requestId: null,
          actorId: null,
          reason: `Annual/monthly ${code} credit (${allocated}d)`,
          recordedAt: periodDate,
        });
      }
    }
  }

  for (const adj of adjustments) {
    if (employeeId && adj.employee_id !== employeeId) continue;
    const code = normalizeLeaveCategoryCode(
      adj.leave_type_code || categoryMap.get(adj.leave_type_id || "")
    );
    const dedupeKey = adj.idempotency_key || `adj_${adj.id || `${adj.employee_id}_${adj.created_at}`}`;
    events.push({
      dedupeKey,
      id: adj.id || dedupeKey,
      organizationId: adj.organization_id || null,
      employeeId: adj.employee_id,
      leaveBalanceId: null,
      leaveTypeId: adj.leave_type_id || null,
      leaveTypeCode: code,
      entryType: "adjustment",
      delta: Number(adj.amount || 0),
      requestId: null,
      actorId: adj.adjusted_by || null,
      reason: String(adj.reason || `HR ${code} adjustment`),
      recordedAt: String(adj.created_at || new Date().toISOString()),
    });
  }

  for (const req of requests) {
    if (employeeId && req.employee_id !== employeeId) continue;
    const code = normalizeLeaveCategoryCode(
      req.leave_types?.code || categoryMap.get(req.leave_type_id || "")
    );
    const days = Number(req.total_days || 0);
    if (days <= 0) continue;

    if (req.status === "approved") {
      const dedupeKey = `leave_approve:${req.id}`;
      events.push({
        dedupeKey,
        id: dedupeKey,
        organizationId: req.organization_id || null,
        employeeId: req.employee_id,
        leaveBalanceId: null,
        leaveTypeId: req.leave_type_id || null,
        leaveTypeCode: code,
        entryType: "approved_deduction",
        delta: -days,
        requestId: req.id,
        actorId: null,
        reason: `Approved ${code} (${req.start_date} to ${req.end_date})${
          req.review_note ? `: ${req.review_note}` : ""
        }`,
        recordedAt: String(req.reviewed_at || req.created_at),
      });
    } else if (req.status === "cancelled") {
      const wasPreviouslyApproved =
        Boolean(req.cancelled_at) ||
        Boolean(req.reviewed_at) ||
        /approved/i.test(String(req.review_note || "")) ||
        existingKeys.has(`leave_approve:${req.id}`);

      if (wasPreviouslyApproved) {
        const approveKey = `leave_approve:${req.id}`;
        const approveTs = String(req.reviewed_at || req.created_at);
        events.push({
          dedupeKey: approveKey,
          id: approveKey,
          organizationId: req.organization_id || null,
          employeeId: req.employee_id,
          leaveBalanceId: null,
          leaveTypeId: req.leave_type_id || null,
          leaveTypeCode: code,
          entryType: "approved_deduction",
          delta: -days,
          requestId: req.id,
          actorId: null,
          reason: `Approved ${code} (${req.start_date} to ${req.end_date})`,
          recordedAt: approveTs,
        });

        const revKey = `leave_cancel_reversal:${req.id}`;
        const revTs = String(
          req.cancelled_at ||
            new Date(new Date(approveTs).getTime() + 1000).toISOString()
        );
        events.push({
          dedupeKey: revKey,
          id: revKey,
          organizationId: req.organization_id || null,
          employeeId: req.employee_id,
          leaveBalanceId: null,
          leaveTypeId: req.leave_type_id || null,
          leaveTypeCode: code,
          entryType: "cancellation_reversal",
          delta: days,
          requestId: req.id,
          actorId: null,
          reason: `Cancelled ${code} reversal (${req.start_date} to ${req.end_date})`,
          recordedAt: revTs,
        });
      }
    }
  }

  // Merge non-duplicate derived events into map
  for (const ev of events) {
    if (!byDedupeKey.has(ev.dedupeKey)) {
      byDedupeKey.set(ev.dedupeKey, {
        ...ev,
        balanceBefore: 0,
        balanceAfter: 0,
      });
    }
  }

  // Sort ascending chronologically to compute accurate running balance shifts per (employee, category)
  const chronological = Array.from(byDedupeKey.values()).sort((a, b) =>
    String(a.recordedAt || "").localeCompare(String(b.recordedAt || ""))
  );

  const runningTotals = new Map<string, number>();
  const computed = chronological.map((entry) => {
    const bucketKey = `${entry.employeeId}:${normalizeLeaveCategoryCode(entry.leaveTypeCode)}`;
    const prev = runningTotals.get(bucketKey) || 0;
    const isDerivedOrMissingShift =
      entry.balanceBefore === 0 && entry.balanceAfter === 0 && entry.delta !== 0;

    if (isDerivedOrMissingShift) {
      const next = Math.max(0, Number((prev + entry.delta).toFixed(2)));
      runningTotals.set(bucketKey, next);
      return {
        ...entry,
        balanceBefore: prev,
        balanceAfter: next,
      };
    }

    runningTotals.set(bucketKey, Number(entry.balanceAfter));
    return entry;
  });

  // Return reverse-chronological for UI display
  return computed.reverse();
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
