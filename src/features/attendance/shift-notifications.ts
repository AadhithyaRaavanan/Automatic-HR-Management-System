import "server-only";

import { getEmployeeWorkDate, localDateTimeToUtcIso } from "@/lib/date/timezone";
import { notify } from "@/features/notifications/notify";

export type ShiftNotificationKind =
  | "shift_starting_soon"
  | "shift_late"
  | "shift_ending_soon"
  | "shift_ended";

export interface SentShiftNotification {
  employeeId: string;
  kind: ShiftNotificationKind;
  title: string;
  body: string;
  dedupeKey: string;
  emailRequested: boolean;
}

export interface ProcessShiftNotificationsResult {
  checkedCount: number;
  sent: SentShiftNotification[];
}

function parseMinutesFromTime(timeStr: string | null | undefined, fallbackMins: number): number {
  if (!timeStr) return fallbackMins;
  const parts = timeStr.split(":").map(Number);
  const h = Number.isFinite(parts[0]) ? parts[0] : Math.floor(fallbackMins / 60);
  const m = Number.isFinite(parts[1]) ? parts[1] : fallbackMins % 60;
  return h * 60 + m;
}

async function resolveOrgGraceMinutes(adminClient: any, organizationId: string | null): Promise<number> {
  if (!organizationId) return 15;
  try {
    const { data } = await adminClient
      .from("attendance_policies")
      .select("grace_minutes")
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (typeof data?.grace_minutes === "number" && data.grace_minutes >= 0) {
      return data.grace_minutes;
    }
  } catch {}
  return 15;
}

async function isEmployeeOnApprovedFullLeave(
  adminClient: any,
  employeeId: string,
  workDate: string
): Promise<boolean> {
  try {
    const query = adminClient
      .from("leave_requests")
      .select("id")
      .eq("employee_id", employeeId)
      .eq("status", "approved")
      .eq("day_part", "full")
      .lte("start_date", workDate)
      .gte("end_date", workDate);
    if (typeof query?.limit === "function") {
      const { data } = await query.limit(1).maybeSingle();
      return Boolean(data?.id);
    }
    return false;
  } catch {
    return false;
  }
}

async function isCompanyDayOff(
  adminClient: any,
  organizationId: string | null,
  workDate: string
): Promise<boolean> {
  try {
    let query = adminClient.from("company_days_off").select("id").eq("date", workDate);
    if (organizationId && typeof query?.eq === "function") {
      query = query.eq("organization_id", organizationId);
    }
    if (typeof query?.limit === "function") {
      const { data } = await query.limit(1).maybeSingle();
      return Boolean(data?.id);
    }
    return false;
  } catch {
    return false;
  }
}

function isSundayDate(workDate: string): boolean {
  const [y, m, d] = workDate.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return false;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0;
}

async function hasExistingNotification(
  adminClient: any,
  userId: string,
  dedupeKey: string
): Promise<boolean> {
  try {
    const { data } = await adminClient
      .from("notifications")
      .select("id")
      .eq("user_id", userId)
      .eq("dedupe_key", dedupeKey)
      .limit(1)
      .maybeSingle();
    return Boolean(data?.id);
  } catch {
    return false;
  }
}

/**
 * Evaluates shift-based notifications & emails:
 * 1. 2 mins before shift start (not checked in): in-app + email "You should log in soon"
 * 2. After shift start + excused grace_minutes (not checked in): in-app + email "You are late"
 * 3. 2 mins before shift end (still checked in): in-app notification that shift is about to end
 * 4. 5 mins after shift end (still checked in): in-app notification that shift is over (timer keeps running)
 */
export async function processShiftNotifications(options: {
  adminClient: any;
  employeeId?: string;
  organizationId?: string;
  now?: Date;
}): Promise<ProcessShiftNotificationsResult> {
  const { adminClient, employeeId, organizationId, now = new Date() } = options;
  const nowMs = now.getTime();
  const sent: SentShiftNotification[] = [];

  let empQuery = adminClient
    .from("employees")
    .select("id, organization_id, full_name, email, timezone, shift_start_time, shift_end_time, status")
    .eq("status", "active");

  if (employeeId) empQuery = empQuery.eq("id", employeeId);
  if (organizationId) empQuery = empQuery.eq("organization_id", organizationId);

  const { data: employees, error: empErr } = await empQuery;
  if (empErr || !Array.isArray(employees) || employees.length === 0) {
    return { checkedCount: 0, sent: [] };
  }

  const graceCache = new Map<string, number>();
  const holidayCache = new Map<string, boolean>();

  for (const emp of employees) {
    if (!emp?.id) continue;

    let shiftStartTime: string | null = emp.shift_start_time || null;
    let shiftEndTime: string | null = emp.shift_end_time || null;

    if ((!shiftStartTime || !shiftEndTime) && emp.organization_id) {
      try {
        const { data: mem } = await adminClient
          .from("organization_members")
          .select("shift_start_time, shift_end_time")
          .eq("user_id", emp.id)
          .eq("organization_id", emp.organization_id)
          .eq("status", "active")
          .maybeSingle();
        shiftStartTime = shiftStartTime || mem?.shift_start_time || null;
        shiftEndTime = shiftEndTime || mem?.shift_end_time || null;
      } catch {}
    }

    shiftStartTime = shiftStartTime || "09:00:00";
    shiftEndTime = shiftEndTime || "17:00:00";

    const timezone = emp.timezone || "Asia/Kolkata";
    const workDate = getEmployeeWorkDate(timezone, now, shiftStartTime, shiftEndTime);

    const startMins = parseMinutesFromTime(shiftStartTime, 9 * 60);
    const endMins = parseMinutesFromTime(shiftEndTime, 17 * 60);
    const shiftDurationMins = endMins <= startMins ? endMins + 1440 - startMins : endMins - startMins;

    const shiftStartUtcMs = Date.parse(localDateTimeToUtcIso(workDate, shiftStartTime, timezone));
    if (!Number.isFinite(shiftStartUtcMs)) continue;

    const shiftEndUtcMs = shiftStartUtcMs + shiftDurationMins * 60_000;

    const orgKey = emp.organization_id || "__default__";
    const orgDayOffKey = `${orgKey}:${workDate}`;
    let dayOff = holidayCache.get(orgDayOffKey);
    if (dayOff === undefined) {
      dayOff = isSundayDate(workDate) || (await isCompanyDayOff(adminClient, emp.organization_id || null, workDate));
      holidayCache.set(orgDayOffKey, dayOff);
    }

    let graceMinutes = graceCache.get(orgKey);
    if (graceMinutes === undefined) {
      graceMinutes = await resolveOrgGraceMinutes(adminClient, emp.organization_id || null);
      graceCache.set(orgKey, graceMinutes);
    }

    const preStartMs = shiftStartUtcMs - 2 * 60_000;
    const lateMs = shiftStartUtcMs + graceMinutes * 60_000;
    const preEndMs = shiftEndUtcMs - 2 * 60_000;
    const postEndMs = shiftEndUtcMs + 5 * 60_000;

    const { data: sessions } = await adminClient
      .from("attendance_sessions")
      .select("id, check_out_at")
      .eq("employee_id", emp.id)
      .eq("work_date", workDate);

    const sessionList = Array.isArray(sessions) ? sessions : [];
    const openSession = sessionList.find((s: any) => !s.check_out_at) || null;
    const hasAnySessionToday = sessionList.length > 0;

    const startShort = shiftStartTime.slice(0, 5);
    const endShort = shiftEndTime.slice(0, 5);

    if (!hasAnySessionToday) {
      if (dayOff || (await isEmployeeOnApprovedFullLeave(adminClient, emp.id, workDate))) {
        continue;
      }
      if (nowMs >= preStartMs && nowMs < lateMs) {
        const dedupeKey = `shift-starting-soon:${emp.id}:${workDate}`;
        if (!(await hasExistingNotification(adminClient, emp.id, dedupeKey))) {
          const title = "Shift Starting Soon";
          const body = `You should log in soon. Your shift starts at ${startShort}.`;
          await notify({
            userIds: [emp.id],
            organizationId: emp.organization_id,
            type: "reminder",
            typeGroup: "reminders",
            title,
            body,
            link: "/",
            entityType: "attendance_days",
            dedupeKey,
            forceEmail: true,
          });
          sent.push({
            employeeId: emp.id,
            kind: "shift_starting_soon",
            title,
            body,
            dedupeKey,
            emailRequested: true,
          });
        }
      } else if (nowMs >= lateMs && nowMs < shiftEndUtcMs) {
        const dedupeKey = `shift-late:${emp.id}:${workDate}`;
        if (!(await hasExistingNotification(adminClient, emp.id, dedupeKey))) {
          const title = "You Are Late";
          const body = `You are late for your shift (started at ${startShort}, excused grace of ${graceMinutes} mins has passed). Please check in now.`;
          await notify({
            userIds: [emp.id],
            organizationId: emp.organization_id,
            type: "reminder_shift_missed_checkin",
            typeGroup: "reminders",
            title,
            body,
            link: "/",
            entityType: "attendance_days",
            dedupeKey,
            forceEmail: true,
          });
          sent.push({
            employeeId: emp.id,
            kind: "shift_late",
            title,
            body,
            dedupeKey,
            emailRequested: true,
          });
        }
      }
    } else if (openSession) {
      if (nowMs >= preEndMs && nowMs < postEndMs) {
        const dedupeKey = `shift-ending-soon:${emp.id}:${workDate}`;
        if (!(await hasExistingNotification(adminClient, emp.id, dedupeKey))) {
          const title = "Shift Ending Soon";
          const body = `Your shift is about to be over in 2 minutes (at ${endShort}). Your timer will keep running until you check out.`;
          await notify({
            userIds: [emp.id],
            organizationId: emp.organization_id,
            type: "reminder",
            typeGroup: "reminders",
            title,
            body,
            link: "/",
            entityType: "attendance_sessions",
            entityId: openSession.id,
            dedupeKey,
            forceEmail: false,
          });
          sent.push({
            employeeId: emp.id,
            kind: "shift_ending_soon",
            title,
            body,
            dedupeKey,
            emailRequested: false,
          });
        }
      } else if (nowMs >= postEndMs) {
        const dedupeKey = `shift-ended-5m:${emp.id}:${workDate}`;
        if (!(await hasExistingNotification(adminClient, emp.id, dedupeKey))) {
          const title = "Shift Is Over";
          const body = `Your shift ended 5 minutes ago (at ${endShort}). Your timer is still running until you check out.`;
          await notify({
            userIds: [emp.id],
            organizationId: emp.organization_id,
            type: "reminder_shift_late_checkout",
            typeGroup: "reminders",
            title,
            body,
            link: "/",
            entityType: "attendance_sessions",
            entityId: openSession.id,
            dedupeKey,
            forceEmail: false,
          });
          sent.push({
            employeeId: emp.id,
            kind: "shift_ended",
            title,
            body,
            dedupeKey,
            emailRequested: false,
          });
        }
      }
    }
  }

  return { checkedCount: employees.length, sent };
}
