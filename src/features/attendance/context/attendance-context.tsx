"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  useAttendanceToday,
  TodayAttendanceData,
  AttendanceSessionItem,
} from "../hooks/use-attendance-today";
import { calculateElapsedSeconds } from "@/lib/date/timezone";
import { createClient } from "@/lib/supabase/client";
import {
  DEFAULT_MAX_BREAK_MINUTES,
  computeBreakElapsedMs,
  parseNoteBreaks,
} from "@/features/attendance/break-note";

const HEARTBEAT_INTERVAL_MS = 20_000;
const SHIFT_REMINDER_INTERVAL_MS = 30_000;
const BREAK_OVERSTAY_GRACE_MINUTES = 15;

/**
 * Runs a callback on a fixed interval using a Blob Web Worker when available
 * so background browser tabs are not throttled past the 1-minute tab-close grace window.
 */
function startUnthrottledInterval(callback: () => void, intervalMs: number): () => void {
  if (typeof window !== "undefined" && typeof Worker !== "undefined" && typeof Blob !== "undefined") {
    try {
      const workerCode = `setInterval(() => postMessage("tick"), ${intervalMs});`;
      const blob = new Blob([workerCode], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url);
      worker.onmessage = () => callback();
      return () => {
        worker.terminate();
        URL.revokeObjectURL(url);
      };
    } catch {
      // Fallback to window.setInterval if Worker creation is blocked (e.g. CSP/jsdom)
    }
  }
  const timer = setInterval(callback, intervalMs);
  return () => clearInterval(timer);
}

interface AttendanceContextValue {
  data: TodayAttendanceData | undefined;
  isLoading: boolean;
  activeSession: AttendanceSessionItem | null;
  isCheckedIn: boolean;
  isOnBreak: boolean;
  activeBreak: any | null;
  maxBreakMinutes: number;
  elapsedSeconds: number;
  formattedTime: string;
  refetch: () => Promise<any>;
}

const AttendanceContext = React.createContext<AttendanceContextValue | null>(null);

function parseActiveSessionBreaks(rawNote: string | null) {
  const noteState = parseNoteBreaks(rawNote);
  let completedSec = 0;
  let activeBreak = null;
  for (const b of noteState.breaks) {
    if (b.status === "active") {
      activeBreak = b;
    } else if (b.status === "completed" && b.startTime && b.endTime) {
      const dur = Math.max(
        0,
        Math.floor((new Date(b.endTime).getTime() - new Date(b.startTime).getTime()) / 1000)
      );
      completedSec += dur;
    }
  }
  return { activeBreak, completedBreakSeconds: completedSec };
}

export function AttendanceProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const supabase = React.useMemo(() => createClient(), []);
  const [hasAuthenticatedSession, setHasAuthenticatedSession] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    const evaluateSession = async (session: any) => {
      if (!session?.access_token) {
        if (active) setHasAuthenticatedSession(false);
        return;
      }
      const isAuthRoute =
        typeof window !== "undefined" &&
        /^\/(login|mfa-challenge|mfa-setup|forgot-password|auth)(\/|$)/.test(
          window.location.pathname
        );
      if (isAuthRoute) {
        if (active) setHasAuthenticatedSession(false);
        return;
      }
      try {
        const mfaApi = (supabase.auth as any)?.mfa;
        if (mfaApi && typeof mfaApi.getAuthenticatorAssuranceLevel === "function") {
          const { data: aalData } = await mfaApi.getAuthenticatorAssuranceLevel();
          if (aalData?.nextLevel === "aal2" && aalData?.currentLevel !== "aal2") {
            if (active) setHasAuthenticatedSession(false);
            return;
          }
        }
      } catch {}
      if (active) setHasAuthenticatedSession(true);
    };

    const authClient = (supabase as any)?.auth;
    if (authClient && typeof authClient.getSession === "function") {
      authClient
        .getSession()
        .then(({ data: sessionData }: any) => evaluateSession(sessionData?.session))
        .catch(() => {});
    }

    const subResult =
      authClient && typeof authClient.onAuthStateChange === "function"
        ? authClient.onAuthStateChange((_event: any, session: any) => {
            void evaluateSession(session);
          })
        : null;
    const subscription = subResult?.data?.subscription;

    return () => {
      active = false;
      subscription?.unsubscribe();
    };
  }, [supabase]);

  const { data, isLoading, refetch } = useAttendanceToday();
  const activeSession = data?.activeSession || null;
  const isCheckedIn = Boolean(activeSession);
  const checkInAt = activeSession?.check_in_at || null;
  const [maxBreakMinutes, setMaxBreakMinutes] = React.useState<number>(DEFAULT_MAX_BREAK_MINUTES);
  const timeoutSyncInFlightRef = React.useRef<boolean>(false);

  const { activeBreak, completedBreakSeconds } = React.useMemo(() => {
    return parseActiveSessionBreaks(activeSession?.note || null);
  }, [activeSession?.note]);

  const isOnBreak = Boolean(activeBreak);

  // Authoritatively calculate continuous active session elapsed seconds without pausing during breaks
  const computeWorkedSeconds = React.useCallback(() => {
    if (!checkInAt) return 0;
    return calculateElapsedSeconds(checkInAt);
  }, [checkInAt]);

  const [elapsedSeconds, setElapsedSeconds] = React.useState<number>(computeWorkedSeconds);

  React.useEffect(() => {
    setElapsedSeconds(computeWorkedSeconds());
    if (!checkInAt) {
      return;
    }

    const interval = setInterval(() => {
      setElapsedSeconds(computeWorkedSeconds());
    }, 1000);

    return () => clearInterval(interval);
  }, [checkInAt, computeWorkedSeconds]);

  // Hydrate configured organization max break threshold when checked in
  React.useEffect(() => {
    if (!isCheckedIn || !hasAuthenticatedSession) return;
    let cancelled = false;
    fetch("/api/attendance/breaks", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (!cancelled && typeof payload?.maxBreakMinutes === "number" && payload.maxBreakMinutes > 0) {
          setMaxBreakMinutes(payload.maxBreakMinutes);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isCheckedIn, activeSession?.id, activeBreak?.id]);

  const syncTimeoutCheck = React.useCallback(async () => {
    if (timeoutSyncInFlightRef.current) return false;
    timeoutSyncInFlightRef.current = true;
    try {
      const res = await fetch("/api/attendance/process-timeouts", {
        method: "POST",
        cache: "no-store",
      });
      if (!res.ok) return false;
      const payload = await res.json().catch(() => null);
      if (payload?.timedOut) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["attendance", "today"] }),
          queryClient.invalidateQueries({ queryKey: ["notifications"] }),
        ]);
        toast.warning("Automatic Sign-Out Notice", {
          description:
            "You were automatically checked out 20 minutes after your shift ended. Please log out next time properly.",
          id: "attendance-auto-logout",
          duration: 8000,
        });
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      timeoutSyncInFlightRef.current = false;
    }
  }, [queryClient]);

  // Process any stale sessions on initial load / tab focus BEFORE refreshing heartbeat
  React.useEffect(() => {
    if (!hasAuthenticatedSession) return;
    void syncTimeoutCheck();
    const onFocusOrVisible = () => {
      if (document.visibilityState === "visible") {
        void syncTimeoutCheck();
      }
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [hasAuthenticatedSession, syncTimeoutCheck]);

  // Send heartbeats every 20s while the Pulse tab is open (even in background tabs or when mouse/keyboard is idle).
  // Only closing the tab for > 1 minute (or exceeding break grace) ends the session.
  React.useEffect(() => {
    if (!isCheckedIn || !hasAuthenticatedSession) return;

    const sendHeartbeat = async () => {
      try {
        const res = await fetch("/api/attendance/heartbeat", {
          method: "POST",
          cache: "no-store",
        });
        if (res.ok) {
          const json = await res.json().catch(() => null);
          if (json?.timedOut) {
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ["attendance", "today"] }),
              queryClient.invalidateQueries({ queryKey: ["notifications"] }),
            ]);
          }
        }
      } catch {}
    };

    const stopWorkerInterval = startUnthrottledInterval(() => {
      void sendHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);

    return () => {
      stopWorkerInterval();
    };
  }, [isCheckedIn, queryClient]);

  // Evaluate shift reminders (2m before start, late beyond grace, 2m before end, 5m after end)
  React.useEffect(() => {
    if (!hasAuthenticatedSession) return;
    const checkShiftReminders = async () => {
      try {
        const res = await fetch("/api/attendance/shift-reminders", {
          method: "POST",
          cache: "no-store",
        });
        if (!res.ok) return;
        const json = await res.json().catch(() => null);
        if (Array.isArray(json?.sent) && json.sent.length > 0) {
          await queryClient.invalidateQueries({ queryKey: ["notifications"] });
          for (const item of json.sent) {
            if (item.kind === "shift_late" || item.kind === "shift_ended") {
              toast.warning(item.title, { description: item.body, duration: 8000 });
            } else {
              toast.info(item.title, { description: item.body, duration: 8000 });
            }
          }
        }
      } catch {}
    };

    void checkShiftReminders();
    const stopReminderInterval = startUnthrottledInterval(() => {
      void checkShiftReminders();
    }, SHIFT_REMINDER_INTERVAL_MS);

    return () => {
      stopReminderInterval();
    };
  }, [hasAuthenticatedSession, queryClient]);

  // Monitor active break against allowed break duration + 15m grace window
  React.useEffect(() => {
    if (!hasAuthenticatedSession || !isOnBreak || !activeBreak?.startTime) {
      return;
    }

    const allowedBaseMinutes =
      activeBreak.type === "short_break"
        ? Math.min(15, maxBreakMinutes)
        : maxBreakMinutes;
    const expiryMs = (allowedBaseMinutes + BREAK_OVERSTAY_GRACE_MINUTES) * 60_000;

    const evaluateBreakOverstay = async () => {
      const elapsedMs = computeBreakElapsedMs(activeBreak.startTime);
      if (elapsedMs >= expiryMs) {
        await syncTimeoutCheck();
      }
    };

    void evaluateBreakOverstay();
    const interval = setInterval(() => {
      void evaluateBreakOverstay();
    }, 15_000);

    return () => {
      clearInterval(interval);
    };
  }, [isOnBreak, activeBreak?.startTime, activeBreak?.type, maxBreakMinutes, syncTimeoutCheck]);

  const formattedTime = React.useMemo(() => {
    const hours = Math.floor(elapsedSeconds / 3600);
    const minutes = Math.floor((elapsedSeconds % 3600) / 60);
    const seconds = elapsedSeconds % 60;
    return `${hours.toString().padStart(2, "0")}:${minutes
      .toString()
      .padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
  }, [elapsedSeconds]);

  const value = React.useMemo(
    () => ({
      data,
      isLoading,
      activeSession,
      isCheckedIn,
      isOnBreak,
      activeBreak,
      maxBreakMinutes,
      elapsedSeconds,
      formattedTime,
      refetch,
    }),
    [data, isLoading, activeSession, isCheckedIn, isOnBreak, activeBreak, maxBreakMinutes, elapsedSeconds, formattedTime, refetch]
  );

  return (
    <AttendanceContext.Provider value={value}>
      {children}
    </AttendanceContext.Provider>
  );
}

export function useAttendanceContext(): AttendanceContextValue {
  const context = React.useContext(AttendanceContext);
  if (!context) {
    throw new Error("useAttendanceContext must be used within an AttendanceProvider");
  }
  return context;
}

export function useOptionalAttendanceContext(): AttendanceContextValue | null {
  return React.useContext(AttendanceContext);
}

