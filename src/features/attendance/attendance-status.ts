export const DEFAULT_TARGET_MINUTES = 480;
export const DEFAULT_HALF_DAY_MINUTES = 240;

export type ResolvedAttendanceStatus =
  | "present"
  | "half_day"
  | "absent"
  | "holiday"
  | "weekend"
  | "leave"
  | "unrecorded";

export interface ResolveAttendanceDayStatusParams {
  totalMinutes: number;
  targetMinutes?: number | null;
  halfDayMinutes?: number | null;
  hasOpenSession?: boolean;
  hasAnySession?: boolean;
  existingStatus?: string | null;
  isHoliday?: boolean;
  isWeekend?: boolean;
}

/**
 * Resolves attendance day status from logged minutes and configured shift/policy thresholds:
 * - Present: totalMinutes >= targetMinutes (default 480m / 8h)
 * - Half Day: halfDayMinutes <= totalMinutes < targetMinutes (default 240m / 4h)
 * - Absent: completed sessions with totalMinutes < halfDayMinutes
 * - Unrecorded: active open session that has not yet reached halfDayMinutes
 */
export function resolveAttendanceDayStatus(
  params: ResolveAttendanceDayStatusParams
): ResolvedAttendanceStatus {
  const target =
    params.targetMinutes && params.targetMinutes > 0
      ? params.targetMinutes
      : DEFAULT_TARGET_MINUTES;
  const halfDay =
    params.halfDayMinutes && params.halfDayMinutes > 0
      ? params.halfDayMinutes
      : DEFAULT_HALF_DAY_MINUTES;
  const mins = Math.max(0, Number(params.totalMinutes) || 0);

  if (params.isHoliday || params.existingStatus === "holiday") {
    return "holiday";
  }
  if (params.existingStatus === "leave") {
    return "leave";
  }
  if (params.isWeekend && !params.hasAnySession && mins === 0) {
    return "weekend";
  }

  if (mins >= target) {
    return "present";
  }
  if (mins >= halfDay) {
    return "half_day";
  }

  if (params.hasOpenSession) {
    return "unrecorded";
  }
  if (params.hasAnySession || mins > 0) {
    return "absent";
  }
  if (params.isWeekend || params.existingStatus === "weekend") {
    return "weekend";
  }
  if (params.existingStatus === "absent") {
    return "absent";
  }

  return "unrecorded";
}
