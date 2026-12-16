"use client";

import * as React from "react";
import { BentoCard } from "@/components/bento/bento-card";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import {
  useLateArrivals,
  useReviewLateArrival,
} from "@/features/leave/hooks/use-leave";
import type { LateArrivalEventRecord } from "@/features/attendance/late-arrival";
import { AlertTriangle, CheckCircle2, Clock, ShieldAlert } from "lucide-react";
import { cn } from "@/lib/utils";

interface LateArrivalPanelProps {
  isHrOrAdmin?: boolean;
}

export function LateArrivalPanel({ isHrOrAdmin = false }: LateArrivalPanelProps) {
  const {
    data: selfData,
    isLoading,
    isError: isSelfError,
    error: selfError,
    refetch: refetchSelf,
  } = useLateArrivals("self");
  const {
    data: orgData,
    isLoading: isOrgLoading,
    isError: isOrgError,
    error: orgError,
    refetch: refetchOrg,
  } = useLateArrivals(isHrOrAdmin ? "organization" : "self");
  const reviewMutation = useReviewLateArrival();

  const [reviewTarget, setReviewTarget] = React.useState<LateArrivalEventRecord | null>(null);
  const [reviewStatus, setReviewStatus] = React.useState<"approved" | "excused" | "flagged">("excused");
  const [reviewNotes, setReviewNotes] = React.useState("");
  const [page, setPage] = React.useState(1);
  const pageSize = 10;

  const graceUsed = selfData?.grace_used_count ?? 0;
  const graceAllowance = selfData?.monthly_grace_allowance ?? 3;
  const thresholdMins = selfData?.grace_threshold_minutes ?? 15;
  const eventsToDisplay =
    isHrOrAdmin && orgData?.events
      ? orgData.events.filter((e) => e.result !== "on_time")
      : (selfData?.events || []).filter((e) => e.result !== "on_time");
  const totalPages = Math.max(1, Math.ceil(eventsToDisplay.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * pageSize;
  const pagedEvents = eventsToDisplay.slice(pageStart, pageStart + pageSize);
  const panelLoading = isLoading || (isHrOrAdmin && isOrgLoading && !orgData);
  const panelError = isHrOrAdmin && isOrgError ? orgError : isSelfError ? selfError : null;

  const handleSaveReview = async () => {
    if (!reviewTarget || reviewNotes.trim().length < 3) return;
    await reviewMutation.mutateAsync({
      eventId: reviewTarget.id,
      hrReviewStatus: reviewStatus,
      hrReviewNotes: reviewNotes.trim(),
    });
    setReviewTarget(null);
    setReviewNotes("");
  };

  return (
    <BentoCard className="p-5 border-border-light">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border-light/60 pb-3">
        <div>
          <h2 className="text-sm font-semibold text-text-primary flex items-center gap-2">
            <Clock className="w-4 h-4 text-brand-purple" />
            <span>Late-Arrival &amp; Monthly Grace Tracker</span>
          </h2>
          <p className="text-[11px] text-text-secondary mt-0.5">
            {thresholdMins}-minute grace threshold • Resets monthly in your local timezone (
            {selfData?.timezone || "Asia/Kolkata"} • {selfData?.local_month || "Current month"}) •
            No leave auto-deducted
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            className={cn(
              "px-2.5 py-1 rounded-full text-xs font-bold border",
              graceUsed >= graceAllowance
                ? "bg-amber-50 text-amber-700 border-amber-200"
                : "bg-card-subtle text-text-primary border-border-light"
            )}
          >
            Grace Used: {graceUsed} / {graceAllowance}
          </span>
        </div>
      </div>

      {panelLoading ? (
        <div role="status" className="py-6 text-center text-xs text-text-tertiary">
          Loading late-arrival events...
        </div>
      ) : panelError ? (
        <div
          role="alert"
          className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 flex items-center justify-between gap-3 text-xs text-rose-800"
        >
          <span>
            {panelError instanceof Error
              ? panelError.message
              : "Failed to load late-arrival records."}
          </span>
          <button
            type="button"
            onClick={() => {
              refetchSelf();
              if (isHrOrAdmin) refetchOrg();
            }}
            className="px-2.5 py-1 rounded border border-rose-300 bg-white font-semibold hover:bg-rose-100 cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      ) : eventsToDisplay.length === 0 ? (
        <div className="py-5 flex items-center gap-2.5 text-xs text-text-secondary">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>
            No late arrivals recorded this month ({graceAllowance} grace occurrences available up to{" "}
            {thresholdMins} min after shift start).
          </span>
        </div>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-border-light/60 text-[10px] font-bold uppercase text-text-tertiary">
                {isHrOrAdmin && <th className="py-2 pr-3">Employee</th>}
                <th className="py-2 pr-3">Local Date</th>
                <th className="py-2 pr-3">Shift vs Check-In</th>
                <th className="py-2 pr-3">Late</th>
                <th className="py-2 pr-3">Policy Result</th>
                <th className="py-2 pr-3">HR Review</th>
                {isHrOrAdmin && <th className="py-2 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border-light/40">
              {pagedEvents.map((ev) => (
                <tr key={`${ev.id}-${ev.local_date}`}>
                  {isHrOrAdmin && (
                    <td className="py-2.5 pr-3 font-semibold text-text-primary">
                      {ev.employee_name || ev.employee_id}
                    </td>
                  )}
                  <td className="py-2.5 pr-3 text-text-secondary font-mono">
                    {ev.local_date}
                    <span className="block text-[10px] text-text-tertiary">{ev.timezone}</span>
                  </td>
                  <td className="py-2.5 pr-3 text-text-secondary font-mono">
                    {ev.scheduled_start.slice(0, 5)} → {ev.actual_check_in_local.slice(0, 5)}
                  </td>
                  <td className="py-2.5 pr-3 font-bold text-text-primary">
                    {ev.minutes_late}m (#{ev.occurrence_number})
                  </td>
                  <td className="py-2.5 pr-3">
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border",
                        ev.result === "grace_used" &&
                          "bg-blue-50 text-blue-700 border-blue-200",
                        ev.result === "hr_review" &&
                          "bg-amber-50 text-amber-700 border-amber-200",
                        ev.result === "immediate_exception" &&
                          "bg-rose-50 text-rose-700 border-rose-200"
                      )}
                    >
                      {ev.result === "immediate_exception" ? (
                        <ShieldAlert className="w-3 h-3" />
                      ) : ev.result === "hr_review" ? (
                        <AlertTriangle className="w-3 h-3" />
                      ) : null}
                      <span>{ev.result_label}</span>
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 text-[11px] text-text-secondary">
                    <span className="capitalize font-semibold">{ev.hr_review_status.replace(/_/g, " ")}</span>
                    {ev.hr_review_notes && (
                      <span className="block text-[10px] text-text-tertiary truncate max-w-[200px]">
                        {ev.hr_review_notes}
                      </span>
                    )}
                    {(ev.hr_reviewed_by_name || ev.hr_reviewed_by || ev.hr_reviewed_at) && (
                      <span className="block text-[10px] text-text-tertiary mt-0.5">
                        {ev.hr_reviewed_by_name || ev.hr_reviewed_by
                          ? `By ${ev.hr_reviewed_by_name || ev.hr_reviewed_by}`
                          : ""}
                        {ev.hr_reviewed_at
                          ? `${ev.hr_reviewed_by_name || ev.hr_reviewed_by ? " • " : ""}${String(
                              ev.hr_reviewed_at
                            )
                              .slice(0, 16)
                              .replace("T", " ")}`
                          : ""}
                      </span>
                    )}
                  </td>
                  {isHrOrAdmin && (
                    <td className="py-2.5 text-right">
                      {(ev.result === "hr_review" || ev.result === "immediate_exception") && (
                        <button
                          type="button"
                          onClick={() => {
                            setReviewTarget(ev);
                            setReviewStatus("excused");
                            setReviewNotes(ev.hr_review_notes || "");
                          }}
                          className="px-2.5 py-1 rounded-lg bg-card-subtle border border-border-light text-[11px] font-bold hover:bg-card cursor-pointer"
                        >
                          Review
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {totalPages > 1 && (
            <div className="mt-3 flex items-center justify-between border-t border-border-light/60 pt-2.5 text-[11px] text-text-secondary">
              <span>
                Showing {pageStart + 1}–{Math.min(pageStart + pageSize, eventsToDisplay.length)} of{" "}
                {eventsToDisplay.length}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-2 py-1 rounded border border-border-light bg-card hover:bg-card-subtle disabled:opacity-40 cursor-pointer"
                >
                  Previous
                </button>
                <span className="px-1.5 font-medium">
                  Page {safePage} of {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-2 py-1 rounded border border-border-light bg-card hover:bg-card-subtle disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <Modal
        open={Boolean(reviewTarget)}
        onOpenChange={(open) => !open && setReviewTarget(null)}
        title="HR Late-Arrival Review"
        description={
          reviewTarget
            ? `${reviewTarget.employee_name || "Employee"} • ${reviewTarget.local_date} (${reviewTarget.minutes_late}m late — ${reviewTarget.result_label})`
            : ""
        }
      >
        <div className="space-y-3 pt-2 text-xs">
          <div>
            <label className="block font-bold text-text-secondary mb-1">Review Outcome</label>
            <select
              value={reviewStatus}
              onChange={(e) => setReviewStatus(e.target.value as any)}
              className="w-full px-3 py-2 bg-card border border-border-light rounded-xl"
            >
              <option value="excused">Excused (No penalty)</option>
              <option value="approved">Approved Exception</option>
              <option value="flagged">Flagged for Follow-up</option>
            </select>
          </div>
          <div>
            <label className="block font-bold text-text-secondary mb-1">HR Review Notes</label>
            <textarea
              rows={3}
              value={reviewNotes}
              onChange={(e) => setReviewNotes(e.target.value)}
              placeholder="Document review rationale (preserved in audit history)..."
              className="w-full px-3 py-2 bg-card border border-border-light rounded-xl resize-none"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setReviewTarget(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleSaveReview}
              disabled={reviewNotes.trim().length < 3 || reviewMutation.isPending}
              isLoading={reviewMutation.isPending}
            >
              Save Review
            </Button>
          </div>
        </div>
      </Modal>
    </BentoCard>
  );
}
