"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bell,
  CalendarCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  GitBranchPlus,
  Layers,
  Loader2,
  Mail,
  RefreshCw,
  Send,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Modal } from "@/components/ui/modal";
import {
  PayrollRunStatus,
  PostPaymentRevisionDelta,
  canManagePayroll,
  formatInr,
  formatMonthKeyLabel,
  formatPayrollCalculationFormula,
  formatPayrollDate,
  formatPayrollDivisorLabel,
  getPayrollScheduleDisplay,
  getVerifiedProviderReference,
  groupPayrollExceptionsForDisplay,
  isPayslipPublishedToEmployee,
  splitPayrollLopAndDeductions,
} from "@/features/payroll/mock-data";
import { PayrollPeriodSelector } from "@/features/payroll/components/payroll-period-selector";
import type {
  PayrollCalculationResult,
  PayrollMonthOverviewRow,
} from "@/features/payroll/engine";
import type { PersistedPayrollRunRow } from "@/features/payroll/persistence";
import type {
  DirectoryPayrollEmployee,
  PayrollActionableException,
} from "@/features/payroll/server/payroll-data-loader";

interface PayrollRunsTabProps {
  employee: DirectoryPayrollEmployee;
  employees?: DirectoryPayrollEmployee[];
  selectedEmployeeId?: string;
  onSelectEmployee?: (id: string) => void;
  organizationId?: string | null;
  currentUserId?: string | null;
  userRole?: string | null;
  onNavigateToProfile?: () => void;
  initialMonthKey?: string;
  initialLiveCalculation?: PayrollCalculationResult | null;
  initialRun?: PersistedPayrollRunRow | null;
  initialOverviewRows?: PayrollMonthOverviewRow[];
  initialInnerTab?: "summary" | "leave" | "notifications" | "audit";
  initialRevisions?: PayrollRevisionSummaryItem[];
}

interface PayrollRevisionSummaryItem {
  id: string;
  run_version: number;
  status: PayrollRunStatus;
  net_pay: number;
  gross_pay: number;
  total_deductions: number;
  unpaid_days: number;
  payable_working_days?: number;
  monthly_salary?: number;
  divisor_days?: number;
  input_fingerprint?: string | null;
  revision_reason: string | null;
  payout_reference: string | null;
  paid_at: string | null;
  approved_at: string | null;
  approved_by: string | null;
  created_by?: string | null;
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
  employees,
  selectedEmployeeId,
  onSelectEmployee,
  organizationId,
  currentUserId,
  userRole,
  onNavigateToProfile,
  initialMonthKey = "2026-11",
  initialLiveCalculation = null,
  initialRun = null,
  initialOverviewRows,
  initialInnerTab = "summary",
  initialRevisions = [],
}: PayrollRunsTabProps) {
  const [selectedMonthKey, setSelectedMonthKey] = React.useState<string>(initialMonthKey);
  const [innerTab, setInnerTab] = React.useState<"summary" | "leave" | "notifications" | "audit">(
    initialInnerTab
  );
  const [leaveTableExpanded, setLeaveTableExpanded] = React.useState(false);
  const isAdminOrHr = canManagePayroll(userRole);
  const [loading, setLoading] = React.useState(!initialLiveCalculation);
  const [busyAction, setBusyAction] = React.useState<string | null>(null);
  const [overviewRows, setOverviewRows] = React.useState<PayrollMonthOverviewRow[]>(
    initialOverviewRows || []
  );
  const [overviewLoading, setOverviewLoading] = React.useState(false);
  const [needsReviewOnly, setNeedsReviewOnly] = React.useState(false);
  const [overviewExpanded, setOverviewExpanded] = React.useState(true);
  const [compareRevisionId, setCompareRevisionId] = React.useState<string>("");

  const [run, setRun] = React.useState<PersistedPayrollRunRow | null>(initialRun);
  const [isStale, setIsStale] = React.useState(false);
  const [liveCalc, setLiveCalc] = React.useState<PayrollCalculationResult | null>(
    initialLiveCalculation
  );
  const [revisionSummary, setRevisionSummary] = React.useState<PostPaymentRevisionDelta | null>(null);
  const [revisions, setRevisions] = React.useState<PayrollRevisionSummaryItem[]>(initialRevisions);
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

  const fetchOverview = React.useCallback(async () => {
    if (!isAdminOrHr) return;
    setOverviewLoading(true);
    try {
      const headers: Record<string, string> = {};
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch(
        `/api/payroll/overview?month=${encodeURIComponent(selectedMonthKey)}`,
        {
          cache: "no-store",
          credentials: "same-origin",
          headers,
        }
      );
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.overview)) {
        setOverviewRows(data.overview);
      }
    } catch {
      // keep existing overview rows if network fails
    } finally {
      setOverviewLoading(false);
    }
  }, [isAdminOrHr, organizationId, selectedMonthKey]);

  React.useEffect(() => {
    if (initialOverviewRows) return;
    fetchOverview();
  }, [fetchOverview, initialOverviewRows]);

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
      (run?.calculation_breakdown &&
        liveCalc &&
        Math.round(Number(run.calculation_breakdown.monthlySalary || 0)) !==
          Math.round(Number(liveCalc.monthlySalary || 0))) ||
        (employee.profile.monthlySalary <= 0 &&
          Number(run?.calculation_breakdown?.monthlySalary || 0) > 0)
    );

  const effectiveStale = isStale || hasSnapshotSalaryMismatch;

  const activeCalc: PayrollCalculationResult | null = React.useMemo(() => {
    const candidate =
      run && !effectiveStale && run.calculation_breakdown
        ? run.calculation_breakdown
        : liveCalc;
    if (!candidate) return null;
    if (employee.profile.monthlySalary <= 0 && !isImmutable && Number(candidate.monthlySalary || 0) > 0) {
      const hasMissingSalaryExc = candidate.exceptions.some(
        (e) => e.code === "MISSING_SALARY_PROFILE"
      );
      return {
        ...candidate,
        monthlySalary: 0,
        dailyRate: 0,
        proratedBaseSalary: 0,
        grossPay: 0,
        lopAmount: 0,
        totalDeductions: 0,
        netPay: 0,
        hasBlockingExceptions: true,
        exceptions: hasMissingSalaryExc
          ? candidate.exceptions
          : [
              {
                code: "MISSING_SALARY_PROFILE",
                severity: "blocking",
                message: `Active salary profile with positive monthly salary is missing for ${employee.fullName || "this employee"}.`,
                sourceIds: [employee.employeeId],
              },
              ...candidate.exceptions,
            ],
      };
    }
    return candidate;
  }, [run, effectiveStale, liveCalc, employee.profile.monthlySalary, employee.fullName, employee.employeeId, isImmutable]);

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
      if (Array.isArray(data.overview)) {
        setOverviewRows(data.overview);
      } else {
        await fetchOverview();
      }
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
    employee.profile.monthlySalary > 0
      ? snapshotMonthlySalary > 0
        ? snapshotMonthlySalary
        : employee.profile.monthlySalary
      : 0;

  const effectiveDivisorDays =
    activeCalc?.divisorDays || activeCalc?.calendar?.scheduledWorkingDays || 0;
  const effectiveDailyRate =
    activeCalc &&
    effectiveMonthlySalary > 0 &&
    snapshotMonthlySalary === effectiveMonthlySalary
      ? activeCalc.dailyRate
      : effectiveMonthlySalary > 0 && effectiveDivisorDays > 0
      ? Math.round(effectiveMonthlySalary / effectiveDivisorDays)
      : 0;

  const divisorLabel = activeCalc
    ? formatPayrollDivisorLabel({
        divisorMode: activeCalc.divisorMode,
        divisorDays: activeCalc.divisorDays,
      })
    : "scheduled working-day divisor";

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

  const effectiveExceptions = React.useMemo(
    () => (exceptions.length > 0 ? exceptions : activeCalc?.exceptions ?? []),
    [exceptions, activeCalc?.exceptions]
  );

  const groupedExceptions = React.useMemo(
    () => groupPayrollExceptionsForDisplay(effectiveExceptions, employee.fullName),
    [effectiveExceptions, employee.fullName]
  );

  const needsReviewCount = React.useMemo(
    () => overviewRows.filter((r) => r.needsReview).length,
    [overviewRows]
  );

  const visibleOverviewRows = React.useMemo(
    () => (needsReviewOnly ? overviewRows.filter((r) => r.needsReview) : overviewRows),
    [needsReviewOnly, overviewRows]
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

  const zeroNetPayBlocked = Boolean(
    !isImmutable &&
      effectiveMonthlySalary > 0 &&
      activeCalc &&
      activeCalc.netPay <= 0
  );

  const isBlocked =
    (!effectiveStale &&
      (currentStatus === "NEEDS_REVIEW" || Boolean(run?.has_blocking_exceptions))) ||
    Boolean(activeCalc?.hasBlockingExceptions) ||
    groupedExceptions.length > 0 ||
    zeroNetPayBlocked;

  return (
    <div className="space-y-3">
      {/* Main Period Calculation & Lifecycle Card */}
      <div className="rounded-2xl bg-card border border-border-light shadow-sm overflow-hidden flex flex-col">
        {/* Compact Header with Merged Employee Selector, Period Selector & Primary Actions */}
        <div className="px-4 py-3.5 sm:px-5 border-b border-border-light flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm sm:text-base font-extrabold text-text-primary">
                Period Calculation
              </h2>
              {(() => {
                const combinedStatusLabel =
                  currentStatus === "PAID"
                    ? "Paid"
                    : isPayslipPublished
                    ? "Published"
                    : currentStatus === "APPROVED"
                    ? "Approved"
                    : isMonthNotClosed
                    ? isBlocked
                      ? "Preview · Blocked"
                      : "Preview · Ready"
                    : isBlocked
                    ? "Draft · Blocked"
                    : "Draft · Ready";
                const combinedBadgeStyle =
                  currentStatus === "PAID" || isPayslipPublished
                    ? LIFECYCLE_BADGE_STYLES[currentStatus]
                    : isBlocked
                    ? "bg-amber-50 text-amber-800 border-amber-200"
                    : isMonthNotClosed
                    ? "bg-amber-50/80 text-amber-800 border-amber-200"
                    : LIFECYCLE_BADGE_STYLES[currentStatus];
                return (
                  <span
                    title={
                      isMonthNotClosed
                        ? `Provisional preview, approval locked until the month closes (as of ${formatPayrollDate(effectiveAsOfDate)})`
                        : undefined
                    }
                    className={cn(
                      "px-2.5 py-0.5 rounded-full text-[10px] font-extrabold tracking-wide border",
                      combinedBadgeStyle
                    )}
                  >
                    {combinedStatusLabel}
                  </span>
                );
              })()}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {employees && employees.length > 0 && onSelectEmployee && (
              <select
                aria-label="Select employee for period calculation"
                value={selectedEmployeeId || employee.employeeId}
                onChange={(e) => onSelectEmployee(e.target.value)}
                className="max-w-[230px] px-2.5 py-1.5 rounded-xl bg-card-subtle border border-border-light text-xs font-bold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple/25"
              >
                {employees.map((emp) => (
                  <option key={emp.employeeId} value={emp.employeeId}>
                    {emp.fullName} · {emp.designation || emp.department} ·{" "}
                    {emp.profile.monthlySalary > 0
                      ? `${formatInr(emp.profile.monthlySalary)}/mo`
                      : "No salary"}
                  </option>
                ))}
              </select>
            )}

            <PayrollPeriodSelector
              value={selectedMonthKey}
              onChange={setSelectedMonthKey}
              monthId="payroll-run-month"
              yearId="payroll-run-year"
            />

            <button
              type="button"
              onClick={handleBatchCalculate}
              disabled={busyAction !== null}
              className="px-3 py-1.5 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-xs font-bold text-text-primary inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60"
            >
              {busyAction === "batch" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
              ) : (
                <Layers className="w-3.5 h-3.5 text-blue-600" />
              )}
              <span>Batch Calculate</span>
            </button>
          </div>
        </div>

        {/* Internal Card Tabs */}
        <div className="px-4 sm:px-5 pt-2.5 border-b border-border-light flex items-center gap-1.5 bg-card-subtle/40">
          {(
            [
              { key: "summary", label: "Summary" },
              { key: "leave", label: "Leave" },
              ...(isPayslipPublished ? [{ key: "notifications" as const, label: "Notifications" }] : []),
              { key: "audit", label: "Audit" },
            ] as Array<{ key: "summary" | "leave" | "notifications" | "audit"; label: string }>
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setInnerTab(tab.key)}
              className={cn(
                "px-3 py-1.5 rounded-t-lg text-xs font-bold border-b-2 transition-colors cursor-pointer",
                innerTab === tab.key
                  ? "border-brand-purple text-brand-purple bg-card"
                  : "border-transparent text-text-secondary hover:text-text-primary"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Card Body */}
        <div className="p-4 sm:p-5 space-y-3.5">
          {/* Scheduled Payout Callout (only shown when an actual payout date or settlement is scheduled) */}
          {activeCalc && scheduleDisplay.showPayoutDate && (
            <div
              className={cn(
                "px-3.5 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs",
                currentStatus === "PAID"
                  ? "bg-emerald-50/70 border-emerald-200 text-emerald-950"
                  : scheduleDisplay.isOverdue
                  ? "bg-rose-50/70 border-rose-200 text-rose-950"
                  : "bg-brand-purple/5 border-brand-purple/20 text-text-primary"
              )}
            >
              <div className="flex items-center gap-2">
                <CalendarCheck className="w-4 h-4 shrink-0" />
                <span className="font-bold">
                  Payout Schedule: {scheduleDisplay.shortStatusLabel}
                </span>
                <span className="text-text-secondary">
                  · {scheduleDisplay.detailLabel}
                  {currentStatus === "PAID" && verifiedProviderRef
                    ? ` · Ref: ${verifiedProviderRef}`
                    : ""}
                </span>
              </div>
              {scheduleDisplay.isOverdue && (
                <span className="px-2 py-0.5 rounded-full bg-rose-100 border border-rose-200 text-[10px] font-extrabold uppercase text-rose-700">
                  Delayed
                </span>
              )}
            </div>
          )}

          {/* Single Compact One-Line Issue Notice */}
          {(groupedExceptions.length > 0 || (effectiveStale && Boolean(run)) || revisionSummary?.hasPriorPaid) && (() => {
            const primaryExc = groupedExceptions[0];
            const extraCount = groupedExceptions.length - 1;
            const shortSummary = primaryExc
              ? primaryExc.code === "MISSING_SALARY_PROFILE"
                ? "missing salary profile"
                : primaryExc.summary
              : "";
            return (
              <div className="px-3.5 py-2 rounded-xl bg-amber-50/90 border border-amber-200 flex items-center justify-between gap-2 text-xs text-amber-950">
                <div className="flex items-center gap-1.5 min-w-0 truncate">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-900" />
                  {primaryExc ? (
                    <span className="truncate">
                      <span className="font-extrabold text-amber-900">
                        {groupedExceptions.length} issue{groupedExceptions.length > 1 ? "s" : ""}:
                      </span>{" "}
                      <span>
                        {shortSummary}
                        {extraCount > 0 ? ` (+${extraCount} more)` : ""}
                      </span>
                      {" · "}
                      {primaryExc.code === "MISSING_SALARY_PROFILE" && onNavigateToProfile ? (
                        <button
                          type="button"
                          onClick={onNavigateToProfile}
                          className="font-bold text-amber-900 underline cursor-pointer"
                        >
                          Fix
                        </button>
                      ) : (
                        <Link
                          href={primaryExc.sourceHref}
                          className="font-bold text-amber-900 underline"
                        >
                          Fix
                        </Link>
                      )}
                    </span>
                  ) : effectiveStale && run ? (
                    <span className="truncate font-semibold text-amber-900">
                      Attendance, leave, or salary changed since last save.
                    </span>
                  ) : (
                    <span className="truncate font-semibold text-amber-900">
                      {revisionSummary && revisionSummary.payableDelta > 0
                        ? `Prior payout settled; remaining balance ${formatInr(revisionSummary.payableDelta)}.`
                        : "Prior payout settled; no additional payout due."}
                    </span>
                  )}
                </div>
                {effectiveStale && run && !isImmutable && (
                  <button
                    type="button"
                    onClick={handleCalculateSingle}
                    className="px-2.5 py-1 rounded-lg bg-orange-600 text-white text-[11px] font-bold cursor-pointer shrink-0"
                  >
                    Recalculate Now
                  </button>
                )}
              </div>
            );
          })()}

          {!activeCalc ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
              {Array.from({ length: 7 }).map((_, idx) => (
                <div key={idx} className="h-16 rounded-xl bg-card-subtle animate-pulse" />
              ))}
            </div>
          ) : innerTab === "summary" ? (
            <div className={cn("space-y-3 transition-opacity", loading && "opacity-75")}>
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
                    activeCalc.calendar.eligibleWindowStart > activeCalc.calendar.monthStart &&
                    eligibleDays < activeCalc.calendar.scheduledWorkingDays
                );
                const isMidMonthExit = Boolean(
                  activeCalc.calendar.eligibleWindowEnd &&
                    activeCalc.calendar.eligibleWindowEnd < activeCalc.calendar.monthEnd &&
                    eligibleDays < activeCalc.calendar.scheduledWorkingDays
                );
                const clRemaining =
                  activeCalc.quotas.find((q) => q.code === "CL")?.remainingAfterMonth ?? 0;
                const slRemaining =
                  activeCalc.quotas.find((q) => q.code === "SL")?.remainingAfterMonth ?? 0;
                const elRemaining =
                  activeCalc.quotas.find((q) => q.code === "EL")?.remainingAfterMonth ?? 0;

                return (
                  <>
                    {(isMidMonthJoin || isMidMonthExit) && (
                      <div className="px-3 py-2 rounded-xl bg-blue-50/70 border border-blue-200 text-xs text-blue-950 flex flex-wrap items-center justify-between gap-2">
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

                    {/* Single 7-Tile KPI Strip */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                      <div className="p-2.5 rounded-xl bg-card-subtle border border-border-light">
                        <p className="text-[10px] font-bold text-text-secondary uppercase">Salary</p>
                        <p className="text-sm sm:text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                          {effectiveMonthlySalary > 0 ? formatInr(effectiveMonthlySalary) : "Not set"}
                        </p>
                        <p className="text-[10px] text-text-secondary tabular-nums truncate">
                          {isAdminOrHr
                            ? effectiveDailyRate > 0
                              ? `${formatInr(effectiveDailyRate)}/day (${effectiveDivisorDays}d divisor)`
                              : "Set salary"
                            : "Monthly base"}
                        </p>
                      </div>

                      <div className="p-2.5 rounded-xl bg-card-subtle border border-border-light">
                        <p className="text-[10px] font-bold text-text-secondary uppercase">Eligible Days</p>
                        <p className="text-sm sm:text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                          {eligibleDays}d
                        </p>
                        <p className="text-[10px] text-text-secondary tabular-nums truncate">
                          Sched {activeCalc.calendar.scheduledWorkingDays}d ({activeCalc.calendar.calendarDays}d - {activeCalc.calendar.uniquePaidNonWorkingDates.length}d off)
                        </p>
                      </div>

                      <div className="p-2.5 rounded-xl bg-card-subtle border border-border-light">
                        <p className="text-[10px] font-bold text-text-secondary uppercase">Worked</p>
                        <p className="text-sm sm:text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                          {activeCalc.actualWorkedDays}d
                        </p>
                        <p className="text-[10px] text-text-secondary tabular-nums truncate">
                          Payable: {activeCalc.payableWorkingDays}d{isAdminOrHr ? ` · ${divisorLabel}` : ""}
                        </p>
                      </div>

                      <div className="p-2.5 rounded-xl bg-card-subtle border border-border-light">
                        <p className="text-[10px] font-bold text-text-secondary uppercase">Paid Leave</p>
                        <p className="text-sm sm:text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                          {activeCalc.paidLeaveDays}d
                        </p>
                        <p className="text-[10px] text-text-secondary tabular-nums truncate">
                          CL / SL / EL
                        </p>
                      </div>

                      <div className="p-2.5 rounded-xl bg-card-subtle border border-border-light">
                        <p className="text-[10px] font-bold text-text-secondary uppercase">Unresolved</p>
                        <p className="text-sm sm:text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                          {unresolvedDays}d
                        </p>
                        <p className="text-[10px] text-text-secondary tabular-nums truncate">
                          Unresolved: {unresolvedDays}d
                        </p>
                      </div>

                      <div className="p-2.5 rounded-xl bg-card-subtle border border-border-light">
                        <p className="text-[10px] font-bold text-text-secondary uppercase">Unpaid LOP</p>
                        <p className="text-sm sm:text-base font-extrabold text-text-primary tabular-nums mt-0.5">
                          {activeCalc.unpaidDays}d
                        </p>
                        <p className="text-[10px] text-text-secondary tabular-nums truncate">
                          {lopAmount > 0 ? `-${formatInr(lopAmount)} LOP` : `Unpaid LOP: ${activeCalc.unpaidDays}d`}
                        </p>
                      </div>

                      {(() => {
                        const isPartialMonth =
                          isMonthNotClosed ||
                          (activeCalc.calendar.scheduledWorkingDays > 0 &&
                            activeCalc.payableWorkingDays < activeCalc.calendar.scheduledWorkingDays);
                        return (
                          <div
                            className={cn(
                              "p-2.5 rounded-xl border",
                              currentStatus === "PAID"
                                ? "bg-emerald-50/70 border-emerald-200"
                                : "bg-brand-purple/5 border-brand-purple/20"
                            )}
                          >
                            <p
                              className={cn(
                                "text-[10px] font-bold uppercase",
                                currentStatus === "PAID" ? "text-emerald-700" : "text-brand-purple"
                              )}
                            >
                              {isPartialMonth
                                ? `Earned so far (${activeCalc.payableWorkingDays} of ${activeCalc.calendar.scheduledWorkingDays} days)`
                                : "Net Pay"}
                            </p>
                            <p
                              className={cn(
                                "text-sm sm:text-base font-extrabold tabular-nums mt-0.5",
                                currentStatus === "PAID" ? "text-emerald-700" : "text-brand-purple"
                              )}
                            >
                              {formatInr(activeCalc.netPay)}
                            </p>
                            <p className="text-[10px] text-text-secondary tabular-nums truncate">
                              {isPartialMonth
                                ? `Projected ${formatInr(effectiveMonthlySalary)}`
                                : `Gross ${formatInr(activeCalc.grossPay)}${
                                    otherDeductions > 0 ? ` · -${formatInr(otherDeductions)}` : ""
                                  }`}
                            </p>
                          </div>
                        );
                      })()}
                    </div>

                    {/* Deterministic Formula Line */}
                    <div className="px-3 py-2 rounded-xl bg-card-subtle/60 border border-border-light/80 text-[11px] text-text-secondary font-medium tabular-nums">
                      {formatPayrollCalculationFormula({
                        monthlySalary: effectiveMonthlySalary,
                        divisorMode: activeCalc.divisorMode,
                        divisorDays: effectiveDivisorDays,
                        dailyRate: effectiveDailyRate,
                        payableWorkingDays: activeCalc.payableWorkingDays,
                        scheduledWorkingDays: activeCalc.calendar.scheduledWorkingDays,
                        eligibleWorkingDays: activeCalc.calendar.eligibleWorkingDays,
                        isOpenPeriod: activeCalc.calendar.isOpenPeriod,
                        lopAmount,
                        otherDeductions,
                        netPay: activeCalc.netPay,
                        includeDailyRate: isAdminOrHr,
                      })}
                    </div>

                    {/* Collapsible Leave Quota Summary Bar */}
                    <div className="rounded-xl border border-border-light overflow-hidden">
                      <div className="px-3.5 py-2 bg-card-subtle/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-extrabold text-text-primary">Leave Quotas:</span>
                          <span className="text-text-secondary tabular-nums">
                            CL {clRemaining}d · SL {slRemaining}d · EL {elRemaining}d remaining
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setLeaveTableExpanded((prev) => !prev)}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-purple hover:underline cursor-pointer"
                        >
                          <span>{leaveTableExpanded ? "Collapse Table" : "Expand Table"}</span>
                          {leaveTableExpanded ? (
                            <ChevronUp className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>

                      {leaveTableExpanded && (
                        <div className="overflow-x-auto border-t border-border-light">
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
                                  <td className="py-2 px-4 font-bold text-text-primary">{q.code}</td>
                                  <td className="py-2 px-3 text-right tabular-nums text-text-primary font-semibold">
                                    {q.annualEntitled}d
                                  </td>
                                  <td className="py-2 px-3 text-right tabular-nums text-text-secondary">
                                    {q.priorUsed}d
                                  </td>
                                  <td className="py-2 px-3 text-right tabular-nums text-text-primary font-semibold">
                                    {q.availableEnteringMonth}d
                                  </td>
                                  <td className="py-2 px-3 text-right tabular-nums text-emerald-700 font-bold">
                                    {q.redeemedInMonth}d
                                  </td>
                                  <td
                                    className={cn(
                                      "py-2 px-3 text-right tabular-nums font-bold",
                                      q.uncoveredExcess > 0 ? "text-rose-600" : "text-text-secondary"
                                    )}
                                  >
                                    {q.uncoveredExcess}d
                                  </td>
                                  <td className="py-2 px-4 text-right tabular-nums font-extrabold text-text-primary">
                                    {q.remainingAfterMonth}d
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          ) : innerTab === "leave" ? (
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
                        <td className="py-2 px-4 font-bold text-text-primary">{q.code}</td>
                        <td className="py-2 px-3 text-right tabular-nums text-text-primary font-semibold">
                          {q.annualEntitled}d
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums text-text-secondary">
                          {q.priorUsed}d
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums text-text-primary font-semibold">
                          {q.availableEnteringMonth}d
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums text-emerald-700 font-bold">
                          {q.redeemedInMonth}d
                        </td>
                        <td
                          className={cn(
                            "py-2 px-3 text-right tabular-nums font-bold",
                            q.uncoveredExcess > 0 ? "text-rose-600" : "text-text-secondary"
                          )}
                        >
                          {q.uncoveredExcess}d
                        </td>
                        <td className="py-2 px-4 text-right tabular-nums font-extrabold text-text-primary">
                          {q.remainingAfterMonth}d
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : innerTab === "notifications" && isPayslipPublished ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
              <div className="rounded-xl bg-card-subtle/60 border border-border-light p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Bell className="w-3.5 h-3.5 text-brand-purple" />
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-text-primary">
                      In-App Notification Preview
                    </h3>
                  </div>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-700">
                    <CheckCircle2 className="w-3 h-3" />
                    Published ({verifiedProviderRef || LIFECYCLE_STATUS_LABELS[currentStatus]})
                  </span>
                </div>
                <p className="text-xs font-bold text-text-primary">
                  {currentStatus === "PAID"
                    ? `Payout Confirmed — ${selectedMonthKey}`
                    : `Payslip Published — ${selectedMonthKey}`}
                </p>
                <p className="text-xs text-text-secondary leading-relaxed break-words">
                  Your payslip is published, view it in the app ({monthLabel}
                  {verifiedProviderRef ? ` · Ref: ${verifiedProviderRef}` : ""}).
                </p>
              </div>

              <div className="rounded-xl bg-card-subtle/60 border border-border-light p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Mail className="w-3.5 h-3.5 text-blue-600" />
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-text-primary">
                      Email Alert Preview
                    </h3>
                  </div>
                  <span className="text-[11px] font-medium text-text-secondary truncate max-w-[200px]">
                    To: {employee.email}
                  </span>
                </div>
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
              </div>
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              {/* Calculation Inputs & Provenance */}
              <div className="rounded-xl border border-border-light bg-card-subtle/40 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-extrabold text-text-primary">
                    Calculation Inputs &amp; Provenance
                  </p>
                  <span className="text-[11px] font-semibold text-text-secondary tabular-nums">
                    Policy {activeCalc.policyVersion}
                    {run ? ` · Run v${run.run_version}` : " · Live preview"}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-[11px]">
                  <div className="p-2.5 rounded-lg bg-card border border-border-light/70">
                    <p className="text-[10px] font-bold uppercase text-text-tertiary">Salary &amp; Divisor</p>
                    <p className="font-bold text-text-primary mt-0.5 tabular-nums">
                      {effectiveMonthlySalary > 0 ? formatInr(effectiveMonthlySalary) : "Not set"} · {divisorLabel} ({effectiveDivisorDays}d)
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-card border border-border-light/70">
                    <p className="text-[10px] font-bold uppercase text-text-tertiary">Holiday Calendar Applied</p>
                    <p className="font-semibold text-text-primary mt-0.5 tabular-nums truncate">
                      {activeCalc.calendar.holidayDates.length > 0
                        ? activeCalc.calendar.holidayDates.join(", ")
                        : "No declared holidays in month"}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-card border border-border-light/70">
                    <p className="text-[10px] font-bold uppercase text-text-tertiary">Attendance &amp; Leave Sources</p>
                    <p className="font-semibold text-text-primary mt-0.5 tabular-nums">
                      {activeCalc.dailyReconciliations.length}d reconciled · {activeCalc.sourceIds.leaveRequestIds.length} leaves · {activeCalc.sourceIds.regularizationIds.length} regularizations
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-card border border-border-light/70">
                    <p className="text-[10px] font-bold uppercase text-text-tertiary">Input Fingerprint</p>
                    <p className="font-mono text-[10px] text-text-primary mt-0.5 truncate">
                      {run?.input_fingerprint || "Live preview (not persisted)"}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-card border border-border-light/70">
                    <p className="text-[10px] font-bold uppercase text-text-tertiary">Calculated By</p>
                    <p className="font-semibold text-text-primary mt-0.5 truncate">
                      {run?.created_by || currentUserId || "System"}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-card border border-border-light/70">
                    <p className="text-[10px] font-bold uppercase text-text-tertiary">Timestamp</p>
                    <p className="font-semibold text-text-primary mt-0.5 tabular-nums truncate">
                      {run?.updated_at || run?.created_at || `As of ${formatPayrollDate(effectiveAsOfDate)}`}
                    </p>
                  </div>
                </div>
              </div>

              {/* Version Compare Table when >1 revision exists */}
              {revisions.length > 1 && (() => {
                const selectedRevIdx = Math.max(
                  0,
                  revisions.findIndex((r) => r.id === compareRevisionId)
                );
                const selectedRev = revisions[selectedRevIdx] || revisions[0];
                const previousRev = revisions[selectedRevIdx + 1] || revisions[1] || selectedRev;
                const diffRows: Array<{
                  label: string;
                  prev: string;
                  curr: string;
                  changed: boolean;
                }> = [
                  {
                    label: "Monthly Salary",
                    prev: formatInr(previousRev.monthly_salary ?? 0),
                    curr: formatInr(selectedRev.monthly_salary ?? 0),
                    changed: (previousRev.monthly_salary ?? 0) !== (selectedRev.monthly_salary ?? 0),
                  },
                  {
                    label: "Divisor Days",
                    prev: `${previousRev.divisor_days ?? effectiveDivisorDays}d`,
                    curr: `${selectedRev.divisor_days ?? effectiveDivisorDays}d`,
                    changed:
                      (previousRev.divisor_days ?? effectiveDivisorDays) !==
                      (selectedRev.divisor_days ?? effectiveDivisorDays),
                  },
                  {
                    label: "Payable Days",
                    prev: `${previousRev.payable_working_days ?? 0}d`,
                    curr: `${selectedRev.payable_working_days ?? 0}d`,
                    changed: (previousRev.payable_working_days ?? 0) !== (selectedRev.payable_working_days ?? 0),
                  },
                  {
                    label: "Unpaid Days",
                    prev: `${previousRev.unpaid_days}d`,
                    curr: `${selectedRev.unpaid_days}d`,
                    changed: previousRev.unpaid_days !== selectedRev.unpaid_days,
                  },
                  {
                    label: "Total Deductions",
                    prev: formatInr(previousRev.total_deductions),
                    curr: formatInr(selectedRev.total_deductions),
                    changed: previousRev.total_deductions !== selectedRev.total_deductions,
                  },
                  {
                    label: "Net Pay",
                    prev: formatInr(previousRev.net_pay),
                    curr: formatInr(selectedRev.net_pay),
                    changed: previousRev.net_pay !== selectedRev.net_pay,
                  },
                  {
                    label: "Status",
                    prev: LIFECYCLE_STATUS_LABELS[previousRev.status],
                    curr: LIFECYCLE_STATUS_LABELS[selectedRev.status],
                    changed: previousRev.status !== selectedRev.status,
                  },
                  {
                    label: "Revision Reason",
                    prev: previousRev.revision_reason || "—",
                    curr: selectedRev.revision_reason || "—",
                    changed: (previousRev.revision_reason || "") !== (selectedRev.revision_reason || ""),
                  },
                ];

                return (
                  <div className="rounded-xl border border-border-light bg-card p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-extrabold text-text-primary">
                        Version Compare (v{previousRev.run_version} → v{selectedRev.run_version})
                      </p>
                      <select
                        aria-label="Select revision to compare"
                        value={selectedRev.id}
                        onChange={(e) => setCompareRevisionId(e.target.value)}
                        className="px-2.5 py-1 rounded-lg bg-card-subtle border border-border-light text-[11px] font-bold text-text-primary"
                      >
                        {revisions.slice(0, -1).map((rev) => (
                          <option key={rev.id} value={rev.id}>
                            Compare v{rev.run_version} vs previous
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-[11px]">
                        <thead>
                          <tr className="border-b border-border-light text-text-tertiary">
                            <th className="py-1.5 pr-3 font-bold">Field</th>
                            <th className="py-1.5 pr-3 font-bold">v{previousRev.run_version}</th>
                            <th className="py-1.5 pr-3 font-bold">v{selectedRev.run_version}</th>
                            <th className="py-1.5 font-bold">Changed</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border-light/60">
                          {diffRows.map((row) => (
                            <tr
                              key={row.label}
                              className={row.changed ? "bg-amber-50/70" : undefined}
                            >
                              <td className="py-1.5 pr-3 font-semibold text-text-primary">{row.label}</td>
                              <td className="py-1.5 pr-3 tabular-nums text-text-secondary">{row.prev}</td>
                              <td className="py-1.5 pr-3 tabular-nums font-bold text-text-primary">{row.curr}</td>
                              <td className="py-1.5 font-bold">
                                {row.changed ? (
                                  <span className="text-amber-800">Modified</span>
                                ) : (
                                  <span className="text-text-tertiary">—</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })()}

              {/* Revision History List */}
              {revisions.length > 0 && (
                <div className="rounded-xl border border-border-light bg-card-subtle/40 p-3.5 space-y-2">
                  <p className="font-extrabold text-text-primary">Revision History</p>
                  <div className="divide-y divide-border-light/70">
                    {revisions.map((rev) => (
                      <div key={rev.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-bold text-text-primary">v{rev.run_version}</span> ·{" "}
                          <span className="font-semibold text-text-secondary">
                            {LIFECYCLE_STATUS_LABELS[rev.status]}
                          </span>
                          {rev.revision_reason ? ` · ${rev.revision_reason}` : ""}
                        </div>
                        <div className="tabular-nums font-bold text-text-primary">
                          {formatInr(rev.net_pay)}
                          {rev.payout_reference ? ` · Ref: ${rev.payout_reference}` : ""}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer Action Bar */}
        <div className="sticky bottom-0 z-10 bg-card/95 backdrop-blur border-t border-border-light px-4 py-2.5 sm:px-5 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-text-secondary">
            {!isPayslipPublished ? (
              <span>No email notification will be sent until published.</span>
            ) : (
              <span>Payslip published for {monthLabel}.</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isImmutable ? (
              <button
                type="button"
                onClick={handleCalculateSingle}
                disabled={busyAction !== null}
                className="px-3.5 py-1.5 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-xs font-bold text-text-primary inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60"
              >
                {busyAction === "calculate" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-purple" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5 text-brand-purple" />
                )}
                <span>Recalculate</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setRevisionModalOpen(true)}
                className="px-3.5 py-1.5 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-xs font-bold text-text-primary inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <GitBranchPlus className="w-3.5 h-3.5 text-brand-purple" />
                <span>Create Revision</span>
              </button>
            )}

            {run && (currentStatus === "DRAFT" || currentStatus === "NEEDS_REVIEW") && (
              <button
                type="button"
                onClick={handleApprove}
                disabled={
                  busyAction !== null ||
                  effectiveStale ||
                  isBlocked ||
                  isMonthNotClosed
                }
                title={
                  isMonthNotClosed
                    ? `Approval is locked while month is open (as of ${formatPayrollDate(effectiveAsOfDate)}).`
                    : zeroNetPayBlocked
                    ? "Zero net pay cannot be approved — review required."
                    : isBlocked
                    ? "Resolve blocking exceptions before approving."
                    : undefined
                }
                className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Approve &amp; Publish</span>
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
                className="px-4 py-1.5 rounded-xl bg-brand-purple hover:bg-brand-purple-hover disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm cursor-pointer active:scale-95"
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
                  className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm cursor-pointer active:scale-95"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Verify Settlement (UTR)</span>
                </button>
              )}
          </div>
        </div>
      </div>

      {/* Month Overview Table + Needs Review Filter */}
      {isAdminOrHr && (overviewRows.length > 0 || overviewLoading) && (
        <div className="rounded-2xl bg-card border border-border-light shadow-sm overflow-hidden">
          <div className="px-4 py-3 sm:px-5 border-b border-border-light flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs sm:text-sm font-extrabold text-text-primary">
                Month Overview — {monthLabel}
              </h3>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-card-subtle text-text-secondary border border-border-light tabular-nums">
                {needsReviewOnly
                  ? `${visibleOverviewRows.length} of ${overviewRows.length} employees`
                  : `${overviewRows.length} employees`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={needsReviewOnly}
                aria-pressed={needsReviewOnly}
                onClick={() => setNeedsReviewOnly((prev) => !prev)}
                className={cn(
                  "px-3 py-1 rounded-full text-[11px] font-bold border transition-all cursor-pointer inline-flex items-center gap-1.5 tabular-nums",
                  needsReviewOnly
                    ? "bg-amber-500 text-white border-amber-600 ring-2 ring-amber-300/60 shadow-xs"
                    : "bg-card-subtle text-text-secondary border-border-light hover:text-text-primary hover:border-amber-300"
                )}
              >
                <span>
                  {needsReviewOnly
                    ? `Needs review (${needsReviewCount}) · Filtered`
                    : `Needs review (${needsReviewCount})`}
                </span>
              </button>
              {needsReviewOnly && (
                <button
                  type="button"
                  onClick={() => setNeedsReviewOnly(false)}
                  className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-card-subtle text-text-secondary border border-border-light hover:text-text-primary transition-colors cursor-pointer"
                >
                  Show all ({overviewRows.length})
                </button>
              )}
              <button
                type="button"
                aria-expanded={overviewExpanded}
                onClick={() => setOverviewExpanded((prev) => !prev)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-card-subtle text-text-secondary border border-border-light hover:text-text-primary transition-colors cursor-pointer"
              >
                <span>{overviewExpanded ? "Collapse" : "Expand"}</span>
                {overviewExpanded ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          {overviewExpanded && (
            <>
              {overviewLoading && overviewRows.length === 0 ? (
                <div className="p-4 text-xs text-text-secondary">Loading month overview…</div>
              ) : visibleOverviewRows.length === 0 ? (
                <div className="p-4 text-xs text-text-secondary flex items-center justify-between gap-2">
                  <span>No employees flagged for review in {monthLabel}.</span>
                  {needsReviewOnly && (
                    <button
                      type="button"
                      onClick={() => setNeedsReviewOnly(false)}
                      className="text-xs font-bold text-brand-purple hover:underline cursor-pointer"
                    >
                      Show all ({overviewRows.length})
                    </button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-border-light bg-card-subtle/40 text-[10px] font-bold uppercase text-text-tertiary">
                        <th className="py-2 px-4">Employee</th>
                        <th className="py-2 px-3">Status</th>
                        <th className="py-2 px-3">Primary Issue</th>
                        <th
                          className="py-2 px-3 text-right"
                          title="Payable working days out of scheduled working days in the period"
                        >
                          Payable / Sched
                        </th>
                        <th className="py-2 px-4 text-right">Net Pay</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-light/70">
                      {visibleOverviewRows.map((row) => {
                        const isSelected = row.employeeId === employee.employeeId;
                        return (
                          <tr
                            key={row.employeeId}
                            onClick={() => onSelectEmployee?.(row.employeeId)}
                            className={cn(
                              "cursor-pointer transition-colors hover:bg-card-subtle/60",
                              isSelected && "bg-brand-purple/5"
                            )}
                          >
                            <td className="py-2 px-4">
                              <div className="font-bold text-text-primary">{row.fullName}</div>
                              <div className="text-[10px] text-text-secondary">
                                {row.department} · {row.designation}
                              </div>
                            </td>
                            <td className="py-2 px-3">
                              <span
                                className={cn(
                                  "px-2 py-0.5 rounded-full text-[10px] font-extrabold border",
                                  row.status === "Paid" || row.status === "Published"
                                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                    : row.status === "Blocked"
                                    ? "bg-amber-50 text-amber-800 border-amber-200"
                                    : row.status === "Approved"
                                    ? "bg-blue-50 text-blue-700 border-blue-200"
                                    : "bg-card-subtle text-text-secondary border-border-light"
                                )}
                              >
                                {row.status}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-[11px] text-text-secondary">
                              {row.primaryIssue}
                              {row.issueCount > 1 ? ` (+${row.issueCount - 1})` : ""}
                            </td>
                            <td
                              className="py-2 px-3 text-right tabular-nums text-text-secondary"
                              title={`${row.payableDays} payable of ${row.scheduledDays} scheduled working days${
                                row.eligibleDays !== undefined && row.eligibleDays < row.scheduledDays
                                  ? ` (${row.eligibleDays}d eligible)`
                                  : ""
                              }`}
                            >
                              <div>
                                {row.payableDays}/{row.scheduledDays}d
                              </div>
                              {row.eligibleDays !== undefined && row.eligibleDays < row.scheduledDays && (
                                <div className="text-[10px] text-text-tertiary">
                                  Eligible: {row.eligibleDays}d
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-4 text-right tabular-nums font-bold text-text-primary">
                              {formatInr(row.netPay)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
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
