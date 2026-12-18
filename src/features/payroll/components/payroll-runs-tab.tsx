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
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Modal } from "@/components/ui/modal";
import {
  PayrollStatusBadge,
  PayrollStatusLegend,
  normalizeUnifiedPayrollStatus,
  type UnifiedPayrollStatus,
} from "@/features/payroll/components/payroll-status-badge";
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
  onMonthKeyChange?: (monthKey: string) => void;
  initialLiveCalculation?: PayrollCalculationResult | null;
  initialRun?: PersistedPayrollRunRow | null;
  initialOverviewRows?: PayrollMonthOverviewRow[];
  initialInnerTab?: "summary" | "leave" | "notifications" | "audit";
  onInnerTabChange?: (tab: "summary" | "leave" | "notifications" | "audit") => void;
  initialDrawerOpen?: boolean;
  drawerOpen?: boolean;
  onDrawerOpenChange?: (open: boolean) => void;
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

function getOverviewDisplayStatus(row: PayrollMonthOverviewRow): UnifiedPayrollStatus {
  if (row.status === "Draft" && !row.needsReview && row.issueCount === 0 && row.netPay > 0) {
    return "Ready";
  }
  return normalizeUnifiedPayrollStatus(row.status);
}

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
  onMonthKeyChange,
  initialLiveCalculation = null,
  initialRun = null,
  initialOverviewRows,
  initialInnerTab = "summary",
  onInnerTabChange,
  initialDrawerOpen,
  drawerOpen: controlledDrawerOpen,
  onDrawerOpenChange,
  initialRevisions = [],
}: PayrollRunsTabProps) {
  const [selectedMonthKey, setSelectedMonthKey] = React.useState<string>(initialMonthKey);
  React.useEffect(() => {
    setSelectedMonthKey(initialMonthKey);
  }, [initialMonthKey]);

  const handleMonthChange = React.useCallback(
    (nextMonth: string) => {
      setSelectedMonthKey(nextMonth);
      onMonthKeyChange?.(nextMonth);
    },
    [onMonthKeyChange]
  );

  const [innerTab, setInnerTab] = React.useState<"summary" | "leave" | "notifications" | "audit">(
    initialInnerTab
  );
  React.useEffect(() => {
    setInnerTab(initialInnerTab);
  }, [initialInnerTab]);

  const handleInnerTabChange = React.useCallback(
    (nextTab: "summary" | "leave" | "notifications" | "audit") => {
      setInnerTab(nextTab);
      onInnerTabChange?.(nextTab);
    },
    [onInnerTabChange]
  );

  const [internalDrawerOpen, setInternalDrawerOpen] = React.useState<boolean>(() =>
    Boolean(
      initialDrawerOpen ??
        (initialLiveCalculation || initialRun || initialInnerTab !== "summary")
    )
  );
  const isDrawerOpen =
    controlledDrawerOpen !== undefined ? controlledDrawerOpen : internalDrawerOpen;
  const setDrawerOpen = React.useCallback(
    (open: boolean) => {
      if (controlledDrawerOpen === undefined) {
        setInternalDrawerOpen(open);
      }
      onDrawerOpenChange?.(open);
    },
    [controlledDrawerOpen, onDrawerOpenChange]
  );

  React.useEffect(() => {
    if (!isDrawerOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isDrawerOpen, setDrawerOpen]);

  const [leaveTableExpanded, setLeaveTableExpanded] = React.useState(false);
  const isAdminOrHr = canManagePayroll(userRole);
  const [loading, setLoading] = React.useState(!initialLiveCalculation);
  const [busyAction, setBusyAction] = React.useState<string | null>(null);
  const [recalculatingEmployeeId, setRecalculatingEmployeeId] = React.useState<string | null>(null);
  const [overviewRows, setOverviewRows] = React.useState<PayrollMonthOverviewRow[]>(
    initialOverviewRows || []
  );
  const [overviewLoading, setOverviewLoading] = React.useState(false);
  const [overviewError, setOverviewError] = React.useState<string | null>(null);
  const [needsReviewOnly, setNeedsReviewOnly] = React.useState(false);
  const [statusFilter, setStatusFilter] = React.useState<UnifiedPayrollStatus | null>(null);
  const [selectedRowIds, setSelectedRowIds] = React.useState<Set<string>>(() => new Set());
  const [bulkApproveConfirmOpen, setBulkApproveConfirmOpen] = React.useState(false);
  const [compareRevisionId, setCompareRevisionId] = React.useState<string>("");
  const [kpiRulesModalOpen, setKpiRulesModalOpen] = React.useState(false);
  const [kpiRulesLoading, setKpiRulesLoading] = React.useState(false);
  const [kpiRulesSaving, setKpiRulesSaving] = React.useState(false);
  const [kpiRulesPolicySnapshot, setKpiRulesPolicySnapshot] = React.useState<Record<string, any> | null>(null);
  const [kpiRulesForm, setKpiRulesForm] = React.useState<{
    enabled: boolean;
    mode: "fixed_bonus" | "percent_of_salary" | "slab_bonus";
    minScoreThreshold: number;
    maxIncentiveCap: number;
    maxPercentOfPayableSalary: number | null;
    prorateByAttendance: boolean;
    fixedBonusAmount: number;
    percentOfMonthlySalary: number;
    eligibleCategories: string[];
    evaluationPeriod: "payroll_month" | "previous_month";
    incompleteKpiHandling: "flag_for_review" | "skip_incentive";
    slabs: Array<{ minScore: number; bonusAmount: number; percentOfSalary?: number }>;
  }>({
    enabled: false,
    mode: "slab_bonus",
    minScoreThreshold: 75,
    maxIncentiveCap: 5000,
    maxPercentOfPayableSalary: null,
    prorateByAttendance: true,
    fixedBonusAmount: 1500,
    percentOfMonthlySalary: 5,
    eligibleCategories: ["full_time", "part_time"],
    evaluationPeriod: "payroll_month",
    incompleteKpiHandling: "flag_for_review",
    slabs: [
      { minScore: 90, bonusAmount: 3000, percentOfSalary: 10 },
      { minScore: 75, bonusAmount: 1500, percentOfSalary: 5 },
    ],
  });
  const [kpiOverrideModalOpen, setKpiOverrideModalOpen] = React.useState(false);
  const [kpiOverrideAmountInput, setKpiOverrideAmountInput] = React.useState("0");
  const [kpiOverrideReasonInput, setKpiOverrideReasonInput] = React.useState("");
  const [bulkApproveSkipped, setBulkApproveSkipped] = React.useState<
    Array<{ employeeId: string; fullName: string; code: string; reason: string }>
  >([]);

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
    setOverviewError(null);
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
      if (!res.ok) {
        setOverviewError(data?.error || "Failed to load month payroll overview.");
        return;
      }
      if (Array.isArray(data?.overview)) {
        setOverviewRows(data.overview);
      }
    } catch {
      setOverviewError("Network error while loading month payroll overview.");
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
      if (data?.overviewRow) {
        setOverviewRows((prev) =>
          prev.some((r) => r.employeeId === employee.employeeId)
            ? prev.map((r) => (r.employeeId === employee.employeeId ? data.overviewRow : r))
            : [data.overviewRow, ...prev]
        );
      }
      toast.success(`Saved ${monthLabel} draft for ${employee.fullName}.`);
      await fetchOverview();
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

  const handleRecalculateEmployee = async (targetEmployeeId: string) => {
    setRecalculatingEmployeeId(targetEmployeeId);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/runs", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          action: "calculate",
          employeeId: targetEmployeeId,
          monthKey: selectedMonthKey,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to recalculate payroll.");
        return;
      }
      runCacheRef.current.clear();
      await fetchOverview();
      if (targetEmployeeId === employee.employeeId) {
        await fetchRunState({ forceFresh: true });
      }
      toast.success(`Recalculated ${monthLabel} payroll.`);
    } catch {
      toast.error("Network error during recalculation.");
    } finally {
      setRecalculatingEmployeeId(null);
    }
  };

  const handleBulkRecalculate = async () => {
    const targetIds = Array.from(selectedRowIds);
    if (targetIds.length === 0) {
      await handleBatchCalculate();
      return;
    }
    setBusyAction("bulk-recalculate");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      let okCount = 0;
      for (const empId of targetIds) {
        const res = await fetch("/api/payroll/runs", {
          method: "POST",
          credentials: "same-origin",
          headers,
          body: JSON.stringify({
            action: "calculate",
            employeeId: empId,
            monthKey: selectedMonthKey,
          }),
        });
        if (res.ok) okCount++;
      }
      runCacheRef.current.clear();
      await fetchOverview();
      await fetchRunState({ forceFresh: true });
      setSelectedRowIds(new Set());
      toast.success(`Recalculated ${okCount} of ${targetIds.length} selected employee(s).`);
    } catch {
      toast.error("Network error during bulk recalculation.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleBulkApproveReady = async () => {
    const readyCandidates = overviewRows.filter(
      (r) =>
        getOverviewDisplayStatus(r) === "Ready" &&
        !r.needsReview &&
        r.netPay > 0 &&
        (selectedRowIds.size === 0 || selectedRowIds.has(r.employeeId))
    );
    if (readyCandidates.length === 0) {
      setBulkApproveConfirmOpen(false);
      return;
    }
    setBusyAction("bulk-approve");
    setBulkApproveSkipped([]);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      let approvedCount = 0;
      const skippedDetails: Array<{
        employeeId: string;
        fullName: string;
        code: string;
        reason: string;
      }> = [];

      for (const row of readyCandidates) {
        const calcRes = await fetch("/api/payroll/runs", {
          method: "POST",
          credentials: "same-origin",
          headers,
          body: JSON.stringify({
            action: "calculate",
            employeeId: row.employeeId,
            monthKey: selectedMonthKey,
          }),
        });
        const calcData = await calcRes.json().catch(() => null);
        const runId = calcData?.run?.id;
        if (!calcRes.ok || !runId) {
          skippedDetails.push({
            employeeId: row.employeeId,
            fullName: row.fullName,
            code: String(calcData?.code || "CALCULATE_FAILED"),
            reason: String(
              calcData?.error || `Calculate failed (${calcRes.status} ${calcRes.statusText})`
            ),
          });
          continue;
        }
        const appRes = await fetch("/api/payroll/runs", {
          method: "POST",
          credentials: "same-origin",
          headers,
          body: JSON.stringify({
            action: "approve",
            runId,
            employeeId: row.employeeId,
            monthKey: selectedMonthKey,
          }),
        });
        const appData = await appRes.json().catch(() => null);
        if (appRes.ok) {
          approvedCount++;
        } else {
          skippedDetails.push({
            employeeId: row.employeeId,
            fullName: row.fullName,
            code: String(appData?.code || "APPROVE_FAILED"),
            reason: String(
              appData?.error || `Approval failed (${appRes.status} ${appRes.statusText})`
            ),
          });
        }
      }
      runCacheRef.current.clear();
      await fetchOverview();
      await fetchRunState({ forceFresh: true });
      setSelectedRowIds(new Set());
      setBulkApproveConfirmOpen(false);
      setBulkApproveSkipped(skippedDetails);

      if (approvedCount === 0 && skippedDetails.length > 0) {
        const first = skippedDetails[0];
        toast.error(
          `Approved 0 Ready payroll run(s) (${skippedDetails.length} skipped): ${first.fullName} — ${first.reason}`
        );
      } else if (skippedDetails.length > 0) {
        toast.warning(
          `Approved ${approvedCount} Ready payroll run(s) (${skippedDetails.length} skipped — see details below).`
        );
      } else {
        toast.success(`Approved ${approvedCount} Ready payroll run(s).`);
      }
    } catch {
      toast.error("Network error during bulk approval.");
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
      await fetchOverview();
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

  const openKpiRulesModal = async () => {
    setKpiRulesModalOpen(true);
    setKpiRulesLoading(true);
    try {
      const targetYear = Number(selectedMonthKey.split("-")[0]) || 2026;
      const headers: Record<string, string> = {};
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch(`/api/payroll/settings?year=${targetYear}`, {
        cache: "no-store",
        credentials: "same-origin",
        headers,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to load KPI bonus rules.");
        return;
      }
      if (data?.policy) {
        setKpiRulesPolicySnapshot(data.policy);
        if (data.policy.kpiIncentiveConfig) {
          const cfg = data.policy.kpiIncentiveConfig;
          setKpiRulesForm({
            enabled: Boolean(cfg.enabled),
            mode: cfg.mode || "slab_bonus",
            minScoreThreshold: Number(cfg.minScoreThreshold ?? 75),
            maxIncentiveCap: Number(cfg.maxIncentiveCap ?? 5000),
            maxPercentOfPayableSalary:
              typeof cfg.maxPercentOfPayableSalary === "number" &&
              Number.isFinite(cfg.maxPercentOfPayableSalary)
                ? cfg.maxPercentOfPayableSalary
                : null,
            prorateByAttendance:
              cfg.prorateByAttendance === undefined ? true : Boolean(cfg.prorateByAttendance),
            fixedBonusAmount: Number(cfg.fixedBonusAmount ?? 1500),
            percentOfMonthlySalary: Number(cfg.percentOfMonthlySalary ?? 5),
            eligibleCategories: Array.isArray(cfg.eligibleCategories) && cfg.eligibleCategories.length > 0
              ? cfg.eligibleCategories.filter((c: string) => String(c).toLowerCase() !== "intern")
              : ["full_time", "part_time"],
            evaluationPeriod: cfg.evaluationPeriod === "previous_month" ? "previous_month" : "payroll_month",
            incompleteKpiHandling: cfg.incompleteKpiHandling === "skip_incentive" ? "skip_incentive" : "flag_for_review",
            slabs:
              Array.isArray(cfg.slabs) && cfg.slabs.length > 0
                ? cfg.slabs.map((s: any) => ({
                    minScore: Number(s.minScore ?? 75),
                    bonusAmount: Number(s.bonusAmount ?? 0),
                    percentOfSalary: s.percentOfSalary !== undefined ? Number(s.percentOfSalary) : undefined,
                  }))
                : [
                    { minScore: 90, bonusAmount: 3000, percentOfSalary: 10 },
                    { minScore: 75, bonusAmount: 1500, percentOfSalary: 5 },
                  ],
          });
        }
      }
    } catch {
      toast.error("Network error loading KPI bonus rules.");
    } finally {
      setKpiRulesLoading(false);
    }
  };

  const handleSaveKpiRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setKpiRulesSaving(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const payload = {
        ...(kpiRulesPolicySnapshot || {}),
        kpiIncentiveConfig: kpiRulesForm,
      };
      const res = await fetch("/api/payroll/settings", {
        method: "PUT",
        credentials: "same-origin",
        headers,
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to update KPI bonus rules.");
        return;
      }
      if (data?.policy) {
        setKpiRulesPolicySnapshot(data.policy);
      }
      runCacheRef.current.clear();
      setKpiRulesModalOpen(false);
      toast.success(
        kpiRulesForm.enabled
          ? "KPI incentive rules saved. Additive KPI bonuses will be evaluated for this organization."
          : "KPI incentive rules saved (opt-in incentives disabled)."
      );
      await fetchOverview();
      await fetchRunState({ forceFresh: true });
    } catch {
      toast.error("Network error saving KPI bonus rules.");
    } finally {
      setKpiRulesSaving(false);
    }
  };

  const handleSaveKpiOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedAmount = Number(kpiOverrideAmountInput);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      toast.error("Incentive override amount must be a non-negative number.");
      return;
    }
    if (kpiOverrideReasonInput.trim().length < 5) {
      toast.error("Please provide an audit reason of at least 5 characters.");
      return;
    }
    setBusyAction("kpi_override");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/runs", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          action: "kpi_override",
          employeeId: employee.employeeId,
          monthKey: selectedMonthKey,
          kpiIncentiveOverride: {
            amount: Math.round(parsedAmount),
            reason: kpiOverrideReasonInput.trim(),
          },
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to apply KPI incentive override.");
        return;
      }
      const cacheKey = `${employee.employeeId}:${selectedMonthKey}:${employee.profile.monthlySalary}:${employee.profile.updatedAt}`;
      applySnapshotToState(cacheKey, {
        run: data.run || run,
        isStale: Boolean(data.isStale),
        liveCalculation: data.liveCalculation || liveCalc,
        revisionSummary: data.revisionSummary ?? revisionSummary,
        revisions: Array.isArray(data.revisions) ? data.revisions : revisions,
        exceptions: Array.isArray(data.exceptions) ? data.exceptions : exceptions,
        maskedPaymentDestination: data.maskedPaymentDestination ?? maskedDest,
      });
      runCacheRef.current.clear();
      setKpiOverrideModalOpen(false);
      toast.success(`Applied KPI incentive override for ${employee.fullName}.`);
      await fetchOverview();
    } catch {
      toast.error("Network error applying KPI incentive override.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearKpiOverride = async () => {
    setBusyAction("kpi_override");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/runs", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          action: "kpi_override",
          employeeId: employee.employeeId,
          monthKey: selectedMonthKey,
          kpiIncentiveOverride: { clear: true },
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to clear KPI incentive override.");
        return;
      }
      const cacheKey = `${employee.employeeId}:${selectedMonthKey}:${employee.profile.monthlySalary}:${employee.profile.updatedAt}`;
      applySnapshotToState(cacheKey, {
        run: data.run || run,
        isStale: Boolean(data.isStale),
        liveCalculation: data.liveCalculation || liveCalc,
        revisionSummary: data.revisionSummary ?? revisionSummary,
        revisions: Array.isArray(data.revisions) ? data.revisions : revisions,
        exceptions: Array.isArray(data.exceptions) ? data.exceptions : exceptions,
        maskedPaymentDestination: data.maskedPaymentDestination ?? maskedDest,
      });
      runCacheRef.current.clear();
      toast.success(`Cleared KPI incentive override for ${employee.fullName}.`);
      await fetchOverview();
    } catch {
      toast.error("Network error clearing KPI incentive override.");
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

  const visibleOverviewRows = React.useMemo(() => {
    return overviewRows.filter((r) => {
      if (needsReviewOnly && !r.needsReview) return false;
      if (statusFilter) {
        const displayStatus = getOverviewDisplayStatus(r);
        const mapped = displayStatus === "Preview" ? "Draft" : displayStatus;
        if (mapped !== statusFilter) return false;
      }
      return true;
    });
  }, [needsReviewOnly, statusFilter, overviewRows]);

  const overviewSummary = React.useMemo(() => {
    const counts = {
      Ready: 0,
      Blocked: 0,
      Approved: 0,
      Published: 0,
      Paid: 0,
      Draft: 0,
      Stale: 0,
      Preview: 0,
    };
    let totalNetPay = 0;
    for (const row of overviewRows) {
      const displayStatus = getOverviewDisplayStatus(row);
      counts[displayStatus] = (counts[displayStatus] || 0) + 1;
      totalNetPay += Number(row.netPay || 0);
    }
    const readyRows = overviewRows.filter(
      (r) =>
        getOverviewDisplayStatus(r) === "Ready" &&
        !r.needsReview &&
        r.netPay > 0
    );
    const selectedReadyRows =
      selectedRowIds.size > 0
        ? readyRows.filter((r) => selectedRowIds.has(r.employeeId))
        : readyRows;
    return {
      counts,
      totalNetPay,
      readyRows,
      selectedReadyRows,
    };
  }, [overviewRows, selectedRowIds]);

  const toggleRowSelected = (empId: string) => {
    setSelectedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(empId)) next.delete(empId);
      else next.add(empId);
      return next;
    });
  };

  const toggleAllVisibleSelected = () => {
    const allSelected =
      visibleOverviewRows.length > 0 &&
      visibleOverviewRows.every((r) => selectedRowIds.has(r.employeeId));
    if (allSelected) {
      setSelectedRowIds(new Set());
    } else {
      setSelectedRowIds(new Set(visibleOverviewRows.map((r) => r.employeeId)));
    }
  };

  const getOverviewActionableProblem = (row: PayrollMonthOverviewRow) => {
    const normalized = normalizeUnifiedPayrollStatus(row.status);
    const issue = row.primaryIssue || "";
    const hasProblem = normalized === "Blocked" || row.needsReview || row.issueCount > 0;
    if (!hasProblem) {
      return {
        hasProblem: false,
        explanation: issue && issue !== "Ready" ? issue : "All checks passed",
        actionType: null as "salary" | "attendance" | "recalculate" | null,
        actionLabel: null as string | null,
      };
    }
    if (/salary|profile/i.test(issue)) {
      return {
        hasProblem: true,
        explanation: `${issue} — No active monthly salary configured.`,
        actionType: "salary" as const,
        actionLabel: "Set Salary",
      };
    }
    if (/zero net pay/i.test(issue) && row.netPay <= 0) {
      return {
        hasProblem: true,
        explanation: "Net pay is ₹0 despite active salary — verify attendance/LOP.",
        actionType: "recalculate" as const,
        actionLabel: "Recalculate",
      };
    }
    if (/attendance|missing|unresolved/i.test(issue)) {
      return {
        hasProblem: true,
        explanation: `${issue} — review attendance before approval.`,
        actionType: "attendance" as const,
        actionLabel: "Review Attendance",
      };
    }
    return {
      hasProblem: true,
      explanation: issue || "Review required before approval.",
      actionType: "recalculate" as const,
      actionLabel: "Recalculate",
    };
  };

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

  const drawerTabs = React.useMemo(
    () =>
      [
        { key: "summary", label: "Summary" },
        { key: "leave", label: "Leave" },
        ...(isPayslipPublished ? [{ key: "notifications" as const, label: "Notifications" }] : []),
        { key: "audit", label: "Audit" },
      ] as Array<{ key: "summary" | "leave" | "notifications" | "audit"; label: string }>,
    [isPayslipPublished]
  );

  const handleTabListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = drawerTabs.findIndex((t) => t.key === innerTab);
    if (idx === -1) return;
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % drawerTabs.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + drawerTabs.length) % drawerTabs.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = drawerTabs.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      const nextTab = drawerTabs[nextIdx];
      handleInnerTabChange(nextTab.key);
      const targetBtn = document.getElementById(`payroll-tab-${nextTab.key}`);
      targetBtn?.focus();
    }
  };

  const renderOverviewProblemCell = (row: PayrollMonthOverviewRow) => {
    const problem = getOverviewActionableProblem(row);
    const isRowRecalculating = recalculatingEmployeeId === row.employeeId;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-text-secondary">
          {problem.explanation}
          {row.issueCount > 1 ? ` (+${row.issueCount - 1})` : ""}
        </span>
        {problem.actionType === "salary" && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelectEmployee?.(row.employeeId);
              onNavigateToProfile?.();
            }}
            className="px-2 py-0.5 rounded-md bg-brand-purple/10 text-brand-purple hover:bg-brand-purple/20 text-[10px] font-bold cursor-pointer whitespace-nowrap"
          >
            {problem.actionLabel}
          </button>
        )}
        {problem.actionType === "recalculate" && (
          <button
            type="button"
            disabled={isRowRecalculating || busyAction !== null}
            onClick={(e) => {
              e.stopPropagation();
              void handleRecalculateEmployee(row.employeeId);
            }}
            className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 hover:bg-amber-200 text-[10px] font-bold cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            {isRowRecalculating ? "Recalculating…" : problem.actionLabel}
          </button>
        )}
        {problem.actionType === "attendance" && (
          <Link
            href={`/attendance?employeeId=${encodeURIComponent(row.employeeId)}`}
            onClick={(e) => e.stopPropagation()}
            className="px-2 py-0.5 rounded-md bg-sky-50 text-sky-800 border border-sky-200 hover:bg-sky-100 text-[10px] font-bold whitespace-nowrap"
          >
            {problem.actionLabel}
          </Link>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Overview-First Primary Landing View */}
      {isAdminOrHr && (
        <div className="space-y-3">
          <div className="rounded-2xl bg-card border border-border-light shadow-sm overflow-hidden">
            <div className="px-4 py-3.5 sm:px-5 border-b border-border-light flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm sm:text-base font-extrabold text-text-primary">
                  Month Overview — {monthLabel}
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-card-subtle text-text-secondary border border-border-light tabular-nums">
                  {needsReviewOnly || statusFilter
                    ? `${visibleOverviewRows.length} of ${overviewRows.length} employees`
                    : `${overviewRows.length} employees`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <PayrollPeriodSelector
                  value={selectedMonthKey}
                  onChange={handleMonthChange}
                  monthId="payroll-overview-month"
                  yearId="payroll-overview-year"
                />

                <button
                  type="button"
                  role="switch"
                  aria-checked={needsReviewOnly}
                  aria-pressed={needsReviewOnly}
                  aria-label="Filter employees needing review"
                  onClick={() => setNeedsReviewOnly((prev) => !prev)}
                  className={cn(
                    "px-3 py-1.5 rounded-full text-[11px] font-bold border transition-all cursor-pointer inline-flex items-center gap-1.5 tabular-nums",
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
                    className="px-2.5 py-1.5 rounded-full text-[11px] font-semibold bg-card-subtle text-text-secondary border border-border-light hover:text-text-primary transition-colors cursor-pointer"
                  >
                    Show all ({overviewRows.length})
                  </button>
                )}

                {isAdminOrHr && (
                  <button
                    type="button"
                    onClick={openKpiRulesModal}
                    disabled={busyAction !== null}
                    className="px-3 py-1.5 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-xs font-bold text-text-primary inline-flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-60"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-brand-purple" />
                    <span>KPI Bonus Rules</span>
                  </button>
                )}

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

            <div className="px-4 py-2 sm:px-5 border-b border-border-light bg-card-subtle/30">
              <PayrollStatusLegend
                activeStatus={statusFilter}
                onSelectStatus={setStatusFilter}
              />
            </div>

            {/* Skeleton Loading, Error & Empty States */}
            {overviewLoading && overviewRows.length === 0 ? (
              <div aria-busy="true" aria-label="Loading month payroll overview" className="p-4 space-y-2.5">
                <div className="hidden md:block space-y-2">
                  {[0, 1, 2, 3, 4].map((idx) => (
                    <div key={idx} className="h-11 rounded-xl bg-card-subtle animate-pulse" />
                  ))}
                </div>
                <div className="md:hidden space-y-2.5">
                  {[0, 1, 2].map((idx) => (
                    <div key={idx} className="h-24 rounded-xl bg-card-subtle animate-pulse" />
                  ))}
                </div>
              </div>
            ) : overviewError && overviewRows.length === 0 ? (
              <div
                role="alert"
                className="p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-rose-50/70 text-rose-900 text-xs"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                  <span>
                    <strong>Unable to load {monthLabel} overview:</strong> {overviewError}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void fetchOverview()}
                  className="px-3 py-1.5 rounded-lg bg-card border border-rose-200 text-rose-800 font-bold hover:bg-rose-100/50 inline-flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            ) : overviewRows.length === 0 ? (
              <div className="p-8 text-center space-y-2.5">
                <p className="text-xs font-semibold text-text-secondary">
                  No payroll overview rows calculated for {monthLabel} yet.
                </p>
                <button
                  type="button"
                  onClick={handleBatchCalculate}
                  disabled={busyAction !== null}
                  className="px-3.5 py-1.5 rounded-xl bg-brand-purple text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Batch Calculate</span>
                </button>
              </div>
            ) : visibleOverviewRows.length === 0 ? (
              <div className="p-4 text-xs text-text-secondary flex items-center justify-between gap-2">
                <span>
                  {statusFilter
                    ? `No employees with ${statusFilter} status in ${monthLabel}.`
                    : `No employees flagged for review in ${monthLabel}.`}
                </span>
                {(needsReviewOnly || statusFilter) && (
                  <button
                    type="button"
                    onClick={() => {
                      setNeedsReviewOnly(false);
                      setStatusFilter(null);
                    }}
                    className="text-xs font-bold text-brand-purple hover:underline cursor-pointer"
                  >
                    Show all ({overviewRows.length})
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-border-light bg-card-subtle/40 text-[10px] font-bold uppercase text-text-tertiary">
                        <th className="py-2.5 pl-4 pr-2 w-8">
                          <input
                            type="checkbox"
                            aria-label="Select all employees"
                            checked={
                              visibleOverviewRows.length > 0 &&
                              visibleOverviewRows.every((r) => selectedRowIds.has(r.employeeId))
                            }
                            onChange={toggleAllVisibleSelected}
                            className="rounded border-border-light cursor-pointer"
                          />
                        </th>
                        <th className="py-2.5 px-3">Employee</th>
                        <th className="py-2.5 px-3">Status</th>
                        <th className="py-2.5 px-3">Primary Issue</th>
                        <th
                          className="py-2.5 px-3 text-right"
                          title="Payable working days out of scheduled working days in the period"
                        >
                          Payable / Sched
                        </th>
                        <th className="py-2.5 px-4 text-right">Net Pay</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-light/70">
                      {visibleOverviewRows.map((row) => {
                        const isSelected = isDrawerOpen && row.employeeId === employee.employeeId;
                        const isChecked = selectedRowIds.has(row.employeeId);
                        return (
                          <tr
                            key={row.employeeId}
                            onClick={() => {
                              onSelectEmployee?.(row.employeeId);
                              setDrawerOpen(true);
                            }}
                            className={cn(
                              "cursor-pointer transition-colors hover:bg-card-subtle/60",
                              isSelected && "bg-brand-purple/5"
                            )}
                          >
                            <td
                              className="py-2.5 pl-4 pr-2"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                aria-label={`Select ${row.fullName}`}
                                checked={isChecked}
                                onChange={() => toggleRowSelected(row.employeeId)}
                                className="rounded border-border-light cursor-pointer"
                              />
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="font-bold text-text-primary">{row.fullName}</div>
                              <div className="text-[10px] text-text-secondary">
                                {row.department} · {row.designation}
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              <PayrollStatusBadge status={getOverviewDisplayStatus(row)} />
                            </td>
                            <td className="py-2.5 px-3">{renderOverviewProblemCell(row)}</td>
                            <td
                              className="py-2.5 px-3 text-right tabular-nums text-text-secondary"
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
                            <td className="py-2.5 px-4 text-right tabular-nums font-bold text-text-primary">
                              {formatInr(row.netPay)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Responsive Mobile Cards (< md) */}
                <div className="md:hidden divide-y divide-border-light/70">
                  {visibleOverviewRows.map((row) => {
                    const isChecked = selectedRowIds.has(row.employeeId);
                    return (
                      <div
                        key={row.employeeId}
                        onClick={() => {
                          onSelectEmployee?.(row.employeeId);
                          setDrawerOpen(true);
                        }}
                        className="p-3.5 space-y-2.5 hover:bg-card-subtle/50 cursor-pointer"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              aria-label={`Select ${row.fullName}`}
                              checked={isChecked}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => toggleRowSelected(row.employeeId)}
                              className="mt-1 rounded border-border-light cursor-pointer"
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-text-primary truncate">
                                {row.fullName}
                              </div>
                              <div className="text-[10px] text-text-secondary truncate">
                                {row.department} · {row.designation}
                              </div>
                            </div>
                          </div>
                          <PayrollStatusBadge status={getOverviewDisplayStatus(row)} />
                        </div>

                        <div className="flex items-center justify-between text-xs pt-1 border-t border-border-light/50">
                          <div className="text-text-secondary tabular-nums">
                            <span className="font-semibold">
                              {row.payableDays}/{row.scheduledDays}d
                            </span>
                            {row.eligibleDays !== undefined && row.eligibleDays < row.scheduledDays && (
                              <span className="text-[10px] text-text-tertiary ml-1.5">
                                (Eligible: {row.eligibleDays}d)
                              </span>
                            )}
                          </div>
                          <div className="font-extrabold text-text-primary tabular-nums">
                            {formatInr(row.netPay)}
                          </div>
                        </div>

                        {(normalizeUnifiedPayrollStatus(row.status) === "Blocked" || row.needsReview) && (
                          <div className="pt-1">{renderOverviewProblemCell(row)}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Sticky Bulk-Action Bar */}
          {overviewRows.length > 0 && (
            <div
              role="region"
              aria-label="Bulk payroll summary and actions"
              className="sticky bottom-3 z-20 rounded-2xl bg-card/95 backdrop-blur-md border border-border-light shadow-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
            >
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                <div>
                  <span className="text-[10px] uppercase tracking-wider font-bold text-text-tertiary block">
                    Total Net Pay
                  </span>
                  <span className="text-sm font-extrabold text-text-primary tabular-nums">
                    {formatInr(overviewSummary.totalNetPay)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                  <span className="px-2 py-0.5 rounded-full bg-teal-50 text-teal-800 border border-teal-200 font-bold">
                    Ready: {overviewSummary.counts.Ready}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-bold">
                    Blocked: {overviewSummary.counts.Blocked}
                  </span>
                  {overviewSummary.counts.Approved > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 font-bold">
                      Approved: {overviewSummary.counts.Approved}
                    </span>
                  )}
                  {overviewSummary.counts.Paid > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold">
                      Paid: {overviewSummary.counts.Paid}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleBulkRecalculate}
                  disabled={busyAction !== null}
                  className="px-3 py-1.5 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-xs font-bold text-text-primary inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {busyAction === "bulk-recalculate" || busyAction === "batch" ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-purple" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5 text-brand-purple" />
                  )}
                  <span>
                    {selectedRowIds.size > 0
                      ? `Recalculate Selected (${selectedRowIds.size})`
                      : "Recalculate Selected"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setBulkApproveConfirmOpen(true)}
                  disabled={
                    busyAction !== null ||
                    overviewSummary.selectedReadyRows.length === 0 ||
                    isMonthNotClosed
                  }
                  title={
                    isMonthNotClosed
                      ? `Approval locked until ${monthLabel} closes.`
                      : overviewSummary.selectedReadyRows.length === 0
                      ? "No Ready employees to approve (Blocked rows are excluded)."
                      : `Approve ${overviewSummary.selectedReadyRows.length} Ready run(s)`
                  }
                  className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-45 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Approve Ready ({overviewSummary.selectedReadyRows.length})</span>
                </button>
              </div>
            </div>
          )}

          {bulkApproveSkipped.length > 0 && (
            <div
              role="alert"
              className="mx-4 mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-900 dark:text-rose-200"
            >
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span>
                  Bulk approval skipped {bulkApproveSkipped.length} employee(s)
                </span>
                <button
                  type="button"
                  onClick={() => setBulkApproveSkipped([])}
                  className="text-[11px] font-medium hover:underline cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              <ul className="mt-2 space-y-1 text-[11px]">
                {bulkApproveSkipped.map((item) => (
                  <li key={item.employeeId}>
                    <strong>{item.fullName}</strong>{" "}
                    <code className="rounded bg-rose-500/15 px-1 py-0.5 text-[10px]">
                      {item.code}
                    </code>
                    : {item.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Slide-Over Detail Drawer (Period Calculation, Leave & Audit) */}
      {isDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]"
          onClick={() => setDrawerOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="payroll-drawer-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-3xl h-full bg-card border-l border-border-light shadow-2xl flex flex-col overflow-hidden"
          >
            {/* Compact Header with Merged Employee Selector, Period Selector & Close Button */}
            <div className="px-4 py-3.5 sm:px-5 border-b border-border-light flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="payroll-drawer-title"
                    className="text-sm sm:text-base font-extrabold text-text-primary"
                  >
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
                    const unifiedStatusKey =
                      currentStatus === "PAID"
                        ? "Paid"
                        : isPayslipPublished
                        ? "Published"
                        : currentStatus === "APPROVED"
                        ? "Approved"
                        : effectiveStale
                        ? "Stale"
                        : isBlocked
                        ? "Blocked"
                        : "Ready";
                    return (
                      <PayrollStatusBadge
                        status={unifiedStatusKey}
                        label={combinedStatusLabel}
                        title={
                          isMonthNotClosed
                            ? `Provisional preview, approval locked until the month closes (as of ${formatPayrollDate(effectiveAsOfDate)})`
                            : undefined
                        }
                      />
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
                    className="max-w-[220px] px-2.5 py-1.5 rounded-xl bg-card-subtle border border-border-light text-xs font-bold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple/25"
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
                  onChange={handleMonthChange}
                  monthId="payroll-run-month"
                  yearId="payroll-run-year"
                />

                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Close period calculation drawer"
                  className="p-1.5 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-text-secondary hover:text-text-primary cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Internal Card Tabs */}
            <div
              role="tablist"
              aria-label="Employee payroll details"
              onKeyDown={handleTabListKeyDown}
              className="px-4 sm:px-5 pt-2.5 border-b border-border-light flex items-center gap-1.5 bg-card-subtle/40 shrink-0"
            >
              {drawerTabs.map((tab) => (
                <button
                  key={tab.key}
                  id={`payroll-tab-${tab.key}`}
                  type="button"
                  role="tab"
                  aria-selected={innerTab === tab.key}
                  aria-controls={`payroll-tabpanel-${tab.key}`}
                  onClick={() => handleInnerTabChange(tab.key)}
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
            <div
              role="tabpanel"
              id={`payroll-tabpanel-${innerTab}`}
              aria-labelledby={`payroll-tab-${innerTab}`}
              className="p-4 sm:p-5 space-y-3.5 overflow-y-auto flex-1"
            >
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
                        kpiIncentiveAmount: activeCalc.kpiIncentive?.incentiveAmount ?? 0,
                        kpiIncentiveNote: activeCalc.kpiIncentive?.formulaNote ?? null,
                        netPay: activeCalc.netPay,
                        includeDailyRate: isAdminOrHr,
                      })}
                    </div>

                    {(() => {
                      const unpaidLopDays = (activeCalc.dailyReconciliations || []).filter(
                        (d) => Number(d.unpaidFraction || 0) > 0
                      );
                      if (unpaidLopDays.length === 0) return null;
                      return (
                        <div className="px-3 py-2 rounded-xl bg-rose-50/60 border border-rose-200/80 text-[11px] text-rose-900">
                          <span className="font-bold">
                            Unpaid LOP dates ({activeCalc.unpaidDays}d):{" "}
                          </span>
                          <span className="tabular-nums">
                            {unpaidLopDays
                              .map(
                                (d) =>
                                  `${d.date} (${d.unpaidFraction}d · ${d.attendanceStatus.replace(/_/g, " ")})`
                              )
                              .join(", ")}
                          </span>
                        </div>
                      );
                    })()}

                    {/* Opt-In KPI Performance Incentive Card */}
                    {activeCalc.kpiIncentive?.enabled && (
                      <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50/50 border border-emerald-200/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs">
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-extrabold text-text-primary">
                              KPI Performance Incentive
                            </span>
                            {activeCalc.kpiIncentive.isOverridden ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200">
                                Manual Override
                              </span>
                            ) : activeCalc.kpiIncentive.dataStatus === "incomplete" ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                Incomplete KPI Data
                              </span>
                            ) : /excluded by KPI incentive policy/i.test(
                                activeCalc.kpiIncentive.formulaNote || ""
                              ) ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                                Category Ineligible
                              </span>
                            ) : activeCalc.kpiIncentive.applied ? (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                Additive Bonus
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                                Below Threshold
                              </span>
                            )}
                            <span className="text-[11px] font-extrabold text-emerald-700 tabular-nums">
                              +{formatInr(activeCalc.kpiIncentive.incentiveAmount)}
                            </span>
                          </div>
                          <p className="text-[11px] text-text-secondary">
                            {activeCalc.kpiIncentive.formulaNote ||
                              `Evaluated for ${activeCalc.kpiIncentive.evaluationMonthKey} · Threshold ${activeCalc.kpiIncentive.minScoreThreshold}%`}
                            {activeCalc.kpiIncentive.overrideReason
                              ? ` · Reason: ${activeCalc.kpiIncentive.overrideReason}`
                              : ""}
                          </p>
                        </div>

                        {isAdminOrHr && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={busyAction !== null || isImmutable}
                              title={
                                isImmutable
                                  ? "Approved or paid snapshots are immutable — create a revision to adjust."
                                  : "Override KPI performance incentive for this employee"
                              }
                              onClick={() => {
                                setKpiOverrideAmountInput(
                                  String(activeCalc.kpiIncentive?.incentiveAmount ?? 0)
                                );
                                setKpiOverrideReasonInput(
                                  activeCalc.kpiIncentive?.overrideReason || ""
                                );
                                setKpiOverrideModalOpen(true);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-card hover:bg-card-subtle border border-border-light text-[11px] font-bold text-text-primary cursor-pointer disabled:opacity-50"
                            >
                              Override Incentive
                            </button>
                            {activeCalc.kpiIncentive.isOverridden && !isImmutable && (
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={handleClearKpiOverride}
                                className="px-2.5 py-1 rounded-lg bg-card hover:bg-rose-50 border border-rose-200 text-[11px] font-bold text-rose-700 cursor-pointer disabled:opacity-50"
                              >
                                Clear Override
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}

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
                          aria-expanded={leaveTableExpanded}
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
              {(() => {
                const unpaidLopDays = (activeCalc.dailyReconciliations || []).filter(
                  (d) => Number(d.unpaidFraction || 0) > 0
                );
                if (unpaidLopDays.length === 0) return null;
                return (
                  <div className="px-4 py-2.5 bg-rose-50/50 border-t border-border-light text-[11px] text-rose-900">
                    <span className="font-bold">
                      Unpaid LOP Breakdown ({activeCalc.unpaidDays}d):{" "}
                    </span>
                    <span className="tabular-nums">
                      {unpaidLopDays
                        .map((d) => {
                          const srcParts: string[] = [];
                          if (d.sourceIds?.attendanceId) srcParts.push(`att:${d.sourceIds.attendanceId}`);
                          if (d.sourceIds?.regularizationIds?.length) {
                            srcParts.push(`reg:${d.sourceIds.regularizationIds.join("+")}`);
                          }
                          if (d.sourceIds?.leaveRequestIds?.length) {
                            srcParts.push(`leave:${d.sourceIds.leaveRequestIds.join("+")}`);
                          }
                          const srcStr = srcParts.length > 0 ? ` [${srcParts.join(", ")}]` : "";
                          return `${d.date} (${d.unpaidFraction}d · ${d.attendanceStatus.replace(
                            /_/g,
                            " "
                          )}${d.leaveBreakdown?.lop ? `, LOP leave ${d.leaveBreakdown.lop}d` : ""}${srcStr})`;
                        })
                        .join(", ")}
                    </span>
                  </div>
                );
              })()}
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
                  {(() => {
                    const unpaidLopDays = (activeCalc.dailyReconciliations || []).filter(
                      (d) => Number(d.unpaidFraction || 0) > 0
                    );
                    if (unpaidLopDays.length === 0) return null;
                    return (
                      <div className="sm:col-span-2 lg:col-span-3 p-2.5 rounded-lg bg-rose-50/50 border border-rose-200/80 text-[11px] text-rose-900">
                        <p className="text-[10px] font-bold uppercase text-rose-700">
                          Unpaid LOP Audit Sources ({activeCalc.unpaidDays}d)
                        </p>
                        <p className="mt-0.5 tabular-nums">
                          {unpaidLopDays
                            .map((d) => {
                              const srcParts: string[] = [];
                              if (d.sourceIds?.attendanceId) srcParts.push(`att:${d.sourceIds.attendanceId}`);
                              if (d.sourceIds?.regularizationIds?.length) {
                                srcParts.push(`reg:${d.sourceIds.regularizationIds.join("+")}`);
                              }
                              if (d.sourceIds?.leaveRequestIds?.length) {
                                srcParts.push(`leave:${d.sourceIds.leaveRequestIds.join("+")}`);
                              }
                              const srcStr = srcParts.length > 0 ? ` [${srcParts.join(", ")}]` : "";
                              return `${d.date} (${d.unpaidFraction}d · ${d.attendanceStatus.replace(
                                /_/g,
                                " "
                              )}${srcStr})`;
                            })
                            .join(", ")}
                        </p>
                      </div>
                    );
                  })()}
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
                    prev: `${previousRev.divisor_days ?? 24}d`,
                    curr: `${selectedRev.divisor_days ?? 24}d`,
                    changed: (previousRev.divisor_days ?? 24) !== (selectedRev.divisor_days ?? 24),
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
        </div>
      )}

      {/* Bulk Approve Ready Confirmation Modal */}
      <Modal
        open={bulkApproveConfirmOpen}
        onOpenChange={setBulkApproveConfirmOpen}
        title={`Approve Ready Payroll Runs — ${monthLabel}`}
        description={`Only ${overviewSummary.selectedReadyRows.length} Ready employee(s) will be approved. ${overviewSummary.counts.Blocked} Blocked employee(s) are automatically excluded.`}
        className="max-w-md"
      >
        <div className="space-y-4 text-xs">
          <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200 text-blue-950 space-y-1">
            <p className="font-bold">
              Confirm approval for {overviewSummary.selectedReadyRows.length} Ready run(s)
            </p>
            <p className="text-blue-900/80">
              Blocked rows ({overviewSummary.counts.Blocked}) are never included in bulk approval.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setBulkApproveConfirmOpen(false)}
              className="px-4 py-2 rounded-xl bg-card-subtle border border-border-light text-xs font-bold text-text-primary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleBulkApproveReady}
              disabled={busyAction !== null || overviewSummary.selectedReadyRows.length === 0}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {busyAction === "bulk-approve" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Confirm Approve ({overviewSummary.selectedReadyRows.length})</span>
            </button>
          </div>
        </div>
      </Modal>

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

      {/* KPI Bonus Rules Modal */}
      <Modal
        open={kpiRulesModalOpen}
        onOpenChange={setKpiRulesModalOpen}
        title="KPI Performance Incentive Rules"
        description="Opt-in additive bonus policy per organization. Contractual base salary is never reduced by low KPI scores."
        className="max-w-xl"
      >
        {kpiRulesLoading ? (
          <div className="py-8 flex items-center justify-center gap-2 text-xs text-text-secondary">
            <Loader2 className="w-4 h-4 animate-spin text-brand-purple" />
            <span>Loading KPI bonus policy...</span>
          </div>
        ) : (
          <form onSubmit={handleSaveKpiRules} className="space-y-4 text-xs">
            <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-card-subtle border border-border-light cursor-pointer">
              <div>
                <span className="font-bold text-text-primary block">
                  Enable KPI Performance Incentives (Opt-In)
                </span>
                <span className="text-[11px] text-text-secondary">
                  Disabled by default so base payroll runs remain unchanged unless opted in.
                </span>
              </div>
              <input
                type="checkbox"
                checked={kpiRulesForm.enabled}
                onChange={(e) =>
                  setKpiRulesForm((prev) => ({ ...prev, enabled: e.target.checked }))
                }
                className="rounded border-border-light cursor-pointer"
              />
            </label>

            {kpiRulesForm.enabled && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Bonus Calculation Mode
                    </label>
                    <select
                      value={kpiRulesForm.mode}
                      onChange={(e) =>
                        setKpiRulesForm((prev) => ({
                          ...prev,
                          mode: e.target.value as "fixed_bonus" | "percent_of_salary" | "slab_bonus",
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border-light bg-card text-xs font-semibold text-text-primary"
                    >
                      <option value="slab_bonus">Tiered Score Slabs</option>
                      <option value="fixed_bonus">Flat Bonus Above Threshold</option>
                      <option value="percent_of_salary">% of Monthly Salary</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      KPI Evaluation Period
                    </label>
                    <select
                      value={kpiRulesForm.evaluationPeriod}
                      onChange={(e) =>
                        setKpiRulesForm((prev) => ({
                          ...prev,
                          evaluationPeriod: e.target.value as "payroll_month" | "previous_month",
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border-light bg-card text-xs font-semibold text-text-primary"
                    >
                      <option value="payroll_month">Same Payroll Month</option>
                      <option value="previous_month">Previous Completed Month</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Minimum KPI Score (%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={kpiRulesForm.minScoreThreshold}
                      onChange={(e) =>
                        setKpiRulesForm((prev) => ({
                          ...prev,
                          minScoreThreshold: Number(e.target.value || 0),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border-light bg-card text-xs font-semibold text-text-primary tabular-nums"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Max Incentive Cap (₹)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={kpiRulesForm.maxIncentiveCap}
                      onChange={(e) =>
                        setKpiRulesForm((prev) => ({
                          ...prev,
                          maxIncentiveCap: Number(e.target.value || 0),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border-light bg-card text-xs font-semibold text-text-primary tabular-nums"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Max % of Payable Salary Cap (optional)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      placeholder="No % cap"
                      value={kpiRulesForm.maxPercentOfPayableSalary ?? ""}
                      onChange={(e) =>
                        setKpiRulesForm((prev) => ({
                          ...prev,
                          maxPercentOfPayableSalary:
                            e.target.value === "" ? null : Number(e.target.value),
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border-light bg-card text-xs font-semibold text-text-primary tabular-nums"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="inline-flex items-center gap-2 text-[11px] font-semibold text-text-primary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={kpiRulesForm.prorateByAttendance}
                        onChange={(e) =>
                          setKpiRulesForm((prev) => ({
                            ...prev,
                            prorateByAttendance: e.target.checked,
                          }))
                        }
                        className="rounded border-border-light"
                      />
                      <span>Prorate bonus by payable / scheduled days (clamped 0–100%)</span>
                    </label>
                  </div>

                  {kpiRulesForm.mode === "fixed_bonus" && (
                    <div>
                      <label className="block text-[11px] font-bold text-text-secondary mb-1">
                        Fixed Bonus Amount (₹)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={kpiRulesForm.fixedBonusAmount}
                        onChange={(e) =>
                          setKpiRulesForm((prev) => ({
                            ...prev,
                            fixedBonusAmount: Number(e.target.value || 0),
                          }))
                        }
                        className="w-full px-3 py-2 rounded-xl border border-border-light bg-card text-xs font-semibold text-text-primary tabular-nums"
                      />
                    </div>
                  )}

                  {kpiRulesForm.mode === "percent_of_salary" && (
                    <div>
                      <label className="block text-[11px] font-bold text-text-secondary mb-1">
                        Bonus % of Monthly Salary
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step="0.5"
                        value={kpiRulesForm.percentOfMonthlySalary}
                        onChange={(e) =>
                          setKpiRulesForm((prev) => ({
                            ...prev,
                            percentOfMonthlySalary: Number(e.target.value || 0),
                          }))
                        }
                        className="w-full px-3 py-2 rounded-xl border border-border-light bg-card text-xs font-semibold text-text-primary tabular-nums"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] font-bold text-text-secondary mb-1">
                      Incomplete / Missing KPI Data
                    </label>
                    <select
                      value={kpiRulesForm.incompleteKpiHandling}
                      onChange={(e) =>
                        setKpiRulesForm((prev) => ({
                          ...prev,
                          incompleteKpiHandling: e.target.value as "flag_for_review" | "skip_incentive",
                        }))
                      }
                      className="w-full px-3 py-2 rounded-xl border border-border-light bg-card text-xs font-semibold text-text-primary"
                    >
                      <option value="flag_for_review">Flag for HR Review (Block Approval)</option>
                      <option value="skip_incentive">Skip Incentive (₹0 Bonus)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <span className="block text-[11px] font-bold text-text-secondary mb-1">
                    Eligible Employment Categories
                  </span>
                  <div className="flex flex-wrap gap-3">
                    {[
                      { id: "full_time", label: "Full Time" },
                      { id: "part_time", label: "Part Time" },
                      { id: "intern", label: "Intern" },
                    ].map((cat) => {
                      const checked = kpiRulesForm.eligibleCategories.includes(cat.id);
                      return (
                        <label
                          key={cat.id}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-primary cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setKpiRulesForm((prev) => {
                                const next = e.target.checked
                                  ? Array.from(new Set([...prev.eligibleCategories, cat.id]))
                                  : prev.eligibleCategories.filter((c) => c !== cat.id);
                                return { ...prev, eligibleCategories: next };
                              })
                            }
                            className="rounded border-border-light cursor-pointer"
                          />
                          <span>{cat.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {kpiRulesForm.mode === "slab_bonus" && (
                  <div className="p-3 rounded-xl bg-card-subtle/60 border border-border-light space-y-2">
                    <span className="block text-[11px] font-bold text-text-secondary">
                      Score Slabs (Highest Matching Score Wins)
                    </span>
                    {kpiRulesForm.slabs.map((slab, idx) => (
                      <div key={idx} className="grid grid-cols-2 gap-2 items-center">
                        <label className="flex items-center gap-1.5 text-[11px] text-text-secondary">
                          <span>Min Score %</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={slab.minScore}
                            onChange={(e) =>
                              setKpiRulesForm((prev) => {
                                const next = [...prev.slabs];
                                next[idx] = { ...next[idx], minScore: Number(e.target.value || 0) };
                                return { ...prev, slabs: next };
                              })
                            }
                            className="w-20 px-2 py-1 rounded-lg border border-border-light bg-card text-xs font-semibold text-text-primary tabular-nums"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-[11px] text-text-secondary">
                          <span>Bonus ₹</span>
                          <input
                            type="number"
                            min={0}
                            value={slab.bonusAmount}
                            onChange={(e) =>
                              setKpiRulesForm((prev) => {
                                const next = [...prev.slabs];
                                next[idx] = { ...next[idx], bonusAmount: Number(e.target.value || 0) };
                                return { ...prev, slabs: next };
                              })
                            }
                            className="w-24 px-2 py-1 rounded-lg border border-border-light bg-card text-xs font-semibold text-text-primary tabular-nums"
                          />
                        </label>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-border-light">
              <button
                type="button"
                onClick={() => setKpiRulesModalOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-border-light text-xs font-bold text-text-secondary hover:bg-card-subtle cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={kpiRulesSaving}
                className="px-4 py-2 rounded-xl bg-brand-purple text-white text-xs font-bold hover:opacity-90 disabled:opacity-60 cursor-pointer"
              >
                {kpiRulesSaving ? "Saving..." : "Save KPI Bonus Rules"}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* KPI Incentive Override Modal */}
      <Modal
        open={kpiOverrideModalOpen}
        onOpenChange={setKpiOverrideModalOpen}
        title={`Override KPI Incentive — ${employee.fullName}`}
        description="HR/Admin additive KPI bonus override. Negative incentives are not allowed and base pay remains protected."
        className="max-w-md"
      >
        <form onSubmit={handleSaveKpiOverride} className="space-y-3 text-xs">
          <div>
            <label className="block text-[11px] font-bold text-text-secondary mb-1">
              Override Bonus Amount (₹)
            </label>
            <input
              type="number"
              min={0}
              required
              value={kpiOverrideAmountInput}
              onChange={(e) => setKpiOverrideAmountInput(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-border-light bg-card text-xs font-semibold text-text-primary tabular-nums"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-text-secondary mb-1">
              Audit Reason (min 5 characters)
            </label>
            <textarea
              required
              rows={3}
              value={kpiOverrideReasonInput}
              onChange={(e) => setKpiOverrideReasonInput(e.target.value)}
              placeholder="Explain why the KPI incentive is being overridden..."
              className="w-full px-3 py-2 rounded-xl border border-border-light bg-card text-xs text-text-primary"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-border-light">
            <button
              type="button"
              onClick={() => setKpiOverrideModalOpen(false)}
              className="px-3.5 py-2 rounded-xl border border-border-light text-xs font-bold text-text-secondary hover:bg-card-subtle cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyAction === "kpi_override"}
              className="px-4 py-2 rounded-xl bg-brand-purple text-white text-xs font-bold hover:opacity-90 disabled:opacity-60 cursor-pointer"
            >
              {busyAction === "kpi_override" ? "Applying..." : "Apply Override"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

