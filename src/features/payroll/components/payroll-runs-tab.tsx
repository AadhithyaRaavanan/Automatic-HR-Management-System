"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bell,
  CalendarCheck,
  CalendarDays,
  CheckCircle2,
  ExternalLink,
  GitBranchPlus,
  IndianRupee,
  Layers,
  Loader2,
  Mail,
  RefreshCw,
  Send,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Modal } from "@/components/ui/modal";
import {
  PayrollRunStatus,
  PostPaymentRevisionDelta,
  canManagePayroll,
  formatDaysWorkedSubtext,
  formatInr,
  formatMonthKeyLabel,
  formatPayrollDate,
  formatPayrollDivisorLabel,
  getPayrollScheduleDisplay,
  getVerifiedProviderReference,
  groupPayrollExceptionsForDisplay,
  isPayslipPublishedToEmployee,
  splitPayrollLopAndDeductions,
} from "@/features/payroll/mock-data";
import { PayrollPeriodSelector } from "@/features/payroll/components/payroll-period-selector";
import type { PayrollCalculationResult } from "@/features/payroll/engine";
import type { PersistedPayrollRunRow } from "@/features/payroll/persistence";
import type {
  DirectoryPayrollEmployee,
  PayrollActionableException,
} from "@/features/payroll/server/payroll-data-loader";

interface PayrollRunsTabProps {
  employee: DirectoryPayrollEmployee;
  organizationId?: string | null;
  currentUserId?: string | null;
  userRole?: string | null;
  onNavigateToProfile?: () => void;
  initialMonthKey?: string;
  initialLiveCalculation?: PayrollCalculationResult | null;
  initialRun?: PersistedPayrollRunRow | null;
}

interface PayrollRevisionSummaryItem {
  id: string;
  run_version: number;
  status: PayrollRunStatus;
  net_pay: number;
  gross_pay: number;
  total_deductions: number;
  unpaid_days: number;
  revision_reason: string | null;
  payout_reference: string | null;
  paid_at: string | null;
  approved_at: string | null;
  approved_by: string | null;
  created_at: string | null;
  isPublished: boolean;
}

interface CachedRunSnapshot {
  run: PersistedPayrollRunRow | null;
  isStale: boolean;
  liveCalculation: PayrollCalculationResult | null;
  revisionSummary: PostPaymentRevisionDelta | null;
  revisions: PayrollRevisionSummaryItem[];
  exceptions: PayrollActionableException[];
  maskedPaymentDestination: string | null;
}

const LIFECYCLE_BADGE_STYLES: Record<PayrollRunStatus, string> = {
  DRAFT: "bg-card-subtle text-text-secondary border-border-light",
  NEEDS_REVIEW: "bg-amber-50 text-amber-700 border-amber-200",
  APPROVED: "bg-blue-50 text-blue-700 border-blue-200",
  PAYOUT_PENDING: "bg-indigo-50 text-indigo-700 border-indigo-200",
  PAID: "bg-emerald-50 text-emerald-700 border-emerald-200",
  FAILED: "bg-rose-50 text-rose-700 border-rose-200",
  RECONCILIATION_REQUIRED: "bg-orange-50 text-orange-700 border-orange-200",
};

const LIFECYCLE_STATUS_LABELS: Record<PayrollRunStatus, string> = {
  DRAFT: "Draft",
  NEEDS_REVIEW: "Needs Review",
  APPROVED: "Approved",
  PAYOUT_PENDING: "Payout Pending",
  PAID: "Paid",
  FAILED: "Failed",
  RECONCILIATION_REQUIRED: "Needs Reconciliation",
};

export function PayrollRunsTab({
  employee,
  organizationId,
  currentUserId,
  userRole,
  onNavigateToProfile,
  initialMonthKey = "2026-11",
  initialLiveCalculation = null,
  initialRun = null,
}: PayrollRunsTabProps) {
  const [selectedMonthKey, setSelectedMonthKey] = React.useState<string>(initialMonthKey);
  const isAdminOrHr = canManagePayroll(userRole);
  const [loading, setLoading] = React.useState(!initialLiveCalculation);
  const [busyAction, setBusyAction] = React.useState<string | null>(null);

  const [run, setRun] = React.useState<PersistedPayrollRunRow | null>(initialRun);
  const [isStale, setIsStale] = React.useState(false);
  const [liveCalc, setLiveCalc] = React.useState<PayrollCalculationResult | null>(
    initialLiveCalculation
  );
  const [revisionSummary, setRevisionSummary] = React.useState<PostPaymentRevisionDelta | null>(null);
  const [revisions, setRevisions] = React.useState<PayrollRevisionSummaryItem[]>([]);
  const [historyExpanded, setHistoryExpanded] = React.useState(false);
  const [exceptions, setExceptions] = React.useState<PayrollActionableException[]>([]);
  const [maskedDest, setMaskedDest] = React.useState<string | null>(null);

  const [revisionModalOpen, setRevisionModalOpen] = React.useState(false);
  const [revisionReason, setRevisionReason] = React.useState("");
  const [reconcileModalOpen, setReconcileModalOpen] = React.useState(false);
  const [utrReference, setUtrReference] = React.useState("");
  const [reconcileStatus, setReconcileStatus] = React.useState<"SETTLED" | "FAILED" | "MISMATCH">(
    "SETTLED"
  );
  const [settledAmountInput, setSettledAmountInput] = React.useState("");

  const monthLabel = React.useMemo(
    () => formatMonthKeyLabel(selectedMonthKey),
    [selectedMonthKey]
  );

  const runCacheRef = React.useRef<Map<string, CachedRunSnapshot>>(new Map());
  const activeAbortRef = React.useRef<AbortController | null>(null);

  const applySnapshotToState = React.useCallback(
    (cacheKey: string, payload: CachedRunSnapshot) => {
      runCacheRef.current.set(cacheKey, payload);
      setRun(payload.run);
      setIsStale(payload.isStale);
      setLiveCalc(payload.liveCalculation);
      setRevisionSummary(payload.revisionSummary);
      setRevisions(payload.revisions);
      setExceptions(payload.exceptions);
      setMaskedDest(payload.maskedPaymentDestination);
    },
    []
  );

  const fetchRunState = React.useCallback(
    async (opts?: { forceFresh?: boolean }) => {
      if (!employee?.employeeId) return;
      const cacheKey = `${employee.employeeId}:${selectedMonthKey}:${employee.profile.monthlySalary}:${employee.profile.updatedAt}`;
      const cached = !opts?.forceFresh ? runCacheRef.current.get(cacheKey) : undefined;

      if (cached) {
        setRun(cached.run);
        setIsStale(cached.isStale);
        setLiveCalc(cached.liveCalculation);
        setRevisionSummary(cached.revisionSummary);
        setRevisions(cached.revisions);
        setExceptions(cached.exceptions);
        setMaskedDest(cached.maskedPaymentDestination);
        setLoading(false);
      } else {
        setRun(null);
        setIsStale(false);
        setLiveCalc(null);
        setRevisionSummary(null);
        setRevisions([]);
        setExceptions([]);
        setMaskedDest(null);
        setLoading(true);
      }

      if (activeAbortRef.current) {
        activeAbortRef.current.abort();
      }
      const controller = new AbortController();
      activeAbortRef.current = controller;

      try {
        const res = await fetch(
          `/api/payroll/runs?employee_id=${encodeURIComponent(employee.employeeId)}&month=${encodeURIComponent(selectedMonthKey)}`,
          {
            cache: "no-store",
            credentials: "same-origin",
            headers: organizationId ? { "x-organization-id": organizationId } : undefined,
            signal: controller.signal,
          }
        );
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          toast.error(data?.error || "Failed to load payroll calculation.");
          return;
        }
        applySnapshotToState(cacheKey, {
          run: data.run || null,
          isStale: Boolean(data.isStale),
          liveCalculation: data.liveCalculation || null,
          revisionSummary: data.revisionSummary || null,
          revisions: Array.isArray(data.revisions) ? data.revisions : [],
          exceptions: Array.isArray(data.exceptions) ? data.exceptions : [],
          maskedPaymentDestination: data.maskedPaymentDestination || null,
        });
      } catch (err: any) {
        if (err?.name !== "AbortError") {
          toast.error("Network error loading payroll run.");
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [
      employee.employeeId,
      employee.profile.monthlySalary,
      employee.profile.updatedAt,
      organizationId,
      selectedMonthKey,
      applySnapshotToState,
    ]
  );

  React.useEffect(() => {
    fetchRunState();
    return () => {
      activeAbortRef.current?.abort();
    };
  }, [fetchRunState]);

  const currentStatus: PayrollRunStatus =
    run?.status ||
    (liveCalc?.hasBlockingExceptions ? "NEEDS_REVIEW" : "DRAFT");

  const isImmutable =
    currentStatus === "APPROVED" ||
    currentStatus === "PAYOUT_PENDING" ||
    currentStatus === "PAID";

  const hasSnapshotSalaryMismatch =
    !isImmutable &&
    Boolean(
      run?.calculation_breakdown &&
        liveCalc &&
        Math.round(Number(run.calculation_breakdown.monthlySalary || 0)) !==
          Math.round(Number(liveCalc.monthlySalary || 0))
    );

  const effectiveStale = isStale || hasSnapshotSalaryMismatch;

  const activeCalc: PayrollCalculationResult | null = React.useMemo(() => {
    if (run && !effectiveStale && run.calculation_breakdown) {
      return run.calculation_breakdown;
    }
    return liveCalc;
  }, [run, effectiveStale, liveCalc]);

  const handleCalculateSingle = async () => {
    setBusyAction("calculate");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/runs", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          action: "calculate",
          employeeId: employee.employeeId,
          monthKey: selectedMonthKey,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (data?.code === "SNAPSHOT_IMMUTABLE") {
          setRevisionModalOpen(true);
        }
        toast.error(data?.error || "Failed to calculate payroll draft.");
        return;
      }
      const cachePrefix = `${employee.employeeId}:${selectedMonthKey}:`;
      for (const k of Array.from(runCacheRef.current.keys())) {
        if (k.startsWith(cachePrefix)) {
          runCacheRef.current.delete(k);
        }
      }
      const cacheKey = `${cachePrefix}${employee.profile.monthlySalary}:${employee.profile.updatedAt}`;
      applySnapshotToState(cacheKey, {
        run: data.run || null,
        isStale: false,
        liveCalculation: data.liveCalculation || data.run?.calculation_breakdown || liveCalc,
        revisionSummary: data.revisionSummary ?? revisionSummary,
        revisions: Array.isArray(data.revisions) ? data.revisions : revisions,
        exceptions: Array.isArray(data.exceptions) ? data.exceptions : exceptions,
        maskedPaymentDestination: data.maskedPaymentDestination ?? maskedDest,
      });
      toast.success(`Saved ${monthLabel} draft for ${employee.fullName}.`);
    } catch {
      toast.error("Network error during payroll calculation.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleBatchCalculate = async () => {
    setBusyAction("batch");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/runs", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          action: "calculate",
          batch: true,
          monthKey: selectedMonthKey,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to batch calculate payroll.");
        return;
      }
      const okCount = (data.results || []).filter((r: any) => r.ok).length;
      const failCount = (data.results || []).length - okCount;
      runCacheRef.current.clear();
      toast.success(
        `Batch recalculated ${okCount} employee(s) for ${monthLabel}${failCount > 0 ? ` (${failCount} finalized skipped)` : ""}.`
      );
      await fetchRunState({ forceFresh: true });
    } catch {
      toast.error("Network error during batch calculation.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleApprove = async () => {
    if (!run?.id) {
      toast.error("Calculate & save a draft snapshot before approving.");
      return;
    }

    setBusyAction("approve");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/runs", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          action: "approve",
          runId: run.id,
          employeeId: employee.employeeId,
          monthKey: selectedMonthKey,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Approval blocked.");
        return;
      }
      const cacheKey = `${employee.employeeId}:${selectedMonthKey}:${employee.profile.monthlySalary}:${employee.profile.updatedAt}`;
      const updatedRun = data.run || run;
      const nextRevisions = Array.isArray(data.revisions)
        ? data.revisions
        : revisions.map((r) =>
            r.id === updatedRun?.id
              ? { ...r, status: updatedRun.status, approved_at: updatedRun.approved_at, approved_by: updatedRun.approved_by }
              : r
          );
      applySnapshotToState(cacheKey, {
        run: updatedRun,
        isStale: false,
        liveCalculation: liveCalc,
        revisionSummary,
        revisions: nextRevisions,
        exceptions,
        maskedPaymentDestination: maskedDest,
      });
      toast.success(`Approved ${monthLabel} payroll for ${employee.fullName}.`);
    } catch {
      toast.error("Network error while approving payroll.");
    } finally {
      setBusyAction(null);
    }
  };

  const handlePublish = async () => {
    if (!run?.id) return;

    setBusyAction("publish");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/payouts/initiate", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          runId: run.id,
          employeeId: employee.employeeId,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to initiate payout.");
        return;
      }
      const cacheKey = `${employee.employeeId}:${selectedMonthKey}:${employee.profile.monthlySalary}:${employee.profile.updatedAt}`;
      const updatedRun = data.run || run;
      applySnapshotToState(cacheKey, {
        run: updatedRun,
        isStale: false,
        liveCalculation: liveCalc,
        revisionSummary,
        revisions: revisions.map((r) =>
          r.id === updatedRun?.id ? { ...r, status: updatedRun.status } : r
        ),
        exceptions,
        maskedPaymentDestination: maskedDest,
      });
      toast.success(
        `Payout initiated (PAYOUT_PENDING) for ${employee.fullName}. Verify UTR settlement to finalize.`
      );
      setSettledAmountInput(
        String(
          revisionSummary?.hasPriorPaid
            ? revisionSummary.payableDelta
            : data.run?.net_pay || run.net_pay || activeCalc?.netPay || 0
        )
      );
    } catch {
      toast.error("Network error while initiating payout.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleReconcileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!run?.id) return;

    setBusyAction("reconcile");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/payouts/reconcile", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          runId: run.id,
          providerStatus: reconcileStatus,
          paymentReference: utrReference.trim() || undefined,
          settledAmount: settledAmountInput ? Number(settledAmountInput) : undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Settlement verification failed.");
        return;
      }
      const cacheKey = `${employee.employeeId}:${selectedMonthKey}:${employee.profile.monthlySalary}:${employee.profile.updatedAt}`;
      const updatedRun = data.run || run;
      applySnapshotToState(cacheKey, {
        run: updatedRun,
        isStale: false,
        liveCalculation: liveCalc,
        revisionSummary,
        revisions: revisions.map((r) =>
          r.id === updatedRun?.id
            ? {
                ...r,
                status: updatedRun.status,
                payout_reference: updatedRun.payout_reference,
                paid_at: updatedRun.paid_at,
                isPublished: isPayslipPublishedToEmployee(updatedRun),
              }
            : r
        ),
        exceptions,
        maskedPaymentDestination: maskedDest,
      });
      toast.success(`Reconciled payout status: ${data.run?.status}`);
      setReconcileModalOpen(false);
      setUtrReference("");
    } catch {
      toast.error("Network error during settlement verification.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateRevision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (revisionReason.trim().length < 3) {
      toast.error("Please enter a revision reason (at least 3 characters).");
      return;
    }

    setBusyAction("revise");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/runs", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          action: "revise",
          employeeId: employee.employeeId,
          monthKey: selectedMonthKey,
          revisionReason: revisionReason.trim(),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to create revision.");
        return;
      }
      const cacheKey = `${employee.employeeId}:${selectedMonthKey}:${employee.profile.monthlySalary}:${employee.profile.updatedAt}`;
      applySnapshotToState(cacheKey, {
        run: data.run || null,
        isStale: false,
        liveCalculation: data.liveCalculation || liveCalc,
        revisionSummary: data.revisionSummary ?? revisionSummary,
        revisions: Array.isArray(data.revisions) ? data.revisions : revisions,
        exceptions: Array.isArray(data.exceptions) ? data.exceptions : exceptions,
        maskedPaymentDestination: maskedDest,
      });
      toast.success(`Created a new draft revision for ${employee.fullName}.`);
      setRevisionModalOpen(false);
      setRevisionReason("");
    } catch {
      toast.error("Network error creating payroll revision.");
    } finally {
      setBusyAction(null);
    }
  };

  const snapshotMonthlySalary = React.useMemo(() => {
    if (!activeCalc) return 0;
    const direct = Number(activeCalc.monthlySalary || 0);
    if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
    if (activeCalc.dailyRate > 0 && activeCalc.divisorDays > 0) {
      return Math.round(activeCalc.dailyRate * activeCalc.divisorDays);
    }
    return 0;
  }, [activeCalc]);

  const effectiveMonthlySalary =
    snapshotMonthlySalary > 0
      ? snapshotMonthlySalary
      : employee.profile.monthlySalary;

  const effectiveDivisorDays = activeCalc?.divisorDays || 24;
  const effectiveDailyRate =
    activeCalc &&
    effectiveMonthlySalary > 0 &&
    snapshotMonthlySalary === effectiveMonthlySalary
      ? activeCalc.dailyRate
      : effectiveMonthlySalary > 0
      ? Math.round(effectiveMonthlySalary / effectiveDivisorDays)
      : 0;

  const divisorLabel = activeCalc
    ? formatPayrollDivisorLabel({
        divisorMode: activeCalc.divisorMode,
        divisorDays: activeCalc.divisorDays,
      })
    : "24d divisor";

  const daysWorkedSubtext = activeCalc
    ? formatDaysWorkedSubtext({
        payableWorkingDays: activeCalc.payableWorkingDays,
        divisorMode: activeCalc.divisorMode,
        divisorDays: activeCalc.divisorDays,
      })
    : "Loading period attendance…";

  const { lopAmount, otherDeductions } = React.useMemo(() => {
    if (!activeCalc) return { lopAmount: 0, otherDeductions: 0 };
    return splitPayrollLopAndDeductions({
      totalDeductions: activeCalc.totalDeductions,
      lopAmount: activeCalc.lopAmount,
      otherDeductionsTotal: activeCalc.otherDeductionsTotal,
      unpaidDays: activeCalc.unpaidDays,
      dailyRate: activeCalc.dailyRate,
      deductions: activeCalc.deductions,
    });
  }, [activeCalc]);

  const groupedExceptions = React.useMemo(
    () => groupPayrollExceptionsForDisplay(exceptions, employee.fullName),
    [exceptions, employee.fullName]
  );

  const scheduleDisplay = getPayrollScheduleDisplay({
    status: currentStatus,
    netPay: activeCalc?.netPay ?? 0,
    hasBlockingExceptions: Boolean(
      activeCalc?.hasBlockingExceptions || run?.has_blocking_exceptions
    ),
    paidAt: run?.paid_at,
    expectedPayoutDate: activeCalc?.expectedPayoutDate,
  });
  const verifiedProviderRef = getVerifiedProviderReference({
    status: run?.status,
    payoutReference: run?.payout_reference,
  });

  const isPayslipPublished = run ? isPayslipPublishedToEmployee(run) : false;
  const isSelfVerifyBlocked = Boolean(
    run?.approved_by && currentUserId && run.approved_by === currentUserId && userRole !== "admin"
  );
  const noPayableDeltaBlocked = Boolean(
    revisionSummary?.hasPriorPaid && revisionSummary.payableDelta <= 0
  );

  const effectiveAsOfDate = React.useMemo(() => {
    if (activeCalc?.calendar?.asOfDate) return activeCalc.calendar.asOfDate;
    const tz = activeCalc?.calendar?.timezone || "Asia/Kolkata";
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  }, [activeCalc?.calendar?.asOfDate, activeCalc?.calendar?.timezone]);

  const isMonthNotClosed = Boolean(
    activeCalc?.calendar &&
      (activeCalc.calendar.isOpenPeriod ||
        activeCalc.calendar.isFuturePeriod ||
        activeCalc.calendar.monthEnd >= effectiveAsOfDate)
  );

  return (
    <div className="space-y-5">
      {/* Main Period Calculation & Lifecycle Card */}
      <div className="rounded-2xl bg-card border border-border-light shadow-sm p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 border-b border-border-light pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-extrabold text-text-primary">
                Period Calculation — {employee.fullName}
              </h2>
              <span
                className={cn(
                  "px-2.5 py-0.5 rounded-full text-[10px] font-extrabold tracking-wide border",
                  LIFECYCLE_BADGE_STYLES[currentStatus]
                )}
              >
                {LIFECYCLE_STATUS_LABELS[currentStatus]}
              </span>
              <span
                className={cn(
                  "px-2 py-0.5 rounded-full text-[10px] font-bold border",
                  isPayslipPublished
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : "bg-card-subtle text-text-secondary border-border-light"
                )}
              >
                {isPayslipPublished ? "Published" : "Unpublished"}
              </span>
              {isMonthNotClosed && (
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold border bg-amber-50 text-amber-800 border-amber-200 tabular-nums">
                  Preview — Month not closed (as of {formatPayrollDate(effectiveAsOfDate)})
                </span>
              )}
            </div>
            <p className="text-xs text-text-secondary mt-0.5 tabular-nums">
              Base {effectiveMonthlySalary > 0 ? `${formatInr(effectiveMonthlySalary)}/mo` : "Not set"}
              {isAdminOrHr
                ? ` · ${effectiveDailyRate > 0 ? `${formatInr(effectiveDailyRate)}/day` : "—"}`
                : ""}
              {run?.revision_reason ? ` · Note: ${run.revision_reason}` : ""}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <PayrollPeriodSelector
              value={selectedMonthKey}
              onChange={setSelectedMonthKey}
              monthId="payroll-run-month"
              yearId="payroll-run-year"
            />

            {!isImmutable ? (
              <button
                type="button"
                onClick={handleCalculateSingle}
                disabled={busyAction !== null}
                className="px-3.5 py-2 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-xs font-bold text-text-primary inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60"
              >
                {busyAction === "calculate" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-purple" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5 text-brand-purple" />
                )}
                <span>{run ? "Recalculate" : "Calculate Draft"}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setRevisionModalOpen(true)}
                className="px-3.5 py-2 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-xs font-bold text-text-primary inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <GitBranchPlus className="w-3.5 h-3.5 text-brand-purple" />
                <span>Create Revision</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleBatchCalculate}
              disabled={busyAction !== null}
              className="px-3 py-2 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-xs font-bold text-text-primary inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60"
            >
              {busyAction === "batch" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
              ) : (
                <Layers className="w-3.5 h-3.5 text-blue-600" />
              )}
              <span>Batch Calculate</span>
            </button>

            {run && (currentStatus === "DRAFT" || currentStatus === "NEEDS_REVIEW") && (
              <button
                type="button"
                onClick={handleApprove}
                disabled={
                  busyAction !== null ||
                  effectiveStale ||
                  Boolean(run.has_blocking_exceptions) ||
                  isMonthNotClosed
                }
                title={
                  isMonthNotClosed
                    ? `Approval is locked while month is open (as of ${formatPayrollDate(effectiveAsOfDate)}).`
                    : undefined
                }
                className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Approve</span>
              </button>
            )}

            {run && (currentStatus === "APPROVED" || currentStatus === "FAILED") && (
              <button
                type="button"
                onClick={handlePublish}
                disabled={busyAction !== null || noPayableDeltaBlocked || isMonthNotClosed}
                title={
                  isMonthNotClosed
                    ? `Payout is locked while month is open (as of ${formatPayrollDate(effectiveAsOfDate)}).`
                    : noPayableDeltaBlocked
                    ? "No positive payable delta remaining after prior paid revision."
                    : undefined
                }
                className="px-4 py-2 rounded-xl bg-brand-purple hover:bg-brand-purple-hover disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm cursor-pointer active:scale-95"
              >
                {busyAction === "publish" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>Initiate Payout</span>
              </button>
            )}

            {run &&
              (currentStatus === "PAYOUT_PENDING" ||
                currentStatus === "RECONCILIATION_REQUIRED" ||
                currentStatus === "FAILED") && (
                <button
                  type="button"
                  onClick={() => {
                    setSettledAmountInput(
                      String(
                        revisionSummary?.hasPriorPaid
                          ? revisionSummary.payableDelta
                          : run.net_pay || 0
                      )
                    );
                    setReconcileModalOpen(true);
                  }}
                  disabled={busyAction !== null || isSelfVerifyBlocked}
                  title={
                    isSelfVerifyBlocked
                      ? "Maker-checker separation: you approved this run and cannot self-verify its settlement UTR."
                      : undefined
                  }
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm cursor-pointer active:scale-95"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Verify Settlement (UTR)</span>
                </button>
              )}
          </div>
        </div>

        {/* Employee Selection Summary: Monthly Salary, Days Worked & Current Salary to Pay */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="p-4 rounded-xl bg-card-subtle border border-border-light flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <IndianRupee className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-extrabold uppercase tracking-wider text-text-secondary">
                Monthly Salary
              </p>
              <p className="text-lg sm:text-xl font-extrabold text-text-primary tabular-nums mt-0.5">
                {effectiveMonthlySalary > 0
                  ? formatInr(effectiveMonthlySalary)
                  : "Not set"}
              </p>
              <p className="text-[11px] text-text-secondary tabular-nums truncate">
                {isAdminOrHr
                  ? effectiveDailyRate > 0
                    ? activeCalc && snapshotMonthlySalary === effectiveMonthlySalary
                      ? `${formatInr(effectiveDailyRate)}/day (${effectiveDivisorDays}d divisor)`
                      : `${formatInr(effectiveDailyRate)}/day (${effectiveDivisorDays}d est.)`
                    : "Set monthly salary in Salary & Payout"
                  : effectiveMonthlySalary > 0
                  ? "Monthly base salary"
                  : "Set monthly salary in Salary & Payout"}
              </p>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-card-subtle border border-border-light flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <CalendarDays className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-extrabold uppercase tracking-wider text-text-secondary">
                Days Worked ({monthLabel})
              </p>
              <p className="text-lg sm:text-xl font-extrabold text-text-primary tabular-nums mt-0.5">
                {activeCalc ? `${activeCalc.actualWorkedDays}d` : loading ? "…" : "—"}
              </p>
              <p className="text-[11px] text-text-secondary tabular-nums truncate">
                {isAdminOrHr
                  ? daysWorkedSubtext
                  : activeCalc
                  ? `${activeCalc.payableWorkingDays}d payable`
                  : "Loading period attendance…"}
              </p>
            </div>
          </div>

          <div
            className={cn(
              "p-4 rounded-xl border flex items-center gap-3",
              currentStatus === "PAID"
                ? "bg-emerald-50/70 border-emerald-200"
                : "bg-brand-purple/5 border-brand-purple/25"
            )}
          >
            <div
              className={cn(
                "w-10 h-10 rounded-xl flex items-center justify-center shrink-0",
                currentStatus === "PAID"
                  ? "bg-emerald-100 text-emerald-700"
                  : "bg-brand-purple/10 text-brand-purple"
              )}
            >
              <Wallet className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p
                className={cn(
                  "text-[10px] font-extrabold uppercase tracking-wider",
                  currentStatus === "PAID" ? "text-emerald-700" : "text-brand-purple"
                )}
              >
                Current Salary to Pay
              </p>
              <p
                className={cn(
                  "text-lg sm:text-xl font-extrabold tabular-nums mt-0.5",
                  currentStatus === "PAID" ? "text-emerald-700" : "text-brand-purple"
                )}
              >
                {activeCalc ? formatInr(activeCalc.netPay) : loading ? "…" : "—"}
              </p>
              <p className="text-[11px] text-text-secondary tabular-nums truncate">
                {activeCalc
                  ? scheduleDisplay.shortStatusLabel
                  : "Calculating current pay…"}
              </p>
            </div>
          </div>
        </div>

        {/* Payout Schedule & Status Callout */}
        {activeCalc && (
          <div
            className={cn(
              "p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3",
              currentStatus === "PAID"
                ? "bg-emerald-50/70 border-emerald-200"
                : scheduleDisplay.isOverdue
                ? "bg-rose-50/70 border-rose-200"
                : scheduleDisplay.showPayoutDate
                ? "bg-brand-purple/5 border-brand-purple/20"
                : "bg-card-subtle border-border-light"
            )}
          >
            <div className="flex items-start sm:items-center gap-3">
              <div
                className={cn(
                  "w-9 h-9 rounded-xl flex items-center justify-center shrink-0",
                  currentStatus === "PAID"
                    ? "bg-emerald-100 text-emerald-700"
                    : scheduleDisplay.isOverdue
                    ? "bg-rose-100 text-rose-700"
                    : scheduleDisplay.showPayoutDate
                    ? "bg-brand-purple/10 text-brand-purple"
                    : "bg-amber-50 text-amber-700"
                )}
              >
                <CalendarCheck className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-text-secondary">
                    {scheduleDisplay.showPayoutDate
                      ? "Payout Schedule & Amount"
                      : "Approval & Payout Status"}
                  </p>
                  {scheduleDisplay.isOverdue && (
                    <span className="px-2 py-0.5 rounded-full bg-rose-100 border border-rose-200 text-[10px] font-extrabold uppercase text-rose-700">
                      Delayed
                    </span>
                  )}
                </div>
                <p className="text-xs sm:text-sm font-extrabold text-text-primary mt-0.5 tabular-nums">
                  {formatInr(activeCalc.netPay)}{" "}
                  <span className="font-semibold text-text-secondary">·</span>{" "}
                  <span
                    className={
                      currentStatus === "PAID"
                        ? "text-emerald-700"
                        : scheduleDisplay.isOverdue
                        ? "text-rose-700"
                        : scheduleDisplay.showPayoutDate
                        ? "text-brand-purple"
                        : "text-amber-800"
                    }
                  >
                    {scheduleDisplay.shortStatusLabel}
                  </span>
                </p>
                <p className="text-[11px] text-text-secondary">
                  {isMonthNotClosed && !scheduleDisplay.showPayoutDate
                    ? `Provisional preview (as of ${formatPayrollDate(effectiveAsOfDate)}) — approval and payout are locked until the month closes.`
                    : scheduleDisplay.detailLabel}
                  {currentStatus === "PAID" && verifiedProviderRef
                    ? ` · Provider Txn ID: ${verifiedProviderRef}`
                    : ""}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Open-Period Preview Banner */}
        {isMonthNotClosed && activeCalc && (
          <div className="p-3.5 rounded-xl bg-amber-50/80 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
            <span>
              <strong>Preview — Month not closed</strong> (as of{" "}
              <span className="tabular-nums font-bold">{formatPayrollDate(effectiveAsOfDate)}</span>):
              {activeCalc.calendar.isFuturePeriod
                ? " This pay period has not started yet; no attendance exceptions or unpaid days are evaluated."
                : ` Only attendance and leave records through ${formatPayrollDate(effectiveAsOfDate)} are evaluated for missing-attendance exceptions and LOP. Final approval and payout apply once the period closes or reaches cutoff.`}
            </span>
          </div>
        )}

        {/* Prior Settlement Notice */}
        {revisionSummary?.hasPriorPaid && (
          <div className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200 text-xs text-blue-950">
            {revisionSummary.payableDelta > 0 ? (
              <span>
                A prior payout for this month was already settled; only the remaining balance of{" "}
                <strong className="tabular-nums">{formatInr(revisionSummary.payableDelta)}</strong>{" "}
                will be paid.
              </span>
            ) : (
              <span>
                A payout for this month has already been settled; no additional payout is due.
              </span>
            )}
          </div>
        )}

        {/* Updated Records Notice */}
        {effectiveStale && run && (
          <div className="p-3.5 rounded-xl bg-orange-50 border border-orange-200 flex flex-wrap items-center justify-between gap-2 text-xs text-orange-900">
            <span>
              <strong>Updated Records Available:</strong> Attendance, leave, or salary changed
              since this calculation was saved. Recalculate before approving.
            </span>
            {!isImmutable && (
              <button
                type="button"
                onClick={handleCalculateSingle}
                className="px-3 py-1 rounded-lg bg-orange-600 text-white font-bold cursor-pointer"
              >
                Recalculate Now
              </button>
            )}
          </div>
        )}

        {/* Actionable Source-Linked Exceptions (Grouped per Employee & Cause, No Raw UUIDs) */}
        {groupedExceptions.length > 0 && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs font-extrabold text-amber-800">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  Attention Needed — {employee.fullName || "Employee"} ({groupedExceptions.length})
                </span>
              </div>
              {exceptions.length > groupedExceptions.length && (
                <span className="text-[10px] font-semibold text-amber-700">
                  {exceptions.length} source items grouped
                </span>
              )}
            </div>
            <div className="space-y-1.5">
              {groupedExceptions.map((exc) => (
                <div
                  key={exc.key}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900"
                >
                  <span>
                    <strong className="mr-1">{exc.employeeName}:</strong>
                    {exc.summary}
                  </span>
                  {exc.code === "MISSING_SALARY_PROFILE" && onNavigateToProfile ? (
                    <button
                      type="button"
                      onClick={onNavigateToProfile}
                      className="inline-flex items-center gap-1 font-bold text-amber-800 hover:underline cursor-pointer"
                    >
                      <span>{exc.sourceLabel}</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  ) : (
                    <Link
                      href={exc.sourceHref}
                      className="inline-flex items-center gap-1 font-bold text-amber-800 hover:underline"
                    >
                      <span>{exc.sourceLabel}</span>
                      <ExternalLink className="w-3 h-3" />
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {!activeCalc ? (
          <div className="space-y-4 min-h-[360px]">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="h-20 rounded-xl bg-card-subtle animate-pulse" />
              ))}
            </div>
            <div className="h-60 rounded-xl bg-card-subtle animate-pulse" />
          </div>
        ) : (
          <div className={cn("space-y-5 transition-opacity", loading && "opacity-75")}>
            {/* Full Automated Calculation Breakdown */}
            {(() => {
              const eligibleDays =
                activeCalc.calendar.eligibleWorkingDays ??
                activeCalc.calendar.scheduledWorkingDays;
              const unresolvedDays =
                typeof activeCalc.unresolvedDays === "number"
                  ? activeCalc.unresolvedDays
                  : Number(
                      activeCalc.dailyReconciliations
                        .reduce((sum, d) => sum + (d.unresolvedFraction || 0), 0)
                        .toFixed(4)
                    );
              const isMidMonthJoin = Boolean(
                activeCalc.calendar.eligibleWindowStart &&
                  activeCalc.calendar.eligibleWindowStart > activeCalc.calendar.monthStart
              );
              const isMidMonthExit = Boolean(
                activeCalc.calendar.eligibleWindowEnd &&
                  activeCalc.calendar.eligibleWindowEnd < activeCalc.calendar.monthEnd
              );

              return (
                <>
                  {(isMidMonthJoin || isMidMonthExit) && (
                    <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200 text-xs text-blue-950 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {isMidMonthJoin && (
                          <>
                            <strong>Mid-month join:</strong> joined{" "}
                            <span className="tabular-nums font-bold">
                              {activeCalc.calendar.eligibleWindowStart}
                            </span>
                          </>
                        )}
                        {isMidMonthJoin && isMidMonthExit ? " · " : ""}
                        {isMidMonthExit && (
                          <>
                            <strong>Exit date:</strong>{" "}
                            <span className="tabular-nums font-bold">
                              {activeCalc.calendar.eligibleWindowEnd}
                            </span>
                          </>
                        )}
                      </span>
                      <span className="text-[11px] font-bold tabular-nums">
                        Eligible Days: {eligibleDays}d of {activeCalc.calendar.scheduledWorkingDays}d scheduled
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                    <div className="p-3 rounded-xl bg-card-subtle border border-border-light">
                      <p className="text-[10px] font-bold text-text-secondary uppercase">Calendar Days</p>
                      <p className="text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                        {activeCalc.calendar.calendarDays}d
                      </p>
                      <p className="text-[10px] text-text-secondary tabular-nums">
                        {activeCalc.calendar.sundayDates.length} Sun ·{" "}
                        {activeCalc.calendar.holidayDates.length} Hol · Off {activeCalc.calendar.uniquePaidNonWorkingDates.length}d
                      </p>
                    </div>

                    <div className="p-3 rounded-xl bg-card-subtle border border-border-light">
                      <p className="text-[10px] font-bold text-text-secondary uppercase">
                        Eligible Days
                      </p>
                      <p className="text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                        {eligibleDays}d
                      </p>
                      <p className="text-[10px] text-text-secondary tabular-nums">
                        {isMidMonthJoin
                          ? `Joined ${activeCalc.calendar.eligibleWindowStart}`
                          : `Sched ${activeCalc.calendar.scheduledWorkingDays}d (${activeCalc.calendar.calendarDays}d - ${activeCalc.calendar.uniquePaidNonWorkingDates.length}d off)`}
                      </p>
                    </div>

                    <div className="p-3 rounded-xl bg-card-subtle border border-border-light">
                      <p className="text-[10px] font-bold text-text-secondary uppercase">
                        Worked / Paid Leave
                      </p>
                      <p className="text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                        {activeCalc.actualWorkedDays}d / {activeCalc.paidLeaveDays}d
                      </p>
                      <p className="text-[10px] text-text-secondary tabular-nums">
                        Payable: {activeCalc.payableWorkingDays}d
                        {isAdminOrHr ? ` · ${divisorLabel}` : ""}
                      </p>
                    </div>

                    <div className="p-3 rounded-xl bg-card-subtle border border-border-light">
                      <p className="text-[10px] font-bold text-text-secondary uppercase">
                        Unresolved / Unpaid
                      </p>
                      <p className="text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                        {unresolvedDays}d / {activeCalc.unpaidDays}d
                      </p>
                      <p className="text-[10px] text-text-secondary tabular-nums">
                        Unresolved: {unresolvedDays}d · Unpaid LOP: {activeCalc.unpaidDays}d
                      </p>
                    </div>

                    <div className="p-3 rounded-xl bg-card-subtle border border-border-light">
                      <p className="text-[10px] font-bold text-text-secondary uppercase">
                        {otherDeductions > 0 ? "Gross / LOP & Ded." : "Gross / LOP"}
                      </p>
                      <p className="text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                        {formatInr(activeCalc.grossPay)}
                      </p>
                      {lopAmount > 0 && (
                        <p className="text-[10px] font-bold text-amber-700 tabular-nums">
                          -{formatInr(lopAmount)} ({activeCalc.unpaidDays}d LOP)
                        </p>
                      )}
                      {otherDeductions > 0 && (
                        <p className="text-[10px] font-bold text-rose-600 tabular-nums">
                          -{formatInr(otherDeductions)} Deductions
                        </p>
                      )}
                      {lopAmount === 0 && otherDeductions === 0 && (
                        <p className="text-[10px] font-medium text-text-secondary tabular-nums">
                          No LOP / Deductions
                        </p>
                      )}
                    </div>

                    <div className="p-3 rounded-xl bg-brand-purple/5 border border-brand-purple/20">
                      <p className="text-[10px] font-bold text-brand-purple uppercase">Net Pay</p>
                      <p className="text-lg font-extrabold text-brand-purple tabular-nums mt-0.5">
                        {formatInr(activeCalc.netPay)}
                      </p>
                      <p className="text-[10px] font-semibold text-text-primary tabular-nums">
                        {scheduleDisplay.shortStatusLabel}
                      </p>
                    </div>
                  </div>
                </>
              );
            })()}

            {/* Authoritative CL / SL / EL Quota Breakdown */}
            <div className="rounded-xl border border-border-light overflow-hidden">
              <div className="px-4 py-2.5 bg-card-subtle/80 border-b border-border-light flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-extrabold text-text-primary">
                  Authoritative Leave Quota &amp; Balance Breakdown (CL / SL / EL)
                </p>
                <p className="text-[11px] text-text-secondary tabular-nums">
                  Read-only reconciliation · Approved paid leave: {activeCalc.paidLeaveDays}d
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-border-light text-[10px] font-bold uppercase tracking-wider text-text-secondary bg-card">
                      <th className="py-2 px-4">Leave Type</th>
                      <th className="py-2 px-3 text-right">Entitled</th>
                      <th className="py-2 px-3 text-right">Prior Used</th>
                      <th className="py-2 px-3 text-right">Available</th>
                      <th className="py-2 px-3 text-right">Redeemed</th>
                      <th className="py-2 px-3 text-right">Uncovered Excess</th>
                      <th className="py-2 px-4 text-right">Remaining</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-light/70">
                    {activeCalc.quotas.map((q) => (
                      <tr key={q.code} className="bg-card">
                        <td className="py-2.5 px-4 font-bold text-text-primary">{q.code}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-text-primary font-semibold">
                          {q.annualEntitled}d
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-text-secondary">
                          {q.priorUsed}d
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-text-primary font-semibold">
                          {q.availableEnteringMonth}d
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-emerald-700 font-bold">
                          {q.redeemedInMonth}d
                        </td>
                        <td
                          className={cn(
                            "py-2.5 px-3 text-right tabular-nums font-bold",
                            q.uncoveredExcess > 0 ? "text-rose-600" : "text-text-secondary"
                          )}
                        >
                          {q.uncoveredExcess}d
                        </td>
                        <td className="py-2.5 px-4 text-right tabular-nums font-extrabold text-text-primary">
                          {q.remainingAfterMonth}d
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Masked In-App & Email Notification Previews */}
      {activeCalc && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-card border border-border-light shadow-sm p-4 sm:p-5 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-brand-purple/10 text-brand-purple flex items-center justify-center shrink-0">
                  <Bell className="w-3.5 h-3.5" />
                </div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-text-primary">
                  In-App Notification Preview
                </h3>
              </div>
              {currentStatus === "PAID" ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-700">
                  <CheckCircle2 className="w-3 h-3" />
                  Published ({verifiedProviderRef || "Paid"})
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-card-subtle border border-border-light text-[10px] font-bold text-text-secondary">
                  Masked Preview
                </span>
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-card-subtle/80 border border-border-light space-y-1.5 flex-1">
              {isPayslipPublished ? (
                <>
                  <p className="text-xs font-bold text-text-primary">
                    {currentStatus === "PAID"
                      ? `Payout Confirmed — ${selectedMonthKey}`
                      : `Payslip Published — ${selectedMonthKey}`}
                  </p>
                  <p className="text-xs text-text-secondary leading-relaxed break-words">
                    Your payslip is published, view it in the app ({monthLabel}
                    {verifiedProviderRef ? ` · Ref: ${verifiedProviderRef}` : ""}).
                  </p>
                </>
              ) : (
                <>
                  <p className="text-xs font-bold text-text-primary">
                    Not Sent (Unpublished)
                  </p>
                  <p className="text-xs text-text-secondary leading-relaxed break-words">
                    No in-app notification will be sent until published ({monthLabel}).
                  </p>
                </>
              )}
            </div>
          </div>

          <div className="rounded-2xl bg-card border border-border-light shadow-sm p-4 sm:p-5 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                  <Mail className="w-3.5 h-3.5" />
                </div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-text-primary">
                  Email Alert Preview
                </h3>
              </div>
              <span className="text-[11px] font-medium text-text-secondary truncate max-w-[220px]">
                To: {employee.email}
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-card-subtle/80 border border-border-light space-y-2 flex-1">
              {isPayslipPublished ? (
                <>
                  <p className="text-xs font-bold text-text-primary break-words">
                    Subject:{" "}
                    {currentStatus === "PAID"
                      ? `Payout Confirmed — ${monthLabel}`
                      : `Payslip Published — ${monthLabel}`}
                  </p>
                  <pre className="text-[11px] text-text-secondary whitespace-pre-wrap break-words font-sans leading-relaxed">
                    {`Hi ${employee.fullName.split(" ")[0]},\n\nYour payslip is published, view it in the app.\n• Pay Period: ${monthLabel}\n• ${
                      scheduleDisplay.showPayoutDate
                        ? `${currentStatus === "PAID" ? "Paid Date" : "Expected Payout Date"}: ${scheduleDisplay.dateLong}`
                        : `Status: ${scheduleDisplay.shortStatusLabel}`
                    }`}
                  </pre>
                </>
              ) : (
                <>
                  <p className="text-xs font-bold text-text-primary break-words">
                    Status: Not Sent ({LIFECYCLE_STATUS_LABELS[currentStatus]} · Unpublished)
                  </p>
                  <pre className="text-[11px] text-text-secondary whitespace-pre-wrap break-words font-sans leading-relaxed">
                    {`No email notification will be sent until published.\n• Recipient: ${employee.email}\n• Pay Period: ${monthLabel}`}
                  </pre>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Auditable Revision Modal */}
      <Modal
        open={revisionModalOpen}
        onOpenChange={setRevisionModalOpen}
        title={`Create Payroll Revision — ${employee.fullName}`}
        description={`This payroll record is finalized (${LIFECYCLE_STATUS_LABELS[currentStatus]}). Creating a revision lets you recalculate a new draft while keeping the finalized record intact.`}
        className="max-w-md"
      >
        <form onSubmit={handleCreateRevision} className="space-y-4">
          <div>
            <label
              htmlFor="payroll-revision-reason"
              className="block text-xs font-bold text-text-primary mb-1"
            >
              Revision Reason *
            </label>
            <textarea
              id="payroll-revision-reason"
              required
              rows={3}
              value={revisionReason}
              onChange={(e) => setRevisionReason(e.target.value)}
              placeholder="e.g., Approved regularization for 2026-11-14 or retroactive salary adjustment"
              className="w-full px-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple/25"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRevisionModalOpen(false)}
              className="px-4 py-2 rounded-xl bg-card-subtle border border-border-light text-xs font-bold text-text-primary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyAction === "revise"}
              className="px-4 py-2 rounded-xl bg-brand-purple hover:bg-brand-purple-hover text-white text-xs font-bold cursor-pointer disabled:opacity-60"
            >
              {busyAction === "revise" ? "Creating..." : "Create Revision Draft"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Settlement Verification / Reconciliation Modal */}
      <Modal
        open={reconcileModalOpen}
        onOpenChange={setReconcileModalOpen}
        title={`Verify Settlement — ${employee.fullName}`}
        description="Payslips only transition to PAID upon verified settlement reference/UTR and matching net pay."
        className="max-w-md"
      >
        <form onSubmit={handleReconcileSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="payroll-reconcile-status"
              className="block text-xs font-bold text-text-primary mb-1"
            >
              Provider Settlement Status
            </label>
            <select
              id="payroll-reconcile-status"
              value={reconcileStatus}
              onChange={(e) =>
                setReconcileStatus(e.target.value as "SETTLED" | "FAILED" | "MISMATCH")
              }
              className="w-full px-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs font-bold text-text-primary"
            >
              <option value="SETTLED">SETTLED (Confirmed)</option>
              <option value="FAILED">FAILED</option>
              <option value="MISMATCH">MISMATCH (Flag Reconciliation)</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="payroll-utr-ref"
              className="block text-xs font-bold text-text-primary mb-1"
            >
              Bank / UPI / Gateway UTR Reference {reconcileStatus === "SETTLED" ? "*" : ""}
            </label>
            <input
              id="payroll-utr-ref"
              type="text"
              required={reconcileStatus === "SETTLED"}
              value={utrReference}
              onChange={(e) => setUtrReference(e.target.value)}
              placeholder="e.g., UTR432198765012"
              className="w-full px-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs font-semibold text-text-primary"
            />
          </div>

          <div>
            <label
              htmlFor="payroll-settled-amount"
              className="block text-xs font-bold text-text-primary mb-1"
            >
              Settled Amount (INR)
            </label>
            <input
              id="payroll-settled-amount"
              type="number"
              value={settledAmountInput}
              onChange={(e) => setSettledAmountInput(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs font-bold text-text-primary tabular-nums"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setReconcileModalOpen(false)}
              className="px-4 py-2 rounded-xl bg-card-subtle border border-border-light text-xs font-bold text-text-primary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyAction === "reconcile"}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
            >
              {busyAction === "reconcile" ? "Verifying..." : "Submit Verification"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
