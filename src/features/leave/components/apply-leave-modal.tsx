"use client";

import * as React from "react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import {
  useLeaveTypes,
  useLeaveBalances,
  useLeavePolicies,
  useLeaveRequests,
  useRequestLeave,
  useZenXeaPolicyConfig,
} from "../hooks/use-leave";
import { format } from "date-fns";
import { AlertCircle, Calendar, Info } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAppSession } from "@/components/shell/app-shell";
import { getEmployeeWorkDate } from "@/lib/date/timezone";
import { DEFAULT_ZENXEA_POLICY_CONFIG } from "../policy-config";
import { isDemoModeEnabled } from "@/lib/config/demo";
import {
  evaluateLeaveApplication,
  normalizeLeaveCategoryCode,
} from "../zenxea-leave-engine";
import { deduplicateLeaveTypes } from "../leave-balances";

interface ApplyLeaveModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ApplyLeaveModal({ open, onOpenChange }: ApplyLeaveModalProps) {
  const supabase = React.useMemo(() => createClient(), []);
  const { userId, organizationId, timezone } = useAppSession();
  const { data: rawLeaveTypes = [] } = useLeaveTypes();
  const { data: balances = [] } = useLeaveBalances(userId || undefined, {
    selfOnly: true,
    organizationId,
  });
  const { data: policies = [] } = useLeavePolicies();
  const { data: existingRequests = [] } = useLeaveRequests("all", {
    selfOnly: true,
    employeeId: userId,
  });
  const { data: policyConfig = DEFAULT_ZENXEA_POLICY_CONFIG } = useZenXeaPolicyConfig();
  const requestLeaveMutation = useRequestLeave();

  const leaveTypes = React.useMemo(
    () =>
      deduplicateLeaveTypes(rawLeaveTypes, {
        balances,
        policies,
        organizationId,
        unpaidLeaveEnabled: Boolean((policyConfig as any)?.unpaidLeaveEnabled),
      }),
    [rawLeaveTypes, balances, policies, organizationId, policyConfig]
  );

  const [leaveTypeId, setLeaveTypeId] = React.useState<string>("");
  const [startDate, setStartDate] = React.useState<string>(format(new Date(), "yyyy-MM-dd"));
  const [endDate, setEndDate] = React.useState<string>(format(new Date(), "yyyy-MM-dd"));
  const [dayPart, setDayPart] = React.useState<"full" | "first_half" | "second_half">("full");
  const [reason, setReason] = React.useState<string>("");
  const [holidays, setHolidays] = React.useState<Array<{ date: string; name: string }>>([]);
  const [joiningDate, setJoiningDate] = React.useState<string | null>(null);

  React.useEffect(() => {
    async function loadContext() {
      if (isDemoModeEnabled()) return;
      try {
        const { data, error } = await supabase.from("holidays").select("*");
        if (!error && Array.isArray(data)) {
          setHolidays(
            data
              .filter(
                (h: any) =>
                  h.is_active !== false &&
                  (!h.organization_id || !organizationId || h.organization_id === organizationId)
              )
              .map((h: any) => ({
                date: String(h.date || h.holiday_date || "").slice(0, 10),
                name: String(h.name || "Holiday"),
              }))
              .filter((h: any) => Boolean(h.date))
          );
        }
      } catch {}

      if (userId) {
        try {
          const empRes = await supabase
            .from("employees")
            .select("*")
            .eq("id", userId)
            .maybeSingle();
          const row = empRes?.data as any;
          if (row) setJoiningDate(row.joining_date || row.hire_date || null);
        } catch {}
      }
    }
    if (open) {
      loadContext();
    }
  }, [supabase, userId, open]);

  // Select first leave type by default (prefer EL, CL, SL) and keep selection valid after deduplication
  React.useEffect(() => {
    if (
      leaveTypes.length > 0 &&
      (!leaveTypeId || !leaveTypes.some((t) => t.id === leaveTypeId))
    ) {
      const preferred =
        leaveTypes.find((t) => ["EL", "CL", "SL", "PL"].includes(t.code)) || leaveTypes[0];
      setLeaveTypeId(preferred.id);
    }
  }, [leaveTypes, leaveTypeId]);

  // Reset dayPart to "full" if half-day gets disabled for selected category
  const selectedType = leaveTypes.find((t) => t.id === leaveTypeId);
  const categoryCode = normalizeLeaveCategoryCode(selectedType?.code);
  const isHalfDayAllowedForCategory =
    policyConfig.halfDayEnabled &&
    (!["EL", "CL", "SL"].includes(categoryCode) ||
      policyConfig.halfDayEligibleCategories.includes(categoryCode as any));

  React.useEffect(() => {
    if (!isHalfDayAllowedForCategory && dayPart !== "full") {
      setDayPart("full");
    }
  }, [isHalfDayAllowedForCategory, dayPart]);

  const selectedBalance = balances.find((b) => b.leave_type_id === leaveTypeId);
  const selectedPolicy = policies.find((p) => p.leave_type_id === leaveTypeId);
  const pendingDaysForType = React.useMemo(
    () =>
      existingRequests
        .filter((r) => r.status === "pending" && r.leave_type_id === leaveTypeId)
        .reduce((acc, r) => acc + Number(r.total_days || 0), 0),
    [existingRequests, leaveTypeId]
  );

  const referenceLocalDate = React.useMemo(
    () => getEmployeeWorkDate(timezone || "Asia/Kolkata"),
    [timezone]
  );

  const evaluation = React.useMemo(() => {
    const existingYearReqs = existingRequests
      .filter((r) => r.leave_type_id === leaveTypeId)
      .map((r) => ({
        start_date: r.start_date,
        end_date: r.end_date,
        total_days: r.total_days,
        status: r.status,
      }));

    return evaluateLeaveApplication({
      categoryCode,
      startDate,
      endDate,
      dayPart,
      holidays,
      joiningDate,
      referenceLocalDate,
      existingYearElRequests: existingYearReqs,
      balanceRow: selectedBalance || null,
      pendingDays: pendingDaysForType,
      config: policyConfig,
    });
  }, [
    categoryCode,
    startDate,
    endDate,
    dayPart,
    holidays,
    joiningDate,
    referenceLocalDate,
    existingRequests,
    leaveTypeId,
    selectedBalance,
    pendingDaysForType,
    policyConfig,
  ]);

  const perCategoryMonthlyAllocation = React.useMemo(() => {
    if (categoryCode === "EL") return Number(policyConfig.elMonthlyAccrualDays ?? 1);
    if (categoryCode === "CL") return Number(policyConfig.clMonthlyAccrualDays ?? 1);
    if (categoryCode === "SL") return Number(policyConfig.slMonthlyAccrualDays ?? 1);
    return selectedPolicy?.monthly_cap ? Number(selectedPolicy.monthly_cap) : null;
  }, [categoryCode, policyConfig, selectedPolicy]);

  const combinedMonthlyAllocation = React.useMemo(
    () =>
      Number(
        (
          Number(policyConfig.elMonthlyAccrualDays ?? 1) +
          Number(policyConfig.clMonthlyAccrualDays ?? 1) +
          Number(policyConfig.slMonthlyAccrualDays ?? 1)
        ).toFixed(2)
      ),
    [policyConfig]
  );

  const isExceedingMonthlyCap =
    perCategoryMonthlyAllocation !== null &&
    perCategoryMonthlyAllocation > 0 &&
    evaluation.deductibleDays > perCategoryMonthlyAllocation;

  const canSubmit =
    Boolean(leaveTypeId) &&
    reason.trim().length >= 3 &&
    evaluation.allowed &&
    evaluation.deductibleDays > 0 &&
    !requestLeaveMutation.isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    await requestLeaveMutation.mutateAsync({
      leaveTypeId,
      startDate,
      endDate,
      dayPart,
      totalDays: evaluation.deductibleDays,
      reason: reason.trim(),
    });

    onOpenChange(false);
    setReason("");
  };

  const guidelineCopy =
    categoryCode === "EL"
      ? `EL Policy: ${policyConfig.elContinuousServiceMonthsRequired}m service eligibility, ${policyConfig.elAdvanceNoticeDays}-day notice, max ${policyConfig.elMaxConsecutiveWorkingDays} consecutive working days (${policyConfig.elMaxLongBreaksPerYear} long breaks/yr), Sundays & holidays excluded.`
      : categoryCode === "CL"
      ? `CL Policy: ${policyConfig.clAdvanceNoticeDays}-day advance notice when foreseeable (emergency requests permitted), Sundays & holidays excluded.`
      : categoryCode === "SL"
      ? "SL Policy: Urgent and retrospective health submissions supported, Sundays & holidays excluded."
      : "";

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Apply for Leave"
      description="Separate EL, CL, and SL policies evaluated automatically before submission."
    >
      <form
        onSubmit={handleSubmit}
        className="flex flex-col w-full min-w-0 box-border"
      >
        <div className="space-y-4 w-full min-w-0 box-border px-1 py-0.5">
        {/* Leave Type Select */}
        <div>
          <label className="block text-xs font-bold text-text-secondary mb-1">
            Leave Category (Separate Balances)
          </label>
          <select
            value={leaveTypeId}
            onChange={(e) => setLeaveTypeId(e.target.value)}
            className="w-full px-3 py-2 text-sm bg-card border border-border-light rounded-xl text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple"
          >
            {leaveTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({normalizeLeaveCategoryCode(t.code)})
              </option>
            ))}
          </select>
          {selectedBalance && (
            <p className="text-[11px] text-text-tertiary mt-1 flex items-center justify-between gap-2">
              <span>
                Available {categoryCode}:{" "}
                <strong className="text-text-primary">{evaluation.availableBalance} days</strong>
                {pendingDaysForType > 0 && (
                  <span className="ml-1 text-amber-600">
                    ({pendingDaysForType}d pending
                    {policyConfig.reservePendingBalances ? " reserved" : " separate"})
                  </span>
                )}
              </span>
              {perCategoryMonthlyAllocation !== null && (
                <span>
                  Monthly accrual:{" "}
                  <strong className="text-text-primary">
                    {perCategoryMonthlyAllocation}d/month
                  </strong>{" "}
                  ({combinedMonthlyAllocation}d/month combined)
                </span>
              )}
            </p>
          )}
        </div>

        {/* Day Part Selector (Configurable TBD toggle) */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="block text-xs font-bold text-text-secondary">
              Day Duration
            </label>
            {!isHalfDayAllowedForCategory && (
              <span className="text-[10px] text-text-tertiary">
                Half-day disabled for {categoryCode} in policy settings
              </span>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2">
            {[
              { id: "full", label: "Full Day" },
              { id: "first_half", label: "First Half" },
              { id: "second_half", label: "Second Half" },
            ].map((d) => {
              const disabled = d.id !== "full" && !isHalfDayAllowedForCategory;
              return (
                <button
                  key={d.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setDayPart(d.id as any);
                    if (d.id !== "full") {
                      setEndDate(startDate);
                    }
                  }}
                  className={`py-2 px-2 text-xs font-bold rounded-xl border text-center transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                    dayPart === d.id
                      ? "bg-brand-purple text-white border-brand-purple shadow-sm"
                      : "bg-card-subtle text-text-secondary border-border-light hover:bg-card"
                  }`}
                >
                  {d.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Date Range Inputs */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-text-secondary mb-1">
              Start Date
            </label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                if (dayPart !== "full") {
                  setEndDate(e.target.value);
                }
              }}
              className="w-full px-3 py-2 text-sm bg-card border border-border-light rounded-xl text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-text-secondary mb-1">
              End Date
            </label>
            <input
              type="date"
              value={endDate}
              disabled={dayPart !== "full"}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-card border border-border-light rounded-xl text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple disabled:opacity-50"
            />
          </div>
        </div>

        {/* Working Days Estimate Badge */}
        <div className="flex items-center justify-between px-3 py-2 bg-card-subtle border border-border-light rounded-xl text-xs">
          <span className="text-text-secondary flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 text-brand-purple shrink-0" />
            <span>
              Deductible {categoryCode} Days
              {evaluation.excludedWeeklyOffDays > 0 || evaluation.excludedHolidayDays > 0
                ? ` (excl. ${evaluation.excludedWeeklyOffDays} weekly off / ${evaluation.excludedHolidayDays} hol)`
                : ""}
            </span>
          </span>
          <span className="font-extrabold text-brand-purple text-sm">
            {evaluation.deductibleDays} day{evaluation.deductibleDays === 1 ? "" : "s"}
          </span>
        </div>

        {/* Policy Guideline & Live Flagging Banner */}
        {(guidelineCopy || evaluation.flags.length > 0) && (
          <div className="p-2.5 rounded-xl bg-card border border-border-light text-[11px] space-y-1.5">
            {guidelineCopy && (
              <p className="text-text-tertiary flex items-start gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-brand-purple shrink-0 mt-0.5" />
                <span>{guidelineCopy}</span>
              </p>
            )}
            {evaluation.flags.map((flag) => (
              <p
                key={flag.code}
                className={`font-semibold flex items-start gap-1 pl-5 ${
                  flag.severity === "warning" ? "text-amber-600" : "text-blue-600"
                }`}
              >
                <AlertCircle className="w-3 h-3 shrink-0 mt-0.5" />
                <span>{flag.message}</span>
              </p>
            ))}
          </div>
        )}

        {/* Blocking Validation Errors */}
        {evaluation.blockingErrors.map((err, i) => (
          <div key={i} className="flex items-center gap-1.5 text-xs text-rose-500 font-medium">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{err}</span>
          </div>
        ))}
        {isExceedingMonthlyCap && perCategoryMonthlyAllocation !== null && (
          <div className="flex items-center gap-1.5 text-xs text-amber-600 font-medium">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>
              Note: Requested {evaluation.deductibleDays} days exceeds standard monthly accrual of{" "}
              {perCategoryMonthlyAllocation}d/month for {categoryCode} ({combinedMonthlyAllocation}d/month
              combined across EL, CL, SL); uses your accumulated {categoryCode} balance.
            </span>
          </div>
        )}

        {/* Reason */}
        <div className="w-full min-w-0 box-border">
          <label className="block text-xs font-bold text-text-secondary mb-1">
            Reason / Exception Note
          </label>
          <textarea
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Briefly state reason for leave (or exception justification if short-notice)..."
            className="block w-full min-w-0 box-border px-3 py-2 text-sm bg-card border border-border-light rounded-xl text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-brand-purple resize-none"
          />
        </div>
        </div>

        {/* Footer Actions */}
        <div className="shrink-0 pt-3 mt-4 border-t border-border-light/60 flex items-center justify-end gap-2.5 px-1 box-border">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={requestLeaveMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!canSubmit}
            isLoading={requestLeaveMutation.isPending}
          >
            Submit Leave Request
          </Button>
        </div>
      </form>
    </Modal>
  );
}
