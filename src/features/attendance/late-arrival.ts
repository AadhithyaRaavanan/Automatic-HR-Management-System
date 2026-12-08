import { format } from "date-fns";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { getEmployeeWorkDate } from "@/lib/date/timezone";
import {
  DEFAULT_ZENXEA_POLICY_CONFIG,
  ZenXeaPolicyConfig,
  insertAuditLogSafe,
  normalizeOrgRecordUuid,
} from "@/features/leave/policy-config";

export type LateArrivalResult =
  | "on_time"
  | "grace_used"
  | "hr_review"
  | "immediate_exception";

export type LateHrReviewStatus =
  | "not_required"
  | "pending"
  | "approved"
  | "excused"
  | "flagged";

export interface LateArrivalEventRecord {
  id: string;
  organization_id: string;
  employee_id: string;
  employee_name?: string | null;
  session_id: string | null;
  scheduled_start: string;
  scheduled_start_utc: string;
  actual_check_in: string;
  actual_check_in_local: string;
  timezone: string;
  minutes_late: number;
  local_date: string;
  local_month: string;
  occurrence_number: number;
  grace_occurrence_number: number | null;
  monthly_late_count: number;
  monthly_grace_allowance: number;
  grace_threshold_minutes: number;
  result: LateArrivalResult;
  result_label: string;
  hr_review_status: LateHrReviewStatus;
  hr_review_notes: string | null;
  hr_reviewed_by: string | null;
  hr_reviewed_by_name?: string | null;
  hr_reviewed_at: string | null;
  auto_leave_deducted: boolean;
  created_at: string;
}

export const LATE_ARRIVAL_EVENT_ACTION = "ATTENDANCE_LATE_EVENT";
export const LATE_ARRIVAL_REVIEW_ACTION = "ATTENDANCE_LATE_REVIEW_UPDATED";
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function formatLateArrivalResultLabel(result: LateArrivalResult): string {
  switch (result) {
    case "grace_used":
      return "Grace Used";
    case "hr_review":
      return "HR Review";
    case "immediate_exception":
      return "Immediate Late-Arrival Exception";
    default:
      return "On Time";
  }
}

export function normalizeTimezone(tz?: string | null): string {
  const clean = String(tz || "").trim();
  if (!clean) return "Asia/Kolkata";
  try {
    Intl.DateTimeFormat("en-US", { timeZone: clean }).format(new Date());
    return clean;
  } catch {
    return "Asia/Kolkata";
  }
}

/**
 * Pure late-arrival & monthly grace evaluation anchored strictly to the employee's
 * local timezone and local calendar month (YYYY-MM).
 *
 * Policy:
 * - Up to 15 min late (configurable): Grace Used for occurrences 1..3; HR Review from occurrence 4 onward.
 * - More than 15 min late: Immediate Late-Arrival Exception.
 * - Never auto-deducts leave unless explicitly enabled in policy config.
 */
export function evaluateLateArrival(params: {
  employeeId: string;
  organizationId?: string | null;
  sessionId?: string | null;
  checkInAt: Date | string;
  shiftStartTime?: string | null;
  shiftEndTime?: string | null;
  timezone?: string | null;
  existingMonthEvents?: LateArrivalEventRecord[];
  config?: Pick<
    ZenXeaPolicyConfig,
    "lateGraceThresholdMinutes" | "lateMonthlyGraceAllowance" | "lateAutoLeaveDeductionEnabled"
  >;
}): LateArrivalEventRecord {
  const {
    employeeId,
    organizationId,
    sessionId = null,
    checkInAt,
    shiftStartTime = "09:00:00",
    shiftEndTime = "17:00:00",
    timezone,
    existingMonthEvents = [],
    config = DEFAULT_ZENXEA_POLICY_CONFIG,
  } = params;

  const effectiveTz = normalizeTimezone(timezone || "Asia/Kolkata");
  const checkInDate = checkInAt instanceof Date ? checkInAt : new Date(checkInAt);
  const normalizedShiftStart = (shiftStartTime || "09:00:00").slice(0, 8);
  const paddedShiftStart =
    normalizedShiftStart.length === 5 ? `${normalizedShiftStart}:00` : normalizedShiftStart;

  const localDate = getEmployeeWorkDate(
    effectiveTz,
    checkInDate,
    paddedShiftStart,
    shiftEndTime || "17:00:00"
  );
  const localMonth = localDate.slice(0, 7);

  let scheduledStartUtc: Date;
  try {
    scheduledStartUtc = fromZonedTime(`${localDate}T${paddedShiftStart}`, effectiveTz);
  } catch {
    scheduledStartUtc = new Date(`${localDate}T${paddedShiftStart}Z`);
  }

  let actualCheckInLocal = "09:00:00";
  try {
    actualCheckInLocal = format(toZonedTime(checkInDate, effectiveTz), "HH:mm:ss");
  } catch {
    actualCheckInLocal = checkInDate.toISOString().slice(11, 19);
  }

  const diffMs = checkInDate.getTime() - scheduledStartUtc.getTime();
  const thresholdMins = Math.max(0, Number(config.lateGraceThresholdMinutes ?? 15));
  const graceAllowance = Math.max(0, Number(config.lateMonthlyGraceAllowance ?? 3));
  const thresholdMs = thresholdMins * 60_000;

  const minutesLate = diffMs <= 0 ? 0 : Math.max(1, Math.ceil(diffMs / 60_000));

  // Filter prior events strictly to the employee's local calendar month and avoid counting same date twice
  const priorMonthEvents = existingMonthEvents.filter(
    (ev) =>
      ev.employee_id === employeeId &&
      ev.local_month === localMonth &&
      ev.local_date !== localDate &&
      ev.result !== "on_time"
  );

  const priorGraceWindowCount = priorMonthEvents.filter(
    (ev) => ev.result === "grace_used" || ev.result === "hr_review"
  ).length;
  const priorTotalLateCount = priorMonthEvents.length;

  let result: LateArrivalResult = "on_time";
  let occurrenceNumber = 0;
  let graceOccurrenceNumber: number | null = null;
  let monthlyLateCount = priorTotalLateCount;
  let hrReviewStatus: LateHrReviewStatus = "not_required";

  if (diffMs > 0) {
    monthlyLateCount = priorTotalLateCount + 1;

    if (diffMs <= thresholdMs) {
      graceOccurrenceNumber = priorGraceWindowCount + 1;
      occurrenceNumber = graceOccurrenceNumber;

      if (graceOccurrenceNumber <= graceAllowance) {
        result = "grace_used";
        hrReviewStatus = "not_required";
      } else {
        result = "hr_review";
        hrReviewStatus = "pending";
      }
    } else {
      result = "immediate_exception";
      occurrenceNumber = monthlyLateCount;
      graceOccurrenceNumber = null;
      hrReviewStatus = "pending";
    }
  }

  const nowIso = checkInDate.toISOString();
  return {
    id: sessionId || `late-${employeeId}-${localDate}`,
    organization_id: normalizeOrgRecordUuid(organizationId),
    employee_id: employeeId,
    session_id: sessionId,
    scheduled_start: paddedShiftStart,
    scheduled_start_utc: scheduledStartUtc.toISOString(),
    actual_check_in: nowIso,
    actual_check_in_local: actualCheckInLocal,
    timezone: effectiveTz,
    minutes_late: minutesLate,
    local_date: localDate,
    local_month: localMonth,
    occurrence_number: occurrenceNumber,
    grace_occurrence_number: graceOccurrenceNumber,
    monthly_late_count: monthlyLateCount,
    monthly_grace_allowance: graceAllowance,
    grace_threshold_minutes: thresholdMins,
    result,
    result_label: formatLateArrivalResultLabel(result),
    hr_review_status: hrReviewStatus,
    hr_review_notes: null,
    hr_reviewed_by: null,
    hr_reviewed_at: null,
    // Spec: Never auto-deduct leave for late arrivals unless explicitly configured
    auto_leave_deducted: false,
    created_at: nowIso,
  };
}

/**
 * Loads late arrival events from immutable audit_logs (merging latest HR review snapshots cleanly).
 */
export async function listLateArrivalEvents(
  db: any,
  opts: {
    organizationId?: string | null;
    employeeId?: string | null;
    localMonth?: string | null;
    limit?: number;
  }
): Promise<LateArrivalEventRecord[]> {
  try {
    if (!db || typeof db.from !== "function") return [];
    const auditRef = db.from("audit_logs");
    if (!auditRef || typeof auditRef.select !== "function") return [];

    let eventsQuery = auditRef
      .select("id, organization_id, record_id, new_data, created_at")
      .eq("action", LATE_ARRIVAL_EVENT_ACTION)
      .order("created_at", { ascending: false })
      .limit(opts.limit || 200);

    if (opts.organizationId && UUID_REGEX.test(opts.organizationId)) {
      eventsQuery = eventsQuery.eq("organization_id", opts.organizationId);
    }
    if (opts.employeeId) {
      eventsQuery = eventsQuery.contains("new_data", { employee_id: opts.employeeId });
    }
    if (opts.localMonth) {
      eventsQuery = eventsQuery.contains("new_data", { local_month: opts.localMonth });
    }

    const [eventsRes, reviewsRes] = await Promise.all([
      eventsQuery,
      (async () => {
        try {
          let rq = db
            .from("audit_logs")
            .select("record_id, new_data, created_at")
            .eq("action", LATE_ARRIVAL_REVIEW_ACTION)
            .order("created_at", { ascending: false })
            .limit(200);
          if (opts.organizationId && UUID_REGEX.test(opts.organizationId)) {
            rq = rq.eq("organization_id", opts.organizationId);
          }
          return await rq;
        } catch {
          return { data: [] };
        }
      })(),
    ]);

    const reviewByEventId = new Map<string, any>();
    for (const r of (reviewsRes?.data || []) as any[]) {
      const eventId = r?.new_data?.event_id || r?.record_id;
      if (eventId && !reviewByEventId.has(eventId)) {
        reviewByEventId.set(eventId, r.new_data);
      }
    }

    const dedupByEmpDate = new Map<string, LateArrivalEventRecord>();
    for (const row of (eventsRes?.data || []) as any[]) {
      const d = row?.new_data;
      if (!d || typeof d !== "object") continue;
      const key = `${d.employee_id}:${d.local_date}`;
      if (dedupByEmpDate.has(key)) continue;

      const eventId = String(d.id || row.record_id || row.id);
      const rev = reviewByEventId.get(eventId) || reviewByEventId.get(String(row.id));

      dedupByEmpDate.set(key, {
        ...d,
        id: eventId,
        hr_review_status: rev?.hr_review_status || d.hr_review_status || "not_required",
        hr_review_notes: rev?.hr_review_notes ?? d.hr_review_notes ?? null,
        hr_reviewed_by: rev?.hr_reviewed_by ?? d.hr_reviewed_by ?? null,
        hr_reviewed_by_name: rev?.hr_reviewed_by_name ?? d.hr_reviewed_by_name ?? null,
        hr_reviewed_at: rev?.hr_reviewed_at ?? d.hr_reviewed_at ?? null,
        auto_leave_deducted: Boolean(d.auto_leave_deducted),
      } as LateArrivalEventRecord);
    }

    return Array.from(dedupByEmpDate.values());
  } catch {
    return [];
  }
}

/**
 * Evaluates and records a check-in's late-arrival metadata safely on first punch of the employee's local day.
 * Never throws or blocks check-in on schema differences.
 */
export async function recordCheckInLateArrival(params: {
  db: any;
  employeeId: string;
  organizationId: string;
  sessionId: string;
  checkInAt: Date;
  shiftStartTime: string;
  shiftEndTime: string;
  timezone: string;
  config: ZenXeaPolicyConfig;
}): Promise<LateArrivalEventRecord | null> {
  const {
    db,
    employeeId,
    organizationId,
    sessionId,
    checkInAt,
    shiftStartTime,
    shiftEndTime,
    timezone,
    config,
  } = params;

  try {
    const effectiveTz = normalizeTimezone(timezone);
    const localDate = getEmployeeWorkDate(effectiveTz, checkInAt, shiftStartTime, shiftEndTime);
    const localMonth = localDate.slice(0, 7);

    const existingMonthEvents = await listLateArrivalEvents(db, {
      organizationId,
      employeeId,
      localMonth,
      limit: 100,
    });

    // If an event already exists for this employee on this local_date (e.g., break/split session check-in #2), return existing!
    const existingToday = existingMonthEvents.find(
      (ev) => ev.employee_id === employeeId && ev.local_date === localDate
    );
    if (existingToday) {
      return existingToday;
    }

    const evaluation = evaluateLateArrival({
      employeeId,
      organizationId,
      sessionId,
      checkInAt,
      shiftStartTime,
      shiftEndTime,
      timezone: effectiveTz,
      existingMonthEvents,
      config,
    });

    const orgUuid = normalizeOrgRecordUuid(organizationId);
    const recordUuid = UUID_REGEX.test(sessionId)
      ? sessionId
      : UUID_REGEX.test(employeeId)
      ? employeeId
      : orgUuid;

    await insertAuditLogSafe(db, {
      organization_id: orgUuid,
      actor_id: UUID_REGEX.test(employeeId) ? employeeId : null,
      action: LATE_ARRIVAL_EVENT_ACTION,
      table_name: "attendance_sessions",
      record_id: recordUuid,
      new_data: evaluation,
    });

    // Best-effort flag sync on attendance_days without breaking missing-column schemas.
    // Only mark is_late=true when the check-in actually exceeded the grace policy (immediate_exception or hr_review).
    const isActuallyLate =
      evaluation.result === "immediate_exception" || evaluation.result === "hr_review";
    try {
      await db
        .from("attendance_days")
        .update({ is_late: isActuallyLate })
        .eq("employee_id", employeeId)
        .eq("work_date", localDate);
    } catch {}

    return evaluation;
  } catch {
    return null;
  }
}

/**
 * Records an immutable HR review update for a late arrival event without overwriting past arrival metadata.
 */
export async function updateLateArrivalHrReview(params: {
  db: any;
  fallbackDb?: any;
  organizationId: string;
  eventId: string;
  actorId: string;
  actorName?: string | null;
  hrReviewStatus: Exclude<LateHrReviewStatus, "not_required">;
  hrReviewNotes: string;
}): Promise<{ ok: boolean; error?: string; review?: Record<string, any> }> {
  const {
    db,
    fallbackDb,
    organizationId,
    eventId,
    actorId,
    actorName = null,
    hrReviewStatus,
    hrReviewNotes,
  } = params;

  const orgUuid = normalizeOrgRecordUuid(organizationId);
  const recordUuid = UUID_REGEX.test(eventId) ? eventId : orgUuid;
  const nowIso = new Date().toISOString();

  const reviewPayload = {
    event_id: eventId,
    hr_review_status: hrReviewStatus,
    hr_review_notes: hrReviewNotes.trim(),
    hr_reviewed_by: actorId,
    hr_reviewed_by_name: actorName || null,
    hr_reviewed_at: nowIso,
  };

  const { error } = await insertAuditLogSafe(
    db,
    {
      organization_id: orgUuid,
      actor_id: UUID_REGEX.test(actorId) ? actorId : null,
      action: LATE_ARRIVAL_REVIEW_ACTION,
      table_name: "attendance_sessions",
      record_id: recordUuid,
      new_data: reviewPayload,
    },
    fallbackDb
  );

  if (error) {
    return { ok: false, error: error.message || "Failed to save HR review" };
  }

  return { ok: true, review: reviewPayload };
}
