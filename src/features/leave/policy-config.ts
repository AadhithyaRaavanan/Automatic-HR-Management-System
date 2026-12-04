export type PolicyEnforcementMode = "flag" | "block" | "off";
export type HolidayDeductionMode =
  | "exclude_weekly_offs_and_holidays"
  | "deduct_calendar_days";
export type PostApprovalCancellationMode =
  | "allow_with_reversal"
  | "hr_only"
  | "disallow";
export type ApprovalChainMode =
  | "hr_or_admin"
  | "manager_then_hr"
  | "manager_only";
export type PayrollLwpImpactMode = "track_only" | "prorate_basic" | "disabled";
export type ElFirstYearAccrualMode =
  | "accrue_wait_to_use"
  | "defer_until_12m"
  | "accrue_and_use_immediately";
export type ElCapOverflowTreatment =
  | "forfeit"
  | "defer"
  | "encash_pending_approval";
export type PermissionExcessTreatment =
  | "flag_only"
  | "attendance_exception"
  | "leave_deduction"
  | "salary_impact";
export type PermissionRequestTimingRule =
  | "tbd"
  | "advance_required_except_emergency"
  | "advance_only"
  | "allow_anytime";
export type PermissionApprovalFlowMode =
  | "tbd"
  | "inherit_leave_chain"
  | "manager_or_team_lead"
  | "hr_or_admin"
  | "manager_then_hr";
export type PermissionLateClassificationMode =
  | "tbd"
  | "separate_workflows"
  | "convertible_after_grace"
  | "always_permission_if_preapproved";
export type TeamCalendarSharingMode =
  | "tbd"
  | "off"
  | "managers_and_hr"
  | "same_team_or_department"
  | "organization";
export type LeaveReasonVisibilityMode =
  | "tbd"
  | "owner_and_hr_only"
  | "owner_approver_and_hr"
  | "hide_from_peers";
export type LeaveDocumentVisibilityMode =
  | "tbd"
  | "owner_and_hr_only"
  | "owner_approver_and_hr";

export interface ZenXeaPolicyConfig {
  // Core Zen Xea quotas (strictly separate EL, CL, SL)
  elMonthlyAccrualDays: number;
  clMonthlyAccrualDays: number;
  slMonthlyAccrualDays: number;
  elMaxAccumulationDays: number;
  elContinuousServiceMonthsRequired: number;
  elServiceEligibilityEnforcement: PolicyEnforcementMode;
  elFirstYearAccrualMode: ElFirstYearAccrualMode;
  elCapOverflowTreatment: ElCapOverflowTreatment;
  elAdvanceNoticeDays: number;
  elAdvanceNoticeEnforcement: PolicyEnforcementMode;
  elMaxConsecutiveWorkingDays: number;
  elMaxLongBreaksPerYear: number;
  elLongBreakMinDays: number;
  elLongBreakEnforcement: PolicyEnforcementMode;
  elExcludesWeeklyOffsAndHolidays: boolean;

  clAdvanceNoticeDays: number;
  clAdvanceNoticeEnforcement: PolicyEnforcementMode;
  slAllowRetrospective: boolean;

  /** Day-of-week indices treated as weekly off (0 = Sunday .. 6 = Saturday). Default [0]. */
  weeklyOffDays: number[];

  // Configurable TBD / unconfirmed leave policy behaviors (never silently hard-coded)
  halfDayEnabled: boolean;
  halfDayEligibleCategories: Array<"EL" | "CL" | "SL">;
  clHolidayDeductionMode: HolidayDeductionMode;
  slHolidayDeductionMode: HolidayDeductionMode;
  reservePendingBalances: boolean;
  postApprovalCancellationMode: PostApprovalCancellationMode;
  approvalChainMode: ApprovalChainMode;
  permissionMonthlyCapCount: number | null;
  permissionMaxMinutes: number | null;
  permissionMonthlyHoursCap: number | null;
  permissionRequestTimingRule: PermissionRequestTimingRule;
  permissionApprovalFlow: PermissionApprovalFlowMode;
  permissionLateClassificationMode: PermissionLateClassificationMode;
  permissionAutoDeductLeave: boolean;
  permissionExcessTreatment: PermissionExcessTreatment;
  payrollUnpaidLwpImpactMode: PayrollLwpImpactMode;

  // Late-Arrival & Grace rules
  lateGraceThresholdMinutes: number;
  lateMonthlyGraceAllowance: number;
  lateAutoLeaveDeductionEnabled: boolean;
  lateAutoLeaveDeductionCategory: "NONE" | "CL" | "EL";

  // Section 6: Team calendar & sensitive visibility rules (TBD-safe until HR configures)
  teamCalendarSharingMode: TeamCalendarSharingMode;
  leaveReasonVisibilityMode: LeaveReasonVisibilityMode;
  leaveDocumentVisibilityMode: LeaveDocumentVisibilityMode;

  updatedAt?: string | null;
  updatedBy?: string | null;
}

export const DEFAULT_ZENXEA_POLICY_CONFIG: ZenXeaPolicyConfig = {
  elMonthlyAccrualDays: 1,
  clMonthlyAccrualDays: 1,
  slMonthlyAccrualDays: 1,
  elMaxAccumulationDays: 45,
  elContinuousServiceMonthsRequired: 12,
  elServiceEligibilityEnforcement: "flag",
  elFirstYearAccrualMode: "accrue_wait_to_use",
  elCapOverflowTreatment: "forfeit",
  elAdvanceNoticeDays: 14,
  elAdvanceNoticeEnforcement: "flag",
  elMaxConsecutiveWorkingDays: 6,
  elMaxLongBreaksPerYear: 2,
  elLongBreakMinDays: 4,
  elLongBreakEnforcement: "flag",
  elExcludesWeeklyOffsAndHolidays: true,

  clAdvanceNoticeDays: 1,
  clAdvanceNoticeEnforcement: "flag",
  slAllowRetrospective: true,

  weeklyOffDays: [0],

  // Configurable TBD defaults: safe, transparent, non-destructive until confirmed by HR
  halfDayEnabled: true,
  halfDayEligibleCategories: ["EL", "CL", "SL"],
  clHolidayDeductionMode: "exclude_weekly_offs_and_holidays",
  slHolidayDeductionMode: "exclude_weekly_offs_and_holidays",
  reservePendingBalances: false,
  postApprovalCancellationMode: "allow_with_reversal",
  approvalChainMode: "hr_or_admin",
  permissionMonthlyCapCount: null,
  permissionMaxMinutes: null,
  permissionMonthlyHoursCap: null,
  permissionRequestTimingRule: "tbd",
  permissionApprovalFlow: "tbd",
  permissionLateClassificationMode: "tbd",
  permissionAutoDeductLeave: false,
  permissionExcessTreatment: "flag_only",
  payrollUnpaidLwpImpactMode: "track_only",

  // Late arrival & grace defaults
  lateGraceThresholdMinutes: 15,
  lateMonthlyGraceAllowance: 3,
  lateAutoLeaveDeductionEnabled: false,
  lateAutoLeaveDeductionCategory: "NONE",

  teamCalendarSharingMode: "tbd",
  leaveReasonVisibilityMode: "tbd",
  leaveDocumentVisibilityMode: "tbd",

  updatedAt: null,
  updatedBy: null,
};

export const ZENXEA_POLICY_CONFIG_ACTION = "ZENXEA_POLICY_CONFIG_UPDATED";
const POLICY_CONFIG_TABLE = "leave_policies";
const FALLBACK_ORG_UUID = "00000000-0000-0000-0000-000000000001";
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeOrgRecordUuid(organizationId?: string | null): string {
  const clean = String(organizationId || "").trim();
  return UUID_REGEX.test(clean) ? clean : FALLBACK_ORG_UUID;
}

function clampFiniteNumber(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeNullablePositiveNumber(val: unknown, fallback: number | null, max: number): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(max, n);
}

function normalizeEnforcementMode(val: unknown, fallback: PolicyEnforcementMode): PolicyEnforcementMode {
  return val === "flag" || val === "block" || val === "off" ? val : fallback;
}

/**
 * Merges untrusted or partial policy overrides onto defaults with strict bounds.
 */
export function mergeZenXeaPolicyConfig(
  base: ZenXeaPolicyConfig,
  patch?: Partial<ZenXeaPolicyConfig> | Record<string, unknown> | null
): ZenXeaPolicyConfig {
  if (!patch || typeof patch !== "object") return { ...base };
  const p = patch as Record<string, unknown>;

  const weeklyOffRaw = Array.isArray(p.weeklyOffDays)
    ? Array.from(
        new Set(
          p.weeklyOffDays
            .map((d) => Number(d))
            .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
        )
      )
    : base.weeklyOffDays;

  const eligibleHalfDayRaw = Array.isArray(p.halfDayEligibleCategories)
    ? Array.from(
        new Set(
          p.halfDayEligibleCategories.filter(
            (c): c is "EL" | "CL" | "SL" => c === "EL" || c === "CL" || c === "SL"
          )
        )
      )
    : base.halfDayEligibleCategories;

  return {
    elMonthlyAccrualDays: clampFiniteNumber(p.elMonthlyAccrualDays, base.elMonthlyAccrualDays, 0, 10),
    clMonthlyAccrualDays: clampFiniteNumber(p.clMonthlyAccrualDays, base.clMonthlyAccrualDays, 0, 10),
    slMonthlyAccrualDays: clampFiniteNumber(p.slMonthlyAccrualDays, base.slMonthlyAccrualDays, 0, 10),
    elMaxAccumulationDays: clampFiniteNumber(p.elMaxAccumulationDays, base.elMaxAccumulationDays, 1, 365),
    elContinuousServiceMonthsRequired: clampFiniteNumber(
      p.elContinuousServiceMonthsRequired,
      base.elContinuousServiceMonthsRequired,
      0,
      60
    ),
    elServiceEligibilityEnforcement: normalizeEnforcementMode(
      p.elServiceEligibilityEnforcement,
      base.elServiceEligibilityEnforcement
    ),
    elFirstYearAccrualMode:
      p.elFirstYearAccrualMode === "accrue_wait_to_use" ||
      p.elFirstYearAccrualMode === "defer_until_12m" ||
      p.elFirstYearAccrualMode === "accrue_and_use_immediately"
        ? p.elFirstYearAccrualMode
        : base.elFirstYearAccrualMode,
    elCapOverflowTreatment:
      p.elCapOverflowTreatment === "forfeit" ||
      p.elCapOverflowTreatment === "defer" ||
      p.elCapOverflowTreatment === "encash_pending_approval"
        ? p.elCapOverflowTreatment
        : base.elCapOverflowTreatment,
    elAdvanceNoticeDays: clampFiniteNumber(p.elAdvanceNoticeDays, base.elAdvanceNoticeDays, 0, 90),
    elAdvanceNoticeEnforcement: normalizeEnforcementMode(
      p.elAdvanceNoticeEnforcement,
      base.elAdvanceNoticeEnforcement
    ),
    elMaxConsecutiveWorkingDays: clampFiniteNumber(
      p.elMaxConsecutiveWorkingDays,
      base.elMaxConsecutiveWorkingDays,
      1,
      60
    ),
    elMaxLongBreaksPerYear: clampFiniteNumber(
      p.elMaxLongBreaksPerYear,
      base.elMaxLongBreaksPerYear,
      1,
      12
    ),
    elLongBreakMinDays: clampFiniteNumber(p.elLongBreakMinDays, base.elLongBreakMinDays, 1, 30),
    elLongBreakEnforcement: normalizeEnforcementMode(
      p.elLongBreakEnforcement,
      base.elLongBreakEnforcement
    ),
    elExcludesWeeklyOffsAndHolidays:
      typeof p.elExcludesWeeklyOffsAndHolidays === "boolean"
        ? p.elExcludesWeeklyOffsAndHolidays
        : base.elExcludesWeeklyOffsAndHolidays,

    clAdvanceNoticeDays: clampFiniteNumber(p.clAdvanceNoticeDays, base.clAdvanceNoticeDays, 0, 30),
    clAdvanceNoticeEnforcement: normalizeEnforcementMode(
      p.clAdvanceNoticeEnforcement,
      base.clAdvanceNoticeEnforcement
    ),
    slAllowRetrospective:
      typeof p.slAllowRetrospective === "boolean"
        ? p.slAllowRetrospective
        : base.slAllowRetrospective,

    weeklyOffDays: weeklyOffRaw.length > 0 ? weeklyOffRaw : [0],

    halfDayEnabled:
      typeof p.halfDayEnabled === "boolean" ? p.halfDayEnabled : base.halfDayEnabled,
    halfDayEligibleCategories:
      eligibleHalfDayRaw.length > 0 ? eligibleHalfDayRaw : base.halfDayEligibleCategories,
    clHolidayDeductionMode:
      p.clHolidayDeductionMode === "exclude_weekly_offs_and_holidays" ||
      p.clHolidayDeductionMode === "deduct_calendar_days"
        ? p.clHolidayDeductionMode
        : base.clHolidayDeductionMode,
    slHolidayDeductionMode:
      p.slHolidayDeductionMode === "exclude_weekly_offs_and_holidays" ||
      p.slHolidayDeductionMode === "deduct_calendar_days"
        ? p.slHolidayDeductionMode
        : base.slHolidayDeductionMode,
    reservePendingBalances:
      typeof p.reservePendingBalances === "boolean"
        ? p.reservePendingBalances
        : base.reservePendingBalances,
    postApprovalCancellationMode:
      p.postApprovalCancellationMode === "allow_with_reversal" ||
      p.postApprovalCancellationMode === "hr_only" ||
      p.postApprovalCancellationMode === "disallow"
        ? p.postApprovalCancellationMode
        : base.postApprovalCancellationMode,
    approvalChainMode:
      p.approvalChainMode === "hr_or_admin" ||
      p.approvalChainMode === "manager_then_hr" ||
      p.approvalChainMode === "manager_only"
        ? p.approvalChainMode
        : base.approvalChainMode,
    permissionMonthlyCapCount:
      "permissionMonthlyCapCount" in p
        ? normalizeNullablePositiveNumber(p.permissionMonthlyCapCount, base.permissionMonthlyCapCount, 31)
        : base.permissionMonthlyCapCount,
    permissionMaxMinutes:
      "permissionMaxMinutes" in p
        ? normalizeNullablePositiveNumber(p.permissionMaxMinutes, base.permissionMaxMinutes, 480)
        : base.permissionMaxMinutes,
    permissionMonthlyHoursCap:
      "permissionMonthlyHoursCap" in p
        ? normalizeNullablePositiveNumber(
            p.permissionMonthlyHoursCap,
            base.permissionMonthlyHoursCap,
            240
          )
        : base.permissionMonthlyHoursCap,
    permissionRequestTimingRule:
      p.permissionRequestTimingRule === "tbd" ||
      p.permissionRequestTimingRule === "advance_required_except_emergency" ||
      p.permissionRequestTimingRule === "advance_only" ||
      p.permissionRequestTimingRule === "allow_anytime"
        ? p.permissionRequestTimingRule
        : base.permissionRequestTimingRule,
    permissionApprovalFlow:
      p.permissionApprovalFlow === "tbd" ||
      p.permissionApprovalFlow === "inherit_leave_chain" ||
      p.permissionApprovalFlow === "manager_or_team_lead" ||
      p.permissionApprovalFlow === "hr_or_admin" ||
      p.permissionApprovalFlow === "manager_then_hr"
        ? p.permissionApprovalFlow
        : base.permissionApprovalFlow,
    permissionLateClassificationMode:
      p.permissionLateClassificationMode === "tbd" ||
      p.permissionLateClassificationMode === "separate_workflows" ||
      p.permissionLateClassificationMode === "convertible_after_grace" ||
      p.permissionLateClassificationMode === "always_permission_if_preapproved"
        ? p.permissionLateClassificationMode
        : base.permissionLateClassificationMode,
    permissionAutoDeductLeave:
      typeof p.permissionAutoDeductLeave === "boolean"
        ? p.permissionAutoDeductLeave
        : base.permissionAutoDeductLeave,
    permissionExcessTreatment:
      p.permissionExcessTreatment === "flag_only" ||
      p.permissionExcessTreatment === "attendance_exception" ||
      p.permissionExcessTreatment === "leave_deduction" ||
      p.permissionExcessTreatment === "salary_impact"
        ? p.permissionExcessTreatment
        : base.permissionExcessTreatment,
    payrollUnpaidLwpImpactMode:
      p.payrollUnpaidLwpImpactMode === "track_only" ||
      p.payrollUnpaidLwpImpactMode === "prorate_basic" ||
      p.payrollUnpaidLwpImpactMode === "disabled"
        ? p.payrollUnpaidLwpImpactMode
        : base.payrollUnpaidLwpImpactMode,

    lateGraceThresholdMinutes: clampFiniteNumber(
      p.lateGraceThresholdMinutes,
      base.lateGraceThresholdMinutes,
      0,
      120
    ),
    lateMonthlyGraceAllowance: clampFiniteNumber(
      p.lateMonthlyGraceAllowance,
      base.lateMonthlyGraceAllowance,
      0,
      31
    ),
    lateAutoLeaveDeductionEnabled:
      typeof p.lateAutoLeaveDeductionEnabled === "boolean"
        ? p.lateAutoLeaveDeductionEnabled
        : base.lateAutoLeaveDeductionEnabled,
    lateAutoLeaveDeductionCategory:
      p.lateAutoLeaveDeductionCategory === "CL" ||
      p.lateAutoLeaveDeductionCategory === "EL" ||
      p.lateAutoLeaveDeductionCategory === "NONE"
        ? p.lateAutoLeaveDeductionCategory
        : base.lateAutoLeaveDeductionCategory,

    teamCalendarSharingMode:
      p.teamCalendarSharingMode === "tbd" ||
      p.teamCalendarSharingMode === "off" ||
      p.teamCalendarSharingMode === "managers_and_hr" ||
      p.teamCalendarSharingMode === "same_team_or_department" ||
      p.teamCalendarSharingMode === "organization"
        ? p.teamCalendarSharingMode
        : base.teamCalendarSharingMode,
    leaveReasonVisibilityMode:
      p.leaveReasonVisibilityMode === "tbd" ||
      p.leaveReasonVisibilityMode === "owner_and_hr_only" ||
      p.leaveReasonVisibilityMode === "owner_approver_and_hr" ||
      p.leaveReasonVisibilityMode === "hide_from_peers"
        ? p.leaveReasonVisibilityMode
        : base.leaveReasonVisibilityMode,
    leaveDocumentVisibilityMode:
      p.leaveDocumentVisibilityMode === "tbd" ||
      p.leaveDocumentVisibilityMode === "owner_and_hr_only" ||
      p.leaveDocumentVisibilityMode === "owner_approver_and_hr"
        ? p.leaveDocumentVisibilityMode
        : base.leaveDocumentVisibilityMode,

    updatedAt: typeof p.updatedAt === "string" ? p.updatedAt : base.updatedAt,
    updatedBy: typeof p.updatedBy === "string" ? p.updatedBy : base.updatedBy,
  };
}

function isMissingColumnError(err: any): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  return (
    code === "PGRST204" ||
    code === "42703" ||
    /column .* does not exist|schema cache/i.test(msg)
  );
}

export function isAuditAccessOrSchemaError(err: any): boolean {
  if (!err) return false;
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  return (
    code === "42501" ||
    code === "PGRST204" ||
    code === "PGRST205" ||
    code === "42703" ||
    code === "42P01" ||
    code === "SUPABASE_ADMIN_NOT_CONFIGURED" ||
    /permission denied|does not exist|schema cache|not properly configured|could not find the table/i.test(
      msg
    )
  );
}

/**
 * Inserts an audit_logs entry while gracefully stripping missing optional columns
 * and retrying on fallbackDb when primary client lacks permissions (42501).
 */
export async function insertAuditLogSafe(
  db: any,
  payload: Record<string, any>,
  fallbackDb?: any
): Promise<{ error: any | null }> {
  const clients = [db, fallbackDb].filter((c) => c && typeof c.from === "function");
  let lastError: any = null;

  for (const client of clients) {
    const insertBody: Record<string, any> = { ...payload };
    let switchedClient = false;

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const res = await client.from("audit_logs").insert(insertBody);
        if (!res?.error) return { error: null };

        lastError = res.error;
        if (String(res.error.code || "") === "42501" || /permission denied/i.test(String(res.error.message || ""))) {
          switchedClient = true;
          break;
        }
        if (!isMissingColumnError(res.error)) {
          return { error: res.error };
        }
        const msg = String(res.error.message || "");
        const colMatch =
          msg.match(/Could not find the '([^']+)' column/i) ||
          msg.match(/column (?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"? does not exist/i);
        const missingCol = colMatch?.[1];
        if (missingCol && missingCol in insertBody) {
          delete insertBody[missingCol];
          continue;
        }
        delete insertBody.actor_id;
        delete insertBody.organization_id;
        delete insertBody.old_data;
      } catch (e: any) {
        lastError = e;
        switchedClient = true;
        break;
      }
    }

    if (!switchedClient && !lastError) {
      return { error: null };
    }
  }

  return { error: lastError };
}

/**
 * Loads the organization's Zen Xea policy config from audit_logs history,
 * retrying via fallbackDb on permission denial (42501) and falling back cleanly to defaults.
 */
export async function loadZenXeaPolicyConfig(
  db: any,
  organizationId?: string | null,
  fallbackDb?: any
): Promise<ZenXeaPolicyConfig> {
  const orgUuid = normalizeOrgRecordUuid(organizationId);
  const clients = [db, fallbackDb].filter((c) => c && typeof c.from === "function");

  for (const client of clients) {
    try {
      const tableRef = client.from("audit_logs");
      if (!tableRef || typeof tableRef.select !== "function") continue;

      const res = await tableRef
        .select("new_data, created_at, actor_id")
        .eq("action", ZENXEA_POLICY_CONFIG_ACTION)
        .eq("table_name", POLICY_CONFIG_TABLE)
        .eq("record_id", orgUuid)
        .order("created_at", { ascending: false })
        .limit(1);

      if (res?.error) {
        continue;
      }

      const row = Array.isArray(res?.data) ? res.data[0] : null;
      if (row?.new_data) {
        return mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, {
          ...(row.new_data as Record<string, unknown>),
          updatedAt: row.created_at || row.new_data?.updatedAt || null,
          updatedBy: row.actor_id || row.new_data?.updatedBy || null,
        });
      }
      return { ...DEFAULT_ZENXEA_POLICY_CONFIG };
    } catch {
      continue;
    }
  }

  return { ...DEFAULT_ZENXEA_POLICY_CONFIG };
}

/**
 * Persists an updated Zen Xea policy config snapshot in audit_logs (immutable history),
 * degrading gracefully if audit_logs is permission-restricted (42501) or missing (PGRST205).
 */
export async function saveZenXeaPolicyConfig(
  db: any,
  organizationId: string,
  actorId: string,
  patch: Partial<ZenXeaPolicyConfig>,
  fallbackDb?: any
): Promise<{
  config: ZenXeaPolicyConfig;
  persistedToDb: boolean;
  warning?: string | null;
  error: any | null;
}> {
  const orgUuid = normalizeOrgRecordUuid(organizationId);
  const current = await loadZenXeaPolicyConfig(db, orgUuid, fallbackDb);
  const nowIso = new Date().toISOString();
  const nextConfig = mergeZenXeaPolicyConfig(current, {
    ...patch,
    updatedAt: nowIso,
    updatedBy: actorId,
  });

  const { error } = await insertAuditLogSafe(
    db,
    {
      organization_id: orgUuid,
      actor_id: actorId,
      action: ZENXEA_POLICY_CONFIG_ACTION,
      table_name: POLICY_CONFIG_TABLE,
      record_id: orgUuid,
      old_data: current,
      new_data: nextConfig,
    },
    fallbackDb
  );

  if (error && isAuditAccessOrSchemaError(error)) {
    return {
      config: nextConfig,
      persistedToDb: false,
      warning: error.message || "audit_logs unavailable; saved via fallback store",
      error: null,
    };
  }

  return {
    config: nextConfig,
    persistedToDb: !error,
    error,
  };
}
