"use client";

import * as React from "react";
import { AppShell, useAppSession } from "@/components/shell/app-shell";
import { BentoGrid } from "@/components/bento/bento-grid";
import { BentoCard } from "@/components/bento/bento-card";
import { StatusPill } from "@/components/shared/status-pill";
import { EmptyState } from "@/components/shared/empty-state";
import { StatCard } from "@/features/attendance/components/stat-card";
import { RequestModal } from "@/features/requests/components/request-modal";
import { useSubmitRegularization } from "@/features/requests/hooks/use-regularizations";
import { useOptionalAttendanceContext } from "@/features/attendance/context/attendance-context";
import {
  computeSessionWorkedMinutes,
  resolveSessionDateKey,
} from "@/features/attendance/session-intervals";
import { parseNoteBreaks, ParsedBreakItem } from "@/features/attendance/break-note";
import { createClient } from "@/lib/supabase/client";
import { formatDurationMinutes, formatTimeInTimezone, getEmployeeWorkDate, isLateArrival, parseUtcTimestampMs } from "@/lib/date/timezone";
import { getTamilMonthInfo, resolveTamilHolidayName } from "@/lib/date/holidays-tn";
import {
  DEFAULT_HALF_DAY_MINUTES,
  DEFAULT_TARGET_MINUTES,
  resolveAttendanceDayStatus,
} from "@/features/attendance/attendance-status";
import { AttendanceDayStatus, SessionSource } from "@/types/database.types";
import {
  Clock,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  Lock,
  PlusCircle,
  CheckCircle2,
  Calendar,
  CalendarDays,
  Coffee,
  Utensils,
  LogIn,
  LogOut,
  Radio,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { isDemoModeEnabled } from "@/lib/config/demo";
import {
  getStoredAttendanceSessions,
  getStoredAttendanceDays,
} from "@/lib/storage/demo-store";

interface CalendarDayRow {
  dateKey: string;
  dayNumber: number;
  status: AttendanceDayStatus | "unrecorded";
  totalMinutes: number;
  isLate: boolean;
  locked: boolean;
  hasOpenSession: boolean;
  holidayName?: string;
  holidayLocalName?: string | null;
  holidayRegion?: string;
  birthdays?: Array<{ id: string; name: string }>;
  sessions: Array<{
    id: string;
    checkIn: string;
    checkOut: string | null;
    duration: number;
    source: SessionSource;
    breaks?: ParsedBreakItem[];
  }>;
}

function formatLiveHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function AttendanceCalendarContent() {
  const { userId, userRole, timezone, organizationId } = useAppSession();
  const attendanceCtx = useOptionalAttendanceContext();
  const supabase = React.useMemo(() => createClient(), []);
  const now = new Date();
  const [selectedMonth, setSelectedMonth] = React.useState(now.getMonth() + 1);
  const [selectedYear, setSelectedYear] = React.useState(now.getFullYear());
  const [selectedEmployeeId, setSelectedEmployeeId] = React.useState<string>("");
  const [calendarEmployees, setCalendarEmployees] = React.useState<Array<{
    id: string;
    user_id?: string;
    full_name: string;
    email: string;
    role?: string;
    department?: string;
    job_title?: string;
  }>>([]);
  const [targetEmployee, setTargetEmployee] = React.useState<any>(null);
  const [rawCalendarPayload, setRawCalendarPayload] = React.useState<{
    days: any[];
    sessions: any[];
    liveSessions: any[];
    serverTodayKey?: string;
    serverNowOffsetMs?: number;
    holidays: any[];
    nextHoliday?: { date: string; name: string };
    birthdays: any[];
    callerRole?: string;
    policy?: { targetMinutes?: number; halfDayMinutes?: number; graceMinutes?: number; shiftStartTime?: string; maxBreakMinutes?: number };
  }>({ days: [], sessions: [], liveSessions: [], holidays: [], birthdays: [] });
  const hasSyncedServerMonthRef = React.useRef(false);
  const requestSeqRef = React.useRef(0);
  const inFlightRef = React.useRef(false);
  const selectionKey = JSON.stringify([organizationId, selectedEmployeeId, selectedYear, selectedMonth]);
  const [loadedSelection, setLoadedSelection] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [calendarError, setCalendarError] = React.useState<string | null>(null);
  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());
  const [selectedDayKey, setSelectedDayKey] = React.useState<string>(() =>
    getEmployeeWorkDate(timezone || "Asia/Kolkata")
  );
  const [requestModalOpen, setRequestModalOpen] = React.useState(false);
  const submitRegularizationMutation = useSubmitRegularization();

  const loadMonthData = React.useCallback(async (silent = false) => {
    if (silent && inFlightRef.current) return;
    inFlightRef.current = true;
    const seq = ++requestSeqRef.current;
    if (!silent) {
      setLoading(true);
      setCalendarError(null);
    }
    let daysList: any[] = [];
    let sessList: any[] = [];
    let liveSessList: any[] = [];
    let serverTodayKeyInfo: string | undefined = undefined;
    let serverNowOffsetMsInfo: number = 0;
    let holidayList: any[] = [];
    let nextHoliday: { date: string; name: string } | undefined;
    let birthdayList: any[] = [];
    let callerRoleInfo: string | undefined = undefined;
    let policyInfo: { targetMinutes?: number; halfDayMinutes?: number; graceMinutes?: number; shiftStartTime?: string; maxBreakMinutes?: number } | undefined = undefined;

    try {
      const qParams = new URLSearchParams({
        month: String(selectedMonth),
        year: String(selectedYear),
      });
      qParams.set("roster", "directory");
      if (selectedEmployeeId) {
        qParams.set("employeeId", selectedEmployeeId);
      }

      const res = await fetch(`/api/attendance/calendar?${qParams.toString()}`, {
        cache: "no-store",
        headers: organizationId ? { "x-organization-id": organizationId } : undefined,
      });
      if (res.ok) {
        const calData = await res.json();
        if (seq !== requestSeqRef.current) return;
        setCalendarError(null);
        setLoadedSelection(selectionKey);
        if (calData.targetEmployee) {
          setTargetEmployee(calData.targetEmployee);
        }
        if (Array.isArray(calData.accessibleEmployees)) {
          setCalendarEmployees(calData.accessibleEmployees);
        }
        daysList = calData.days || [];
        sessList = calData.sessions || [];
        liveSessList = calData.liveSessions || [];
        serverTodayKeyInfo = calData.serverTodayKey;
        if (calData.serverNowIso) {
          const srvMs = new Date(calData.serverNowIso).getTime();
          if (Number.isFinite(srvMs)) {
            serverNowOffsetMsInfo = srvMs - Date.now();
          }
        }
        holidayList = calData.holidays || [];
        nextHoliday = calData.nextHoliday ?? undefined;
        birthdayList = calData.birthdays || [];
        if (calData.callerRole) callerRoleInfo = calData.callerRole;
        if (calData.policy) policyInfo = calData.policy;

        if (!hasSyncedServerMonthRef.current && serverTodayKeyInfo) {
          hasSyncedServerMonthRef.current = true;
          const [sYear, sMonth] = serverTodayKeyInfo.split("-").map(Number);
          if (sYear && sMonth && (sYear !== selectedYear || sMonth !== selectedMonth)) {
            setSelectedYear(sYear);
            setSelectedMonth(sMonth);
            setSelectedDayKey(serverTodayKeyInfo);
          }
        }
      } else {
        const errBody = await res.json().catch(() => ({}));
        if (seq !== requestSeqRef.current) return;
        setCalendarError(
          `Attendance API error (${res.status}): ${errBody?.error || res.statusText || "Request failed"}`
        );
      }
    } catch (err: any) {
      if (seq === requestSeqRef.current) {
        setCalendarError(`Attendance fetch error: ${err?.message || "Network error"}`);
      }
    }
    if (seq !== requestSeqRef.current) return;

    setRawCalendarPayload({
      days: daysList,
      sessions: sessList,
      liveSessions: liveSessList,
      serverTodayKey: serverTodayKeyInfo,
      serverNowOffsetMs: serverNowOffsetMsInfo,
      holidays: holidayList,
      nextHoliday,
      birthdays: birthdayList,
      callerRole: callerRoleInfo,
      policy: policyInfo,
    });
    setNowMs(Date.now());
    setSelectedDayKey((prev) =>
      prev.startsWith(`${selectedYear}-${String(selectedMonth).padStart(2, "0")}`)
        ? prev
        : `${selectedYear}-${String(selectedMonth).padStart(2, "0")}-01`
    );
    inFlightRef.current = false;
    setLoading(false);
  }, [selectedYear, selectedMonth, selectedEmployeeId, organizationId, selectionKey]);

  React.useEffect(() => {
    loadMonthData();
    const handleStorageChange = () => loadMonthData(true);
    window.addEventListener("remotehr_storage_change", handleStorageChange);
    return () => {
      requestSeqRef.current++;
      inFlightRef.current = false;
      window.removeEventListener("remotehr_storage_change", handleStorageChange);
    };
  }, [loadMonthData]);

  const effectiveTz = React.useMemo(() => {
    const tz = targetEmployee?.timezone || timezone || "Asia/Kolkata";
    return tz === "UTC" ? "Asia/Kolkata" : tz;
  }, [targetEmployee?.timezone, timezone]);

  const isAdminOrHr =
    userRole === "admin" ||
    userRole === "hr" ||
    rawCalendarPayload.callerRole === "admin" ||
    rawCalendarPayload.callerRole === "hr";
  const [directoryEmployees, setDirectoryEmployees] = React.useState<typeof calendarEmployees>([]);
  const [directoryError, setDirectoryError] = React.useState(false);
  const [directoryAttempt, retryDirectory] = React.useReducer(n => n + 1, 0);
  React.useEffect(() => {
    if (!isAdminOrHr || !organizationId) return;
    const controller = new AbortController();
    setDirectoryError(false);
    async function loadDirectory() {
      try {
        const response = await fetch("/api/employees?view=attendance", {
          cache: "no-store",
          headers: { "x-organization-id": organizationId! },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const { employees } = await response.json();
        if (!Array.isArray(employees)) throw new Error();
        if (!controller.signal.aborted) setDirectoryEmployees(employees);
      } catch {
        if (!controller.signal.aborted) setDirectoryError(true);
      }
    }
    void loadDirectory();
    return () => controller.abort();
  }, [isAdminOrHr, organizationId, directoryAttempt]);
  const accessibleEmployees = isAdminOrHr ? directoryEmployees : calendarEmployees;
  const monitoredEmployeeId = selectedEmployeeId || userId;
  const isViewingSelf = !selectedEmployeeId || selectedEmployeeId === userId;
  const canMonitor = isViewingSelf || isAdminOrHr || userRole === "manager" || rawCalendarPayload.callerRole === "manager";
  const activeDashboardSession = isViewingSelf ? attendanceCtx?.activeSession || null : null;

  const hasAnyOpenSession = React.useMemo(() => {
    if (activeDashboardSession && !activeDashboardSession.check_out_at) return true;
    if (rawCalendarPayload.liveSessions.some((s: any) => !s.check_out_at)) return true;
    return rawCalendarPayload.sessions.some((s: any) => !s.check_out_at);
  }, [activeDashboardSession, rawCalendarPayload.liveSessions, rawCalendarPayload.sessions]);

  React.useEffect(() => {
    if (!hasAnyOpenSession && !canMonitor) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => clearInterval(timer);
  }, [hasAnyOpenSession, canMonitor]);

  // Live attendance: silent 10s poll (paused when hidden) + Supabase Realtime
  React.useEffect(() => {
    if (!canMonitor || !monitoredEmployeeId) return;

    const refreshQuietly = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      loadMonthData(true);
    };

    const pollId = setInterval(refreshQuietly, 10_000);
    const onVisibility = () => {
      if (!document.hidden) loadMonthData(true);
    };
    document.addEventListener("visibilitychange", onVisibility);

    const channel = supabase
      .channel(`attendance-live-${monitoredEmployeeId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "attendance_sessions",
          filter: `employee_id=eq.${monitoredEmployeeId}`,
        },
        () => {
          loadMonthData(true);
        }
      )
      .subscribe();

    return () => {
      clearInterval(pollId);
      document.removeEventListener("visibilitychange", onVisibility);
      supabase.removeChannel(channel);
    };
  }, [canMonitor, monitoredEmployeeId, loadMonthData, supabase]);

  const monthDays: CalendarDayRow[] = React.useMemo(() => {
    const daysInMonth = new Date(selectedYear, selectedMonth, 0).getDate();
    const daysMap = new Map<string, any>();
    const sessByDate = new Map<string, any[]>();
    const holidayByDate = new Map<string, any>();
    const birthdayByDay = new Map<number, Array<{ id: string; name: string }>>();
    const shiftStart = targetEmployee?.shift_start_time || attendanceCtx?.data?.shiftStartTime;
    const shiftEnd = targetEmployee?.shift_end_time || attendanceCtx?.data?.shiftEndTime;

    for (const h of rawCalendarPayload.holidays) {
      holidayByDate.set(h.date, {
        ...h,
        local_name: resolveTamilHolidayName(h.name, h.local_name),
      });
    }
    for (const b of rawCalendarPayload.birthdays) {
      const list = birthdayByDay.get(b.birthDay) || [];
      list.push({ id: b.employeeId, name: b.fullName });
      birthdayByDay.set(b.birthDay, list);
    }
    for (const d of rawCalendarPayload.days) {
      daysMap.set(d.work_date, d);
    }

    const seenIds = new Set<string>();
    const combinedSessions = [...rawCalendarPayload.sessions];
    if (activeDashboardSession) {
      combinedSessions.push(activeDashboardSession);
    }
    if (isViewingSelf && Array.isArray(attendanceCtx?.data?.sessions)) {
      combinedSessions.push(...attendanceCtx.data.sessions);
    }

    for (const s of combinedSessions) {
      if (!s?.id || seenIds.has(s.id)) continue;
      seenIds.add(s.id);
      const dateKey = resolveSessionDateKey(s, effectiveTz, shiftStart, shiftEnd);
      const list = sessByDate.get(dateKey) || [];
      list.push(s);
      sessByDate.set(dateKey, list);
    }

    if (isDemoModeEnabled()) {
      for (const d of getStoredAttendanceDays()) {
        if (d.employee_id !== monitoredEmployeeId) continue;
        if (!daysMap.has(d.work_date)) daysMap.set(d.work_date, d);
      }
      for (const s of getStoredAttendanceSessions()) {
        if (s.employee_id !== monitoredEmployeeId) continue;
        const dateKey = resolveSessionDateKey(s, effectiveTz, shiftStart, shiftEnd);
        const list = sessByDate.get(dateKey) || [];
        if (!list.some((existing) => existing.id === s.id)) {
          list.push(s);
          sessByDate.set(dateKey, list);
        }
      }
    }

    const effectiveNowMs = nowMs + (rawCalendarPayload.serverNowOffsetMs || 0);
    const todayKey =
      rawCalendarPayload.serverTodayKey ||
      getEmployeeWorkDate(effectiveTz, new Date(effectiveNowMs), shiftStart, shiftEnd);
    const joinedOn =
      typeof targetEmployee?.joined_on === "string" && targetEmployee.joined_on.length >= 10
        ? targetEmployee.joined_on.slice(0, 10)
        : null;

    const built: CalendarDayRow[] = [];
    for (let i = 1; i <= daysInMonth; i++) {
      const d = new Date(selectedYear, selectedMonth - 1, i);
      const dow = d.getDay();
      const dateKey = `${selectedYear}-${String(selectedMonth).padStart(2, "0")}-${String(i).padStart(2, "0")}`;
      const dbDay = daysMap.get(dateKey);
      const dbHoliday = holidayByDate.get(dateKey);

      const daySessions = (sessByDate.get(dateKey) || []).map((s: any) => ({
        id: s.id,
        checkIn: s.check_in_at,
        checkOut: s.check_out_at,
        duration: computeSessionWorkedMinutes(s, nowMs),
        source: (s.source || "web") as SessionSource,
        breaks: Array.isArray(s.breaks) ? s.breaks : parseNoteBreaks(s.note).breaks,
      }));

      const computedSessionTotal = daySessions.reduce((acc, s) => acc + (s.duration || 0), 0);
      const hasOpenOnDay = daySessions.some((s) => !s.checkOut);
      const totalMinutes = hasOpenOnDay
        ? Math.max(dbDay?.total_minutes || 0, computedSessionTotal)
        : dbDay?.total_minutes || computedSessionTotal;

      const isSunday = dow === 0;
      const targetMinutes =
        rawCalendarPayload.policy?.targetMinutes || DEFAULT_TARGET_MINUTES;
      const halfDayMinutes =
        rawCalendarPayload.policy?.halfDayMinutes || DEFAULT_HALF_DAY_MINUTES;
      const isPastElapsedWorkday =
        dateKey < todayKey && (!joinedOn || dateKey >= joinedOn);
      const dayStatus = resolveAttendanceDayStatus({
        totalMinutes,
        targetMinutes,
        halfDayMinutes,
        graceMinutes: rawCalendarPayload.policy?.graceMinutes,
        hasOpenSession: hasOpenOnDay,
        hasAnySession: daySessions.length > 0,
        existingStatus: dbDay?.status || null,
        isHoliday: Boolean(dbHoliday),
        isWeekend: isSunday,
        isPastElapsedWorkday,
      }) as AttendanceDayStatus | "unrecorded";

      const isNonWorkOrNoSession =
        dayStatus === "leave" ||
        dayStatus === "holiday" ||
        dayStatus === "weekend" ||
        daySessions.length === 0;
      let computedIsLate = false;
      if (!isNonWorkOrNoSession) {
        const effectiveShiftStart =
          shiftStart || rawCalendarPayload.policy?.shiftStartTime || "09:00:00";
        const [startHStr, startMStr] = String(effectiveShiftStart).split(":");
        const startH = Number(startHStr) || 9;
        const startM = Number(startMStr) || 0;
        const graceMins =
          typeof rawCalendarPayload.policy?.graceMinutes === "number"
            ? rawCalendarPayload.policy.graceMinutes
            : 15;
        const earliestSession = daySessions[0];
        const sessionIsLate = earliestSession?.checkIn
          ? isLateArrival(earliestSession.checkIn, effectiveTz, startH, startM, graceMins)
          : false;
        computedIsLate = dbDay ? Boolean(dbDay.is_late) && sessionIsLate : sessionIsLate;
      }

      built.push({
        dateKey,
        dayNumber: i,
        status: dayStatus,
        totalMinutes,
        isLate: computedIsLate,
        locked: Boolean(dbDay?.locked),
        hasOpenSession: hasOpenOnDay,
        holidayName: dbHoliday?.name,
        holidayLocalName: dbHoliday?.local_name,
        holidayRegion: dbHoliday?.region,
        birthdays: birthdayByDay.get(i) || [],
        sessions: daySessions,
      });
    }
    return built;
  }, [
    selectedYear,
    selectedMonth,
    monitoredEmployeeId,
    rawCalendarPayload,
    activeDashboardSession,
    attendanceCtx?.data?.sessions,
    attendanceCtx?.data?.shiftStartTime,
    attendanceCtx?.data?.shiftEndTime,
    isViewingSelf,
    effectiveTz,
    targetEmployee?.shift_start_time,
    targetEmployee?.shift_end_time,
    targetEmployee?.joined_on,
    nowMs,
  ]);

  const selectedDay =
    monthDays.find((d) => d.dateKey === selectedDayKey) || monthDays[0];

  const totalPresent = monthDays.filter((d) => d.status === "present").length;
  const totalHolidays = rawCalendarPayload.holidays.length;
  const holidayShortcut = rawCalendarPayload.holidays[0] || rawCalendarPayload.nextHoliday;
  const totalLates = monthDays.filter((d) => d.isLate).length;
  const totalHours = Math.round(
    monthDays.reduce((acc, curr) => acc + curr.totalMinutes, 0) / 60
  );

  // Live activity & break timeline for HR/Admin
  const liveMonitor = React.useMemo(() => {
    const shiftStart = targetEmployee?.shift_start_time || attendanceCtx?.data?.shiftStartTime;
    const shiftEnd = targetEmployee?.shift_end_time || attendanceCtx?.data?.shiftEndTime;
    const effectiveNowMs = nowMs + (rawCalendarPayload.serverNowOffsetMs || 0);
    const todayKey =
      rawCalendarPayload.serverTodayKey ||
      getEmployeeWorkDate(effectiveTz, new Date(effectiveNowMs), shiftStart, shiftEnd);

    const todayRow = monthDays.find((d) => d.dateKey === todayKey);
    const todaySessions: CalendarDayRow["sessions"] = [];
    const knownIds = new Set<string>();

    // Prefer authoritative server liveSessions (covers today's sessions + any open session regardless of month)
    const liveCandidates = [
      ...rawCalendarPayload.liveSessions,
      ...(activeDashboardSession ? [activeDashboardSession] : []),
    ];
    for (const s of liveCandidates) {
      if (!s?.id || knownIds.has(s.id)) continue;
      knownIds.add(s.id);
      todaySessions.push({
        id: s.id,
        checkIn: s.check_in_at,
        checkOut: s.check_out_at,
        duration: computeSessionWorkedMinutes(s, effectiveNowMs),
        source: (s.source || "web") as SessionSource,
        breaks: Array.isArray(s.breaks) ? s.breaks : parseNoteBreaks(s.note).breaks,
      });
    }

    for (const s of todayRow?.sessions || []) {
      if (!s?.id || knownIds.has(s.id)) continue;
      knownIds.add(s.id);
      todaySessions.push(s);
    }

    const activeSession = todaySessions.find((s) => !s.checkOut) || null;
    const activeBreak =
      activeSession?.breaks?.find((b) => !b.endTime && b.status === "active") || null;

    let liveStatus: "On Lunch Break" | "On Short Break" | "Checked In · Active" | "Checked Out" | "Not Checked In" =
      "Not Checked In";
    let statusType: "active" | "half_day" | "closed" = "closed";
    if (activeBreak) {
      liveStatus = activeBreak.type === "lunch_break" ? "On Lunch Break" : "On Short Break";
      statusType = "half_day";
    } else if (activeSession) {
      liveStatus = "Checked In · Active";
      statusType = "active";
    } else if (todaySessions.length > 0) {
      liveStatus = "Checked Out";
      statusType = "closed";
    }

    let workedSeconds = 0;
    let totalBreakSeconds = 0;
    for (const sess of todaySessions) {
      const startMs = parseUtcTimestampMs(sess.checkIn);
      if (!Number.isFinite(startMs)) continue;
      const endMs = sess.checkOut ? parseUtcTimestampMs(sess.checkOut) : effectiveNowMs;
      let sessBreakMs = 0;
      for (const b of sess.breaks || []) {
        const bStart = parseUtcTimestampMs(b.startTime);
        if (!Number.isFinite(bStart)) continue;
        const bEnd = b.endTime ? parseUtcTimestampMs(b.endTime) : effectiveNowMs;
        if (Number.isFinite(bEnd) && bEnd > bStart) {
          sessBreakMs += bEnd - bStart;
        }
      }
      totalBreakSeconds += Math.floor(sessBreakMs / 1000);
      if (Number.isFinite(endMs) && endMs > startMs) {
        workedSeconds += Math.max(0, Math.floor((endMs - startMs - sessBreakMs) / 1000));
      }
    }

    let activeBreakSeconds = 0;
    if (activeBreak) {
      const bStart = parseUtcTimestampMs(activeBreak.startTime);
      if (Number.isFinite(bStart) && effectiveNowMs > bStart) {
        activeBreakSeconds = Math.floor((effectiveNowMs - bStart) / 1000);
      }
    }

    type TimelineEvent = {
      id: string;
      time: string;
      ms: number;
      kind: "check_in" | "short_break" | "lunch_break" | "break_end" | "check_out";
      label: string;
      detail?: string;
      isActive?: boolean;
    };

    const events: TimelineEvent[] = [];
    for (const sess of todaySessions) {
      const inMs = parseUtcTimestampMs(sess.checkIn);
      events.push({
        id: `${sess.id}-in`,
        time: sess.checkIn,
        ms: Number.isFinite(inMs) ? inMs : 0,
        kind: "check_in",
        label: "Checked In",
        detail: `Source: ${sess.source}`,
        isActive: !sess.checkOut && !activeBreak,
      });

      for (let i = 0; i < (sess.breaks || []).length; i++) {
        const b = sess.breaks![i];
        const bStartMs = parseUtcTimestampMs(b.startTime);
        events.push({
          id: `${sess.id}-bstart-${b.id || i}`,
          time: b.startTime,
          ms: Number.isFinite(bStartMs) ? bStartMs : 0,
          kind: b.type,
          label: b.type === "lunch_break" ? "Lunch Break Started" : "Short Break Started",
          detail: b.endTime ? undefined : "Currently on break",
          isActive: !b.endTime,
        });
        if (b.endTime) {
          const bEndMs = parseUtcTimestampMs(b.endTime);
          const mins =
            b.durationMinutes ??
            (Number.isFinite(bStartMs) && Number.isFinite(bEndMs)
              ? Math.max(1, Math.round((bEndMs - bStartMs) / 60_000))
              : undefined);
          events.push({
            id: `${sess.id}-bend-${b.id || i}`,
            time: b.endTime,
            ms: Number.isFinite(bEndMs) ? bEndMs : 0,
            kind: "break_end",
            label: b.type === "lunch_break" ? "Lunch Break Ended" : "Short Break Ended",
            detail: mins != null ? `Duration: ${formatDurationMinutes(mins)}` : undefined,
          });
        }
      }

      if (sess.checkOut) {
        const outMs = parseUtcTimestampMs(sess.checkOut);
        events.push({
          id: `${sess.id}-out`,
          time: sess.checkOut,
          ms: Number.isFinite(outMs) ? outMs : 0,
          kind: "check_out",
          label: "Checked Out",
          detail: `Worked: ${formatDurationMinutes(sess.duration)}`,
        });
      }
    }

    events.sort((a, b) => a.ms - b.ms);

    const nowIso = new Date(effectiveNowMs).toISOString();
    return {
      todayKey,
      liveStatus,
      statusType,
      workedHms: formatLiveHms(workedSeconds),
      totalBreakMinutes: Math.floor(totalBreakSeconds / 60),
      activeBreak,
      activeBreakHms: formatLiveHms(activeBreakSeconds),
      liveClockStr: formatTimeInTimezone(nowIso, effectiveTz, "hh:mm:ss a"),
      liveDateStr: formatTimeInTimezone(nowIso, effectiveTz, "EEE, MMM d, yyyy"),
      events,
    };
  }, [
    monthDays,
    rawCalendarPayload.liveSessions,
    rawCalendarPayload.serverTodayKey,
    rawCalendarPayload.serverNowOffsetMs,
    activeDashboardSession,
    effectiveTz,
    nowMs,
    targetEmployee?.shift_start_time,
    targetEmployee?.shift_end_time,
    attendanceCtx?.data?.shiftStartTime,
    attendanceCtx?.data?.shiftEndTime,
  ]);

  const firstDayOfWeek = React.useMemo(() => {
    return new Date(selectedYear, selectedMonth - 1, 1).getDay();
  }, [selectedYear, selectedMonth]);

  const statusDotClass: Record<AttendanceDayStatus | "unrecorded", string> = {
    present: "bg-[#B7FF00]",
    half_day: "bg-amber-400",
    absent: "bg-[#FF1493]",
    holiday: "bg-[#FF1493]",
    weekend: "bg-[#B3B3B3]",
    leave: "bg-[#808080]",
    unrecorded: "transparent",
  };

  return (
    <div className="space-y-6">
      {/* Header & Month Navigator */}
      <section className="flex flex-col md:flex-row md:items-center justify-between gap-4 pt-1 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-black tracking-tight">
              Attendance
            </h1>
            <span className="px-2 py-0.5 rounded-md bg-[#F5F5F5] text-[#808080] text-xs font-medium border border-[#E6E6E6]">
              {timezone || "Asia/Kolkata"}
            </span>
          </div>
          <p className="text-xs text-[#808080] mt-1">
            Monthly punch records, public holidays, and timesheet adjustments.
          </p>
        </div>

        {/* Controls: Employee selector (if allowed) + Month Switcher */}
        <div className="flex flex-wrap items-center gap-2">
          {(isAdminOrHr || accessibleEmployees.some((emp) => emp.id !== userId)) && (
            <div className="flex items-center gap-1.5">
              <select
                value={selectedEmployeeId}
                onChange={(e) => setSelectedEmployeeId(e.target.value)}
                className="px-3 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black focus:outline-none focus:ring-2 focus:ring-black cursor-pointer shadow-none"
                aria-label="Select employee attendance"
              >
                <option value="">My attendance</option>
                {accessibleEmployees
                  .filter((emp) => emp.id !== userId && emp.user_id !== userId)
                  .map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.full_name} ({emp.role ? emp.role.toUpperCase() : emp.department || "Employee"})
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (selectedMonth === 1) {
                  setSelectedMonth(12);
                  setSelectedYear((y) => y - 1);
                } else {
                  setSelectedMonth((m) => m - 1);
                }
              }}
              className="p-1.5 rounded-lg bg-white border border-[#E6E6E6] text-[#808080] hover:text-black hover:bg-[#F5F5F5] transition-colors cursor-pointer"
              title="Previous Month"
              aria-label="Previous Month"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="flex flex-col items-center justify-center px-4 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-center min-w-[150px]">
              <span className="text-xs font-semibold text-black">
                {MONTH_NAMES[selectedMonth - 1]} {selectedYear}
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                if (selectedMonth === 12) {
                  setSelectedMonth(1);
                  setSelectedYear((y) => y + 1);
                } else {
                  setSelectedMonth((m) => m + 1);
                }
              }}
              className="p-1.5 rounded-lg bg-white border border-[#E6E6E6] text-[#808080] hover:text-black hover:bg-[#F5F5F5] transition-colors cursor-pointer"
              title="Next Month"
              aria-label="Next Month"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </section>

      {directoryError && isAdminOrHr && (
        <p role="alert" className="text-sm text-red-700">
          Could not load the employee list.{" "}
          <button type="button" className="underline" onClick={retryDirectory}>Retry employee list</button>
        </p>
      )}
      {/* API Error Banner (if any) */}
      {calendarError && (
        <div className="p-3 rounded-[14px] bg-red-50 border border-red-200 text-xs text-red-700 font-medium flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span role="alert">{calendarError}</span>
          <button type="button" className="underline" onClick={() => loadMonthData()}>Retry</button>
        </div>
      )}

      {loading && <p role="status">Loading attendance...</p>}
      {!loading && !calendarError && loadedSelection === selectionKey && <>
      {/* Target Employee Banner if viewing someone else */}
      {targetEmployee && selectedEmployeeId && selectedEmployeeId !== userId && (
        <div className="p-3 rounded-[14px] bg-white border border-[#E6E6E6] flex items-center justify-between text-xs">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[#B7FF00]" />
            <span className="font-semibold text-black">Viewing: {targetEmployee.full_name}</span>
            <span className="text-[#808080]">({targetEmployee.department} • {targetEmployee.job_title})</span>
          </div>
          <button
            type="button"
            onClick={() => setSelectedEmployeeId("")}
            className="text-xs text-[#808080] hover:text-black underline cursor-pointer"
          >
            Back to my attendance
          </button>
        </div>
      )}

      {/* 4 Summary Stat Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard
          title="Total hours"
          value={`${totalHours} hrs`}
          subtitle={`Timezone: ${timezone || "UTC"}`}
          icon={<Clock className="w-4 h-4" />}
        />
        <StatCard
          title="Days present"
          value={`${totalPresent} days`}
          subtitle="Full-day attendance credit"
          icon={<CheckCircle2 className="w-4 h-4" />}
        />
        <StatCard
          title="Holidays this month"
          value={totalHolidays}
          subtitle={holidayShortcut ? (
            <button
              type="button"
              className="text-left text-black underline underline-offset-2 whitespace-normal"
              onClick={() => {
                const [year, month] = holidayShortcut.date.split("-").map(Number);
                setSelectedYear(year);
                setSelectedMonth(month);
                setSelectedDayKey(holidayShortcut.date);
              }}
            >
              {totalHolidays ? "View" : "Next"} {holidayShortcut.name} &middot;{" "}
              {new Date(holidayShortcut.date + "T00:00:00Z").toLocaleDateString("en-GB", {
                day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
              })}
            </button>
          ) : "No upcoming holidays"}
          icon={<Calendar className="w-4 h-4" />}
        />
        <StatCard
          title="Late arrivals"
          value={`${totalLates}`}
          subtitle="Arrivals past grace period"
          icon={<AlertCircle className="w-4 h-4" />}
        />
      </div>

      {/* Live Activity & Break Timeline */}
      {canMonitor && (
        <BentoCard
          title="Live Activity & Break Timeline"
          subtitle={`Monitoring ${targetEmployee?.full_name || "employee"} • ${effectiveTz} (${liveMonitor.liveDateStr})`}
          action={
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black text-white text-[11px] font-semibold">
                <Radio className="w-3 h-3 text-[#B7FF00] animate-pulse" />
                Live
              </span>
              <StatusPill status={liveMonitor.statusType} label={liveMonitor.liveStatus} />
            </div>
          }
          className="p-6"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
            <div className="p-3.5 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6]">
              <span className="text-[11px] font-semibold text-[#808080] uppercase tracking-wider block">
                Current Clock Time
              </span>
              <p className="text-lg font-bold text-black font-mono tabular-nums mt-1">
                {liveMonitor.liveClockStr}
              </p>
              <span className="text-[11px] text-[#808080]">{effectiveTz}</span>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6]">
              <span className="text-[11px] font-semibold text-[#808080] uppercase tracking-wider block">
                Worked Timer Today
              </span>
              <p className="text-lg font-bold text-black font-mono tabular-nums mt-1">
                {liveMonitor.workedHms}
              </p>
              <span className="text-[11px] text-[#808080]">
                {liveMonitor.activeBreak ? "Paused during break" : "Excludes break time"}
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6]">
              <span className="text-[11px] font-semibold text-[#808080] uppercase tracking-wider block">
                {liveMonitor.activeBreak ? "Active Break Timer" : "Total Break Today"}
              </span>
              <p className="text-lg font-bold text-black font-mono tabular-nums mt-1">
                {liveMonitor.activeBreak
                  ? liveMonitor.activeBreakHms
                  : formatDurationMinutes(liveMonitor.totalBreakMinutes)}
              </p>
              <span className="text-[11px] text-[#808080]">
                {liveMonitor.activeBreak
                  ? liveMonitor.activeBreak.type === "lunch_break"
                    ? "Lunch break in progress"
                    : "Short break in progress"
                  : `Limit: ${rawCalendarPayload.policy?.maxBreakMinutes || 60}m`}
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6]">
              <span className="text-[11px] font-semibold text-[#808080] uppercase tracking-wider block">
                Shift Window
              </span>
              <p className="text-lg font-bold text-black font-mono tabular-nums mt-1">
                {(targetEmployee?.shift_start_time || "09:00:00").slice(0, 5)} –{" "}
                {(targetEmployee?.shift_end_time || "17:00:00").slice(0, 5)}
              </p>
              <span className="text-[11px] text-[#808080]">Work date: {liveMonitor.todayKey}</span>
            </div>
          </div>

          <div className="border-t border-[#E6E6E6] pt-4">
            <h3 className="text-xs font-semibold text-black uppercase tracking-wider mb-3">
              Today&apos;s Live Timeline ({liveMonitor.todayKey})
            </h3>
            {liveMonitor.events.length > 0 ? (
              <div className="relative pl-5 space-y-3 before:content-[''] before:absolute before:left-[7px] before:top-2 before:bottom-2 before:w-px before:bg-[#E6E6E6]">
                {liveMonitor.events.map((ev) => {
                  const icon =
                    ev.kind === "check_in" ? (
                      <LogIn className="w-3.5 h-3.5 text-black" />
                    ) : ev.kind === "lunch_break" ? (
                      <Utensils className="w-3.5 h-3.5 text-amber-600" />
                    ) : ev.kind === "short_break" ? (
                      <Coffee className="w-3.5 h-3.5 text-amber-600" />
                    ) : ev.kind === "check_out" ? (
                      <LogOut className="w-3.5 h-3.5 text-[#808080]" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    );
                  return (
                    <div key={ev.id} className="relative flex items-start justify-between gap-3 text-xs">
                      <span
                        className={cn(
                          "absolute -left-5 top-1 w-3.5 h-3.5 rounded-full border flex items-center justify-center bg-white",
                          ev.isActive ? "border-black ring-2 ring-[#B7FF00]" : "border-[#D4D4D4]"
                        )}
                      >
                        <span
                          className={cn(
                            "w-1.5 h-1.5 rounded-full",
                            ev.isActive
                              ? ev.kind === "short_break" || ev.kind === "lunch_break"
                                ? "bg-amber-500"
                                : "bg-[#B7FF00]"
                              : "bg-[#808080]"
                          )}
                        />
                      </span>
                      <div className="flex items-center gap-2 min-w-0">
                        {icon}
                        <div className="min-w-0">
                          <span className="font-semibold text-black">{ev.label}</span>
                          {ev.detail && (
                            <span className="text-[#808080] ml-2 text-[11px]">{ev.detail}</span>
                          )}
                        </div>
                      </div>
                      <span className="font-mono font-semibold text-black shrink-0 tabular-nums">
                        {formatTimeInTimezone(ev.time, effectiveTz, "hh:mm:ss a")}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-[#F5F5F5]/70 border border-dashed border-[#E6E6E6] text-xs text-[#808080]">
                No check-in or break events recorded yet for {liveMonitor.todayKey}. This panel updates live when they check in or start a break.
              </div>
            )}
          </div>
        </BentoCard>
      )}

      {/* Calendar Grid + Detailed Day Agenda */}
      <BentoGrid>
        {/* Left: Full Monthly Grid View */}
        <BentoCard
          title="Monthly timesheets"
          subtitle="Select a date to inspect shift punches and holidays"
          data-tour="attendance-timesheet"
          data-tour-team="attendance-team-table"
          className="lg:col-span-8 p-6"
        >
          <div className="grid grid-cols-7 gap-2 text-center text-xs font-bold text-[#808080] uppercase pb-3 border-b border-[#E6E6E6]">
            <span className="text-[#FF1493]">Sun</span>
            <span>Mon</span>
            <span>Tue</span>
            <span>Wed</span>
            <span>Thu</span>
            <span>Fri</span>
            <span className="text-[#FF1493]">Sat</span>
          </div>

          {loading ? (
            <div className="h-64 rounded-xl bg-[#F5F5F5] animate-pulse mt-3" />
          ) : (
            <div className="grid grid-cols-7 gap-2 pt-3">
              {monthDays.map((day, idx) => {
                const isSelected = day.dateKey === selectedDayKey;
                const isWeekend = day.status === "weekend";
                return (
                  <button
                    key={day.dateKey}
                    type="button"
                    onClick={() => setSelectedDayKey(day.dateKey)}
                    style={idx === 0 ? { gridColumnStart: firstDayOfWeek + 1 } : undefined}
                    className={cn(
                      "h-20 p-2 rounded-xl border text-left flex flex-col justify-between transition-colors cursor-pointer relative",
                      isSelected
                        ? "border-black bg-black/5"
                        : "border-[#E6E6E6] bg-white hover:bg-[#F5F5F5]",
                      isWeekend && "opacity-85 bg-[#F5F5F5]/40"
                    )}
                  >
                    <div className="flex items-center justify-between w-full">
                      <span
                        className={cn(
                          "w-6 h-6 rounded-md flex items-center justify-center text-xs font-medium tabular-nums",
                          isSelected ? "bg-[#B7FF00] text-black font-bold" : "text-black"
                        )}
                      >
                        {day.dayNumber}
                      </span>
                      {day.locked && (
                        <span title="Finalized and locked">
                          <Lock className="w-3 h-3 text-[#808080]" />
                        </span>
                      )}
                    </div>

                    <div className="w-full">
                      {day.holidayName ? (
                        <>
                          <span className="text-[9px] font-bold text-[#FF1493] line-clamp-1 block leading-tight">
                            {day.holidayName}
                          </span>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#FF1493]" />
                            <span className="text-[10px] font-medium text-[#FF1493] capitalize truncate">
                              Holiday
                            </span>
                          </div>
                        </>
                      ) : day.status === "weekend" ? (
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#B3B3B3]" />
                          <span className="text-[10px] font-medium text-[#808080] capitalize truncate">
                            Weekend
                          </span>
                        </div>
                      ) : day.hasOpenSession && day.status !== "present" ? (
                        <>
                          {day.totalMinutes > 0 && (
                            <span className="text-[10px] font-mono font-semibold text-[#4D4D4D]">
                              {formatDurationMinutes(day.totalMinutes)}
                            </span>
                          )}
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#B7FF00] border border-black/20" />
                            <span className="text-[10px] font-medium text-black truncate">
                              Checked In
                            </span>
                          </div>
                        </>
                      ) : day.status === "present" ||
                        day.status === "half_day" ||
                        day.status === "leave" ||
                        day.status === "absent" ? (
                        <>
                          {day.totalMinutes > 0 && (
                            <span className="text-[10px] font-mono font-semibold text-[#4D4D4D]">
                              {formatDurationMinutes(day.totalMinutes)}
                            </span>
                          )}
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span
                              className={cn(
                                "w-1.5 h-1.5 rounded-full shrink-0",
                                statusDotClass[day.status]
                              )}
                            />
                            <span
                              className={cn(
                                "text-[10px] font-medium capitalize truncate",
                                day.status === "absent" ? "text-[#FF1493]" : "text-[#808080]"
                              )}
                            >
                              {day.status.replace("_", " ")}
                            </span>
                          </div>
                        </>
                      ) : null}

                      {day.birthdays && day.birthdays.length > 0 && (
                        <div className="flex items-center gap-1 mt-1 text-[10px] text-black font-semibold truncate bg-[#B7FF00]/25 px-1 py-0.5 rounded border border-[#B7FF00]/60">
                          <span>🎂</span>
                          <span className="truncate">{day.birthdays.map((b) => b.name.split(" ")[0]).join(", ")}</span>
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Legend Footer */}
          <div className="flex flex-wrap items-center gap-4 pt-5 mt-4 border-t border-[#E6E6E6] text-xs text-[#808080]">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#B7FF00]" />
              Present
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
              Half Day
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#FF1493]" />
              Absent / Holiday
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#808080]" />
              Approved Leave
            </span>
            <span className="flex items-center gap-1.5">
              <span>🎂</span>
              Birthday
            </span>
          </div>
        </BentoCard>

        {/* Right: Detailed Day Breakdown Card */}
        <BentoCard
          title={selectedDay ? `Details for ${selectedDay.dateKey}` : "Day Details"}
          action={
            selectedDay ? (
              selectedDay.hasOpenSession && selectedDay.status !== "present" ? (
                <StatusPill status="active" label="Checked In" />
              ) : selectedDay.status !== "unrecorded" ? (
                <StatusPill status={selectedDay.status} />
              ) : null
            ) : null
          }
          className="lg:col-span-4 p-6 flex flex-col justify-between"
        >
          {selectedDay ? (
            <div>
              {selectedDay.birthdays && selectedDay.birthdays.length > 0 && (
                <div className="p-3.5 rounded-xl bg-[#B7FF00]/20 border border-[#B7FF00] mb-4 space-y-1">
                  {selectedDay.birthdays.map((b, bIdx) => (
                    <div key={bIdx} className="flex items-center gap-2">
                      <span className="text-base">🎂</span>
                      <div>
                        <span className="text-xs font-bold text-black block leading-tight">
                          Today is {b.name}&apos;s Birthday!
                        </span>
                        <span className="text-[10px] text-[#4D4D4D]">
                          Team celebration & birthday wishes active
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {selectedDay.holidayName && (
                <div className="p-4 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6] mb-4">
                  <div className="flex items-center gap-2 text-black font-bold text-sm">
                    <Calendar className="w-4 h-4 text-[#FF1493]" />
                    <span>{selectedDay.holidayName}</span>
                  </div>
                  {selectedDay.holidayLocalName && (
                    <p className="text-xs text-[#4D4D4D] font-medium mt-1">
                      {selectedDay.holidayLocalName}
                    </p>
                  )}
                  <span className="text-[10px] text-[#808080] mt-1 block">
                    Region: {selectedDay.holidayRegion || "ORG"}
                  </span>
                </div>
              )}

              <div className="p-4 rounded-xl bg-[#F5F5F5] mb-4 border border-[#E6E6E6] flex items-center justify-between">
                <div>
                  <span className="text-[11px] font-medium text-[#808080] uppercase">
                    Logged Duration
                  </span>
                  <div className="text-2xl font-bold text-black tracking-tight font-mono">
                    {formatDurationMinutes(selectedDay.totalMinutes)}
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-[11px] font-medium text-[#808080] uppercase">
                    Punctuality
                  </span>
                  <div
                    className={cn(
                      "text-xs font-semibold mt-1",
                      selectedDay.sessions.length === 0 ||
                        selectedDay.status === "leave" ||
                        selectedDay.status === "holiday" ||
                        selectedDay.status === "weekend"
                        ? "text-[#808080]"
                        : selectedDay.isLate
                        ? "text-amber-600"
                        : "text-black"
                    )}
                  >
                    {selectedDay.sessions.length === 0 ||
                    selectedDay.status === "leave" ||
                    selectedDay.status === "holiday" ||
                    selectedDay.status === "weekend"
                      ? "—"
                      : selectedDay.isLate
                      ? "Late Arrival"
                      : "On Time"}
                  </div>
                </div>
              </div>

              <h3 className="text-xs font-semibold text-black uppercase tracking-wider mb-2">
                Session Intervals
              </h3>

              {selectedDay.sessions.length > 0 ? (
                <div className="space-y-2 mb-4">
                  {selectedDay.sessions.map((sess) => {
                    const isActiveSession = !sess.checkOut;
                    const checkInStr = formatTimeInTimezone(
                      sess.checkIn,
                      effectiveTz,
                      "hh:mm a"
                    );
                    return (
                      <div
                        key={sess.id}
                        className="p-3 rounded-lg bg-white border border-[#E6E6E6] space-y-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-semibold text-black flex items-center gap-1.5 font-mono">
                              {isActiveSession ? (
                                <>
                                  <span>In: {checkInStr} → Active</span>
                                  <span className="inline-block w-2 h-2 rounded-full bg-[#B7FF00] border border-black/20 shrink-0" />
                                </>
                              ) : (
                                <>
                                  {checkInStr} -{" "}
                                  {formatTimeInTimezone(
                                    sess.checkOut as string,
                                    effectiveTz,
                                    "hh:mm a"
                                  )}
                                </>
                              )}
                            </span>
                            <span className="text-[10px] text-[#808080] capitalize">
                              Source: {sess.source}
                            </span>
                          </div>
                          <span className="font-bold text-black font-mono shrink-0">
                            {formatDurationMinutes(sess.duration)}
                          </span>
                        </div>
                        {sess.breaks && sess.breaks.length > 0 && (
                          <div className="pt-2 border-t border-[#F0F0F0] space-y-1">
                            {sess.breaks.map((b, idx) => {
                              const bStartStr = formatTimeInTimezone(b.startTime, effectiveTz, "hh:mm a");
                              const bEndStr = b.endTime
                                ? formatTimeInTimezone(b.endTime, effectiveTz, "hh:mm a")
                                : "Active";
                              return (
                                <div
                                  key={b.id || idx}
                                  className="flex items-center justify-between text-[11px] text-[#4D4D4D]"
                                >
                                  <span className="flex items-center gap-1.5">
                                    {b.type === "lunch_break" ? (
                                      <Utensils className="w-3 h-3 text-amber-600" />
                                    ) : (
                                      <Coffee className="w-3 h-3 text-amber-600" />
                                    )}
                                    <span className="font-medium">
                                      {b.type === "lunch_break" ? "Lunch" : "Short Break"}:
                                    </span>
                                    <span className="font-mono">
                                      {bStartStr} → {bEndStr}
                                    </span>
                                  </span>
                                  {b.durationMinutes != null && (
                                    <span className="font-mono text-[#808080]">
                                      {formatDurationMinutes(b.durationMinutes)}
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <EmptyState
                  className="py-6 border-dashed shadow-none bg-[#F5F5F5] mb-4"
                  icon={<Clock className="w-5 h-5 text-[#808080]" />}
                  title="No sessions logged"
                  description={
                    selectedDay.holidayName
                      ? `Attendance is excused for ${selectedDay.holidayName}.`
                      : selectedDay.status === "weekend"
                        ? `${new Date(selectedDay.dateKey + "T00:00:00").toLocaleDateString("en-US", { weekday: "long" })} is a scheduled non-working weekend day.`
                        : "No shift punches recorded for this date."
                  }
                />
              )}
            </div>
          ) : null}

          {isViewingSelf && <div className="pt-3 border-t border-[#E6E6E6]">
            <button
              type="button"
              disabled={selectedDay?.locked}
              onClick={() => setRequestModalOpen(true)}
              className="w-full py-2.5 px-4 rounded-lg bg-black hover:bg-[#1A1A1A] text-white text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              <span>{selectedDay?.locked ? "Month Locked" : "Regularize This Day"}</span>
            </button>
          </div>}
        </BentoCard>
      </BentoGrid>

      {isViewingSelf && selectedDay && (
        <RequestModal
          open={requestModalOpen}
          onOpenChange={setRequestModalOpen}
          initialDate={selectedDay.dateKey}
          onSubmitRequest={async (data) => {
            await submitRegularizationMutation.mutateAsync(data);
          }}
        />
      )}
      </>}
    </div>
  );
}

function WorkspaceAttendance() {
  const { organizationId, userId } = useAppSession();
  return <AttendanceCalendarContent key={JSON.stringify([organizationId, userId])} />;
}

export default function AttendanceCalendarPage() {
  return (
    <AppShell>
      <WorkspaceAttendance />
    </AppShell>
  );
}
