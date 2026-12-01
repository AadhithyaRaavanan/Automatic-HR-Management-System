"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { toast } from "sonner";
import { isDemoModeEnabled } from "@/lib/config/demo";

export function useCheckIn() {
  const queryClient = useQueryClient();
  const supabase = createClient();

  return useMutation({
    mutationFn: async (note?: string) => {
      // 1. Call server API which authoritatively enforces shift hours
      const idempotencyKey = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
      const res = await fetch("/api/attendance/check-in", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ note: note || undefined }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        if (res.status === 403 && data.code === "OUTSIDE_SHIFT_HOURS") {
          throw new Error(data.message || "Check-in is not allowed outside your shift hours.");
        }
        if (res.status === 409 && data.code === "ACTIVE_SESSION_EXISTS") {
          // Immediately invalidate attendance queries to reflect existing session
          queryClient.invalidateQueries({ queryKey: ["attendance"] });
          throw new Error(data.error || "You are already checked in with an active session.");
        }
        if (res.status === 409 && data.code === "ALREADY_CHECKED_OUT") {
          queryClient.invalidateQueries({ queryKey: ["attendance"] });
          throw new Error(data.error || "You have already checked out for today's shift.");
        }
        if (isDemoModeEnabled()) {
          return { check_in_at: new Date().toISOString() };
        }
        throw new Error(data.error || data.message || "Failed to check in");
      }

      return data;
    },
    onSuccess: (data: any) => {
      toast.success("Checked in successfully!", {
        description: `Punch recorded authoritatively at ${new Date(
          data?.check_in_at || Date.now()
        ).toLocaleTimeString()}`,
      });
      queryClient.invalidateQueries({ queryKey: ["attendance"] });
    },
    onError: (err: Error) => {
      toast.error(err.message || "Failed to check in");
    },
  });
}
