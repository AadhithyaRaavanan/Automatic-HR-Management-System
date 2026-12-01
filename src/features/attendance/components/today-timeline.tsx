"use client";

import * as React from "react";
import { Coffee, LogIn, LogOut } from "lucide-react";
import { formatTimeInTimezone } from "@/lib/date/timezone";
import { parseNoteBreaks } from "@/features/attendance/break-note";
import { cn } from "@/lib/utils";

export interface AttendanceSessionItem {
  id: string;
  check_in_at: string;
  check_out_at: string | null;
  duration_minutes?: number | null;
  source?: string;
  note?: string | null;
  early_checkout?: boolean;
  auto_logged_out?: boolean;
  checkout_reason?: string | null;
}

export interface TodayTimelineEvent {
  id: string;
  kind: "login" | "break" | "logout";
  title: string;
  subtitle: string;
  timestampIso: string;
  timestampMs: number;
  timeFormatted: string;
  endTimeFormatted?: string | null;
  durationText?: string | null;
  isActive?: boolean;
  isAuto?: boolean;
  isEarly?: boolean;
}

interface TodayTimelineProps {
  sessions: AttendanceSessionItem[];
  activeSession: AttendanceSessionItem | null;
  timezone?: string;
  className?: string;
}

const KIND_ORDER: Record<TodayTimelineEvent["kind"], number> = {
  login: 0,
  break: 1,
  logout: 2,
};

function formatBreakElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins >= 60) {
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hours}h ${String(remMins).padStart(2, "0")}m`;
  }
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

/**
 * Builds chronological timeline events (`Logged in`, `Took break`, `Logged out`)
 * from today's attendance sessions and embedded break history.
 */
export function buildTodayTimelineEvents(
  sessions: AttendanceSessionItem[] = [],
  activeSession: AttendanceSessionItem | null = null,
  timezone: string = "Asia/Kolkata",
  nowMs: number = Date.now()
): TodayTimelineEvent[] {
  const effectiveTz = !timezone || timezone === "UTC" ? "Asia/Kolkata" : timezone;

  const merged: AttendanceSessionItem[] = [];
  const seenIds = new Set<string>();
  for (const s of [...sessions, ...(activeSession ? [activeSession] : [])]) {
    if (!s?.id || seenIds.has(s.id)) continue;
    seenIds.add(s.id);
    merged.push(s);
  }

  const events: TodayTimelineEvent[] = [];

  for (const sess of merged) {
    const noteState = parseNoteBreaks(sess.note || null);

    if (sess.check_in_at) {
      const checkInMs = new Date(sess.check_in_at).getTime();
      events.push({
        id: `${sess.id}:login`,
        kind: "login",
        title: "Logged in",
        subtitle: "Shift started",
        timestampIso: sess.check_in_at,
        timestampMs: Number.isFinite(checkInMs) ? checkInMs : 0,
        timeFormatted: formatTimeInTimezone(sess.check_in_at, effectiveTz, "hh:mm a"),
        isActive: !sess.check_out_at,
      });
    }

    for (let idx = 0; idx < noteState.breaks.length; idx++) {
      const b = noteState.breaks[idx];
      if (!b?.startTime) continue;

      const breakStartMs = new Date(b.startTime).getTime();
      const breakTitle =
        b.type === "short_break" ? "Short break" : "Lunch break";
      const startTimeFormatted = formatTimeInTimezone(
        b.startTime,
        effectiveTz,
        "hh:mm a"
      );

      if (b.status === "active" && !sess.check_out_at) {
        const elapsedSec = Number.isFinite(breakStartMs)
          ? Math.max(0, Math.floor((nowMs - breakStartMs) / 1000))
          : 0;
        events.push({
          id: `${sess.id}:break:${b.id || idx}`,
          kind: "break",
          title: breakTitle,
          subtitle: `${startTimeFormatted} – Active`,
          timestampIso: b.startTime,
          timestampMs: Number.isFinite(breakStartMs) ? breakStartMs : 0,
          timeFormatted: `${startTimeFormatted} – Active`,
          durationText: formatBreakElapsed(elapsedSec),
          isActive: true,
        });
      } else {
        const endFormatted = b.endTime
          ? formatTimeInTimezone(b.endTime, effectiveTz, "hh:mm a")
          : null;
        const durationMins =
          typeof b.durationMinutes === "number" && b.durationMinutes > 0
            ? b.durationMinutes
            : b.endTime && Number.isFinite(breakStartMs)
            ? Math.max(
                1,
                Math.round((new Date(b.endTime).getTime() - breakStartMs) / 60000)
              )
            : 0;
        const rangeWithDuration = endFormatted
          ? `${startTimeFormatted} – ${endFormatted}${durationMins > 0 ? ` (${durationMins}m)` : ""}`
          : `${startTimeFormatted}${durationMins > 0 ? ` (${durationMins}m)` : ""}`;

        events.push({
          id: `${sess.id}:break:${b.id || idx}`,
          kind: "break",
          title: breakTitle,
          subtitle: rangeWithDuration,
          timestampIso: b.startTime,
          timestampMs: Number.isFinite(breakStartMs) ? breakStartMs : 0,
          timeFormatted: endFormatted
            ? `${startTimeFormatted} – ${endFormatted}`
            : startTimeFormatted,
          endTimeFormatted: endFormatted,
          durationText: durationMins > 0 ? `${durationMins}m` : null,
          isActive: false,
        });
      }
    }

    if (sess.check_out_at) {
      const checkOutMs = new Date(sess.check_out_at).getTime();
      const isAuto = Boolean(
        sess.auto_logged_out ||
          noteState.autoLoggedOut ||
          sess.checkout_reason ||
          noteState.checkoutReason
      );
      events.push({
        id: `${sess.id}:logout`,
        kind: "logout",
        title: isAuto ? "Logged out (Auto)" : "Logged out",
        subtitle: isAuto
          ? sess.checkout_reason || noteState.checkoutReason || "Automatic sign-out"
          : sess.early_checkout
          ? "Early punch"
          : "Shift ended",
        timestampIso: sess.check_out_at,
        timestampMs: Number.isFinite(checkOutMs) ? checkOutMs : 0,
        timeFormatted: formatTimeInTimezone(sess.check_out_at, effectiveTz, "hh:mm a"),
        isAuto,
        isEarly: Boolean(sess.early_checkout),
      });
    }
  }

  events.sort((a, b) => {
    if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs;
    return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  });

  return events;
}

export function TodayTimeline({
  sessions,
  activeSession,
  timezone = "Asia/Kolkata",
  className,
}: TodayTimelineProps) {
  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());

  const hasActiveBreak = React.useMemo(() => {
    for (const s of [...(sessions || []), ...(activeSession ? [activeSession] : [])]) {
      if (!s || s.check_out_at) continue;
      if (parseNoteBreaks(s.note || null).breaks.some((b) => b.status === "active")) {
        return true;
      }
    }
    return false;
  }, [sessions, activeSession]);

  React.useEffect(() => {
    if (!hasActiveBreak) return;
    setNowMs(Date.now());
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [hasActiveBreak]);

  const events = React.useMemo(
    () => buildTodayTimelineEvents(sessions, activeSession, timezone, nowMs),
    [sessions, activeSession, timezone, nowMs]
  );

  if (events.length === 0) {
    return (
      <div className="py-6 px-4 text-center rounded-2xl bg-card-subtle/50 border border-dashed border-border-light text-xs text-text-tertiary">
        No punch sessions logged today yet. Check in to record your first punch.
      </div>
    );
  }

  return (
    <div className={cn("space-y-3", className)}>
      <div className="relative pl-7 space-y-3 before:absolute before:left-3 before:top-3 before:bottom-3 before:w-0.5 before:bg-border-light">
        {events.map((evt) => {
          const isLogin = evt.kind === "login";
          const isBreak = evt.kind === "break";
          const isLogout = evt.kind === "logout";

          return (
            <div key={evt.id} className="relative group text-xs">
              {/* Timeline Event Icon Node */}
              <div
                className={cn(
                  "absolute -left-7 top-2.5 w-6 h-6 rounded-full border flex items-center justify-center bg-white transition-all",
                  isLogin && "border-black/20 text-black",
                  isBreak &&
                    (evt.isActive
                      ? "border-amber-500 bg-amber-50 text-amber-700"
                      : "border-amber-300 text-amber-700"),
                  isLogout &&
                    (evt.isAuto || evt.isEarly
                      ? "border-rose-300 text-rose-600"
                      : "border-border-light text-text-secondary")
                )}
              >
                {isLogin ? (
                  <LogIn className="w-3 h-3" />
                ) : isBreak ? (
                  <Coffee className="w-3 h-3" />
                ) : (
                  <LogOut className="w-3 h-3" />
                )}
              </div>

              {/* Event Row Card */}
              <div className="px-3.5 py-2.5 rounded-xl bg-card-subtle/70 border border-border-light flex items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-text-primary">{evt.title}</span>
                    {isBreak && evt.isActive && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                        On break
                      </span>
                    )}
                    {isLogout && evt.isEarly && !evt.isAuto && (
                      <span className="text-[10px] font-semibold text-rose-600">
                        Early
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-text-secondary truncate">{evt.subtitle}</p>
                </div>

                <div className="text-right shrink-0 space-y-0.5">
                  <span className="text-xs font-mono font-semibold text-black tabular-nums block">
                    {evt.timeFormatted}
                  </span>
                  {evt.durationText && (
                    <span
                      className={cn(
                        "text-[10px] font-mono font-semibold tabular-nums block",
                        evt.isActive ? "text-amber-700" : "text-text-tertiary"
                      )}
                    >
                      {evt.durationText}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
