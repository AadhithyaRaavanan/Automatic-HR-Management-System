import { parseNoteBreaks } from "@/features/attendance/break-note";
import { getEmployeeWorkDate } from "@/lib/date/timezone";

export interface RawAttendanceSession {
  id: string;
  employee_id?: string;
  work_date?: string | null;
  check_in_at: string;
  check_out_at: string | null;
  source?: string | null;
  note?: string | null;
}

/**
 * Computes worked minutes for a completed or currently active (check_out_at === null)
 * attendance session, subtracting completed and currently active breaks stored in `note`.
 */
export function computeSessionWorkedMinutes(
  session: Pick<RawAttendanceSession, "check_in_at" | "check_out_at" | "note">,
  nowMs: number = Date.now()
): number {
  const startMs = new Date(session.check_in_at).getTime();
  if (!Number.isFinite(startMs)) return 0;

  const endMs = session.check_out_at
    ? new Date(session.check_out_at).getTime()
    : nowMs;
  if (!Number.isFinite(endMs) || endMs <= startMs) return 0;

  const grossSec = Math.floor((endMs - startMs) / 1000);
  const noteState = parseNoteBreaks(session.note || null);

  let breakSec = 0;
  for (const b of noteState.breaks) {
    if (!b?.startTime) continue;
    const bStartMs = new Date(b.startTime).getTime();
    if (!Number.isFinite(bStartMs)) continue;

    if (b.status === "completed" && b.endTime) {
      const bEndMs = new Date(b.endTime).getTime();
      if (Number.isFinite(bEndMs) && bEndMs > bStartMs) {
        breakSec += Math.floor((bEndMs - bStartMs) / 1000);
      }
    } else if (b.status === "active" && !session.check_out_at) {
      if (nowMs > bStartMs) {
        breakSec += Math.floor((nowMs - bStartMs) / 1000);
      }
    }
  }

  return Math.max(0, Math.floor((grossSec - breakSec) / 60));
}

/**
 * Normalizes a session's work date (YYYY-MM-DD) in the employee's declared timezone.
 * Active sessions and cross-UTC midnight punches resolve strictly against `timezone`
 * (e.g. Asia/Kolkata) so calendar day buckets match the dashboard timer.
 */
export function resolveSessionDateKey(
  session: Pick<RawAttendanceSession, "work_date" | "check_in_at" | "check_out_at">,
  timezone: string = "Asia/Kolkata",
  shiftStartTime?: string,
  shiftEndTime?: string
): string {
  const effectiveTz = !timezone || timezone === "UTC" ? "Asia/Kolkata" : timezone;
  if (session.check_in_at) {
    const checkInDate = new Date(session.check_in_at);
    if (Number.isFinite(checkInDate.getTime())) {
      const zonedKey = getEmployeeWorkDate(
        effectiveTz,
        checkInDate,
        shiftStartTime,
        shiftEndTime
      );
      if (!session.work_date || !session.check_out_at) {
        return zonedKey;
      }
      // If DB work_date matches raw UTC date instead of local timezone date, prefer zonedKey
      const utcKey = checkInDate.toISOString().slice(0, 10);
      if (session.work_date === utcKey && utcKey !== zonedKey) {
        return zonedKey;
      }
      return session.work_date;
    }
  }
  return session.work_date || getEmployeeWorkDate(effectiveTz);
}
