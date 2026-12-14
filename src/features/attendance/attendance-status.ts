export const DEFAULT_TARGET_MINUTES = 480;
export const DEFAULT_HALF_DAY_MINUTES = 240;
export const DEFAULT_PRESENT_GRACE_MINUTES = 15;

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
  graceMinutes?: number | null;
  hasOpenSession?: boolean;
  hasAnySession?: boolean;
  existingStatus?: string | null;
  isHoliday?: boolean;
  isWeekend?: boolean;
}

/**
 * Resolves attendance day status from logged minutes and configured shift/policy thresholds:
 * - Present: totalMinutes >= max(halfDay + 1, targetMinutes - graceMinutes) (default 465m / 7h45m on an 8h shift)
 * - Unrecorded: active open session that has not yet reached the present threshold (never prematurely marked half_day)
 * - Half Day: completed sessions with halfDayMinutes <= totalMinutes < presentThreshold (default 240m / 4h)
 * - Absent: completed sessions with totalMinutes < halfDayMinutes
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
  const grace =
    params.graceMinutes !== undefined && params.graceMinutes !== null
      ? Math.max(0, Number(params.graceMinutes) || 0)
      : DEFAULT_PRESENT_GRACE_MINUTES;
  const presentThreshold = Math.max(halfDay + 1, target - grace);
  const mins = Math.max(0, Number(params.totalMinutes) || 0);

  if (params.isHoliday || params.existingStatus === "holiday") {
    return "holiday";
  }
  if (params.existingStatus === "leave") {
    return "leave";
  }

  if (mins >= presentThreshold || (params.existingStatus === "present" && !params.hasOpenSession)) {
    return "present";
  }
  if (params.hasOpenSession) {
    return "unrecorded";
  }
  if (mins >= halfDay || params.existingStatus === "half_day") {
    return "half_day";
  }

  if (params.isWeekend && !params.hasAnySession && mins === 0) {
    return "weekend";
  }
  if (params.isWeekend || params.existingStatus === "weekend") {
    return "weekend";
  }
  if (params.hasAnySession || mins > 0) {
    return "absent";
  }
  if (params.existingStatus === "absent") {
    return "absent";
  }

  return "unrecorded";
}
