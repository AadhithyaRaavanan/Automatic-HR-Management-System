"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowRight,
  Award,
  Ban,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Info,
  RefreshCw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Wallet,
  X,
} from "lucide-react";
import { cn, sanitizeCsvCell } from "@/lib/utils";
import {
  computeNoticeEndDate,
  formatDdMmYyyy,
  type RetentionEmployeeSummary,
  type RetentionLifecycleStatus,
  type RetentionSkipReason,
} from "@/features/payroll/engine/retention-credits";

interface RetentionCreditsTabProps {
  organizationId: string | null;
  userRole: string;
  selectedMonthKey: string;
  sessionLoaded?: boolean;
  onVisibilityResolved?: (visible: boolean) => void;
}

interface RetentionOverviewSummary {
  accruedThisMonth: number;
  onHoldTotal: number;
  forfeitedTotal: number;
  totalAccruedOrg: number;
  eligibleEmployeesCount: number;
  readyForPayoutCount: number;
  readyForPayoutEmployees: Array<{
    employeeId: string;
    fullName: string;
    heldBalance: number;
  }>;
}

interface RetentionMonthStatus {
  monthKey: string;
  approvedCount: number;
  totalEligible: number;
  unapprovedCount: number;
}

interface SyncResultState {
  payrollMonth: string;
  syncedAtLabel: string;
  syncedCount: number;
  newlyAccruedCount: number;
  excludedInternsCount: number;
  excludedTestAccountsCount: number;
  synced: Array<{
    employeeId: string;
    fullName: string;
    creditAmount: number;
    basisAmount: number;
    runVersion: number;
    alreadySynced: boolean;
  }>;
  skipped: Array<{
    employeeId: string;
    fullName: string;
    reason: RetentionSkipReason;
  }>;
}

type ConfirmModalState =
  | {
      kind: "kt";
      employee: RetentionEmployeeSummary;
      nextKtCompleted: boolean;
      notes: string;
    }
  | {
      kind: "forfeit";
      employee: RetentionEmployeeSummary;
      reason: string;
    }
  | {
      kind: "adjust";
      employee: RetentionEmployeeSummary;
      amount: string;
      reason: string;
    };

const LIFECYCLE_BADGE: Record<
  RetentionLifecycleStatus,
  { label: string; className: string }
> = {
  ACCRUING: {
    label: "Accruing",
    className: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
  },
  ELIGIBLE: {
    label: "Eligible",
    className: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/20",
  },
  APPROVED_FOR_RELEASE: {
    label: "Ready for Payout",
    className:
      "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  },
  PAID: {
    label: "Paid",
    className: "bg-lime-500/20 text-emerald-800 dark:text-lime-300 border-emerald-500/30",
  },
  FORFEITED: {
    label: "Forfeited",
    className: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20",
  },
};

const SKIP_REASON_LABELS: Record<RetentionSkipReason, string> = {
  intern: "Intern (excluded)",
  test_account: "Test / synthetic account",
  payroll_not_approved: "Payroll not approved",
  missing_salary: "Missing salary profile",
  zero_payable: "Zero payable salary",
};

const ENTRY_TYPE_BADGE: Record<string, string> = {
  ACCRUAL: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  REVERSAL: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
  RELEASE: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
  FORFEIT: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20",
  ADJUSTMENT: "bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/20",
};

function formatInr(amount: number): string {
  return `₹${Math.round(Number(amount || 0)).toLocaleString("en-IN")}`;
}

function formatMonthLabel(monthKey: string): string {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) return monthKey;
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function parseDdMmYyyyToIso(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const match = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(trimmed);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function DdMmYyyyDateInput({
  ariaLabel,
  valueIso,
  disabled,
  saving,
  onCommitIso,
}: {
  ariaLabel: string;
  valueIso: string | null | undefined;
  disabled?: boolean;
  saving?: boolean;
  onCommitIso: (nextIso: string | null) => void;
}) {
  const formattedProp = valueIso ? formatDdMmYyyy(valueIso) : "";
  const [draft, setDraft] = React.useState<string>(formattedProp);
  const [validationError, setValidationError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setDraft(valueIso ? formatDdMmYyyy(valueIso) : "");
    setValidationError(null);
  }, [valueIso]);

  const parsedDraftIso = React.useMemo(() => {
    const trimmed = draft.trim();
    if (!trimmed) return "";
    return parseDdMmYyyyToIso(trimmed);
  }, [draft]);

  const isDirty = draft.trim() !== formattedProp;

  const commit = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setValidationError(null);
      if (valueIso) {
        onCommitIso(null);
      }
      return;
    }
    const iso = parseDdMmYyyyToIso(trimmed);
    if (!iso) {
      const msg = "Use dd/mm/yyyy (e.g. 15/12/2026)";
      setValidationError(msg);
      toast.error(msg);
      return;
    }
    setValidationError(null);
    if (iso !== (valueIso || "")) {
      onCommitIso(iso);
    }
  };

  return (
    <div className="inline-flex flex-col gap-0.5">
      <div
        className={cn(
          "inline-flex items-center gap-1 rounded border bg-white dark:bg-zinc-950 px-1.5 py-0.5 transition",
          validationError
            ? "border-rose-500 ring-1 ring-rose-500/40"
            : "border-zinc-300 dark:border-zinc-700 focus-within:border-zinc-900 focus-within:ring-1 focus-within:ring-zinc-900 dark:focus-within:border-lime-400 dark:focus-within:ring-lime-400",
          disabled && "opacity-60"
        )}
      >
        <Calendar className="h-3 w-3 shrink-0 text-zinc-400" />
        <input
          type="text"
          inputMode="numeric"
          aria-label={ariaLabel}
          title="Enter date as dd/mm/yyyy and press Enter or click Save"
          placeholder="dd/mm/yyyy"
          maxLength={10}
          value={draft}
          disabled={disabled}
          onChange={(e) => {
            setDraft(e.target.value);
            if (validationError) setValidationError(null);
          }}
          onBlur={() => {
            if (isDirty) commit();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape") {
              setDraft(formattedProp);
              setValidationError(null);
            }
          }}
          className="w-[5.25rem] bg-transparent py-0.5 text-[11px] text-zinc-900 dark:text-zinc-100 tabular-nums focus:outline-none"
        />
        {isDirty && parsedDraftIso && !disabled && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={commit}
            className="rounded bg-zinc-900 dark:bg-lime-400 px-1.5 py-0.5 text-[10px] font-medium text-white dark:text-zinc-950 hover:opacity-90"
          >
            Save
          </button>
        )}
        {!isDirty && valueIso && !disabled && (
          <button
            type="button"
            aria-label={`Clear ${ariaLabel}`}
            title="Clear date"
            onClick={() => onCommitIso(null)}
            className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
      {saving && (
        <span className="text-[10px] text-zinc-500">Saving...</span>
      )}
      {validationError && (
        <span role="alert" className="text-[10px] text-rose-600 dark:text-rose-400">
          {validationError}
        </span>
      )}
    </div>
  );
}

function PolicyDisclaimerBanner() {
  return (
    <div
      role="note"
      className="flex items-start gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/5 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200"
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <span>
        <strong>Policy note:</strong> Retention credit terms, 2-month notice &amp; KT
        forfeiture/release wording, founder/management eligibility, and tax treatment should be
        confirmed with HR/leadership and legal counsel.
      </span>
    </div>
  );
}

export function RetentionCreditsTab({
  organizationId,
  userRole,
  selectedMonthKey,
  sessionLoaded = true,
  onVisibilityResolved,
}: RetentionCreditsTabProps) {
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [syncing, setSyncing] = React.useState(false);
  const [savingEmpId, setSavingEmpId] = React.useState<string | null>(null);
  const [syncMonth, setSyncMonth] = React.useState<string>(selectedMonthKey || "2026-12");
  const [isAdmin, setIsAdmin] = React.useState<boolean>(userRole === "admin");
  const [isIntern, setIsIntern] = React.useState<boolean>(false);
  const [employees, setEmployees] = React.useState<RetentionEmployeeSummary[]>([]);
  const [summary, setSummary] = React.useState<RetentionOverviewSummary>({
    accruedThisMonth: 0,
    onHoldTotal: 0,
    forfeitedTotal: 0,
    totalAccruedOrg: 0,
    eligibleEmployeesCount: 0,
    readyForPayoutCount: 0,
    readyForPayoutEmployees: [],
  });
  const [monthStatus, setMonthStatus] = React.useState<RetentionMonthStatus | null>(null);
  const [lastSyncResult, setLastSyncResult] = React.useState<SyncResultState | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [statusFilter, setStatusFilter] = React.useState<string>(() => {
    if (typeof window !== "undefined") {
      return new URLSearchParams(window.location.search).get("retention_status") || "ALL";
    }
    return "ALL";
  });
  const [departmentFilter, setDepartmentFilter] = React.useState<string>(() => {
    if (typeof window !== "undefined") {
      return new URLSearchParams(window.location.search).get("retention_dept") || "ALL";
    }
    return "ALL";
  });
  const [expandedRows, setExpandedRows] = React.useState<Record<string, boolean>>({});
  const [payoutTarget, setPayoutTarget] = React.useState<RetentionEmployeeSummary | null>(null);
  const [payoutReference, setPayoutReference] = React.useState<string>("");
  const [releaseReason, setReleaseReason] = React.useState<string>("");
  const [confirmModal, setConfirmModal] = React.useState<ConfirmModalState | null>(null);

  React.useEffect(() => {
    if (selectedMonthKey && /^\d{4}-\d{2}$/.test(selectedMonthKey)) {
      setSyncMonth(selectedMonthKey);
    }
  }, [selectedMonthKey]);

  const loadData = React.useCallback(
    async (monthOverride?: string, opts?: { silent?: boolean }) => {
      const targetMonth = monthOverride || syncMonth;
      if (!opts?.silent) {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const res = await fetch(
          `/api/payroll/retention-credits?month=${encodeURIComponent(targetMonth)}&_t=${Date.now()}`,
          { cache: "no-store" }
        );
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json?.error || "Failed to load retention credits");
        }
        setIsAdmin(Boolean(json.isAdmin));
        setIsIntern(Boolean(json.isIntern));
        setEmployees(Array.isArray(json.employees) ? json.employees : []);
        setSummary(
          json.summary ?? {
            accruedThisMonth: 0,
            onHoldTotal: 0,
            forfeitedTotal: 0,
            totalAccruedOrg: 0,
            eligibleEmployeesCount: 0,
            readyForPayoutCount: 0,
            readyForPayoutEmployees: [],
          }
        );
        if (json.lookupError) {
          setLoadError(String(json.lookupError));
          onVisibilityResolved?.(false);
          return;
        }
        setMonthStatus(json.monthStatus ?? null);
        onVisibilityResolved?.(!json.isIntern);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "Failed to load retention credits");
      } finally {
        if (!opts?.silent) {
          setLoading(false);
        }
      }
    },
    [onVisibilityResolved, syncMonth]
  );

  React.useEffect(() => {
    if (!sessionLoaded) return;
    void loadData(syncMonth);
  }, [loadData, organizationId, sessionLoaded, syncMonth]);

  const handleSyncMonth = async () => {
    if (!/^\d{4}-\d{2}$/.test(syncMonth)) {
      toast.error("Enter a valid month in YYYY-MM format");
      return;
    }
    setSyncing(true);
    setActionError(null);
    try {
      const res = await fetch("/api/payroll/retention-credits/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payrollMonth: syncMonth }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          `Sync failed (${res.status}): ${json?.error || res.statusText || "Failed to sync month"}`
        );
      }

      const nowLabel = new Date().toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      const syncState: SyncResultState = {
        payrollMonth: json.payrollMonth ?? syncMonth,
        syncedAtLabel: `${formatDdMmYyyy(new Date().toISOString())} ${nowLabel}`,
        syncedCount: Number(json.syncedCount ?? 0),
        newlyAccruedCount: Number(json.newlyAccruedCount ?? 0),
        excludedInternsCount: Number(json.excludedInternsCount ?? 0),
        excludedTestAccountsCount: Number(json.excludedTestAccountsCount ?? 0),
        synced: Array.isArray(json.synced) ? json.synced : [],
        skipped: Array.isArray(json.skipped) ? json.skipped : [],
      };
      setLastSyncResult(syncState);

      if (syncState.newlyAccruedCount > 0) {
        toast.success(
          `Accrued retention credits for ${syncState.newlyAccruedCount} employee(s) in ${syncState.payrollMonth}`
        );
      } else if (syncState.syncedCount > 0) {
        toast.info(
          `All ${syncState.syncedCount} eligible employee(s) already synced for ${syncState.payrollMonth} (0 new accruals).`
        );
      } else {
        toast.warning(
          `0 credits accrued for ${syncState.payrollMonth}. ${syncState.skipped.length} employee(s) skipped.`
        );
      }

      if (json?.overview && Array.isArray(json.overview.employees)) {
        setEmployees(json.overview.employees);
        if (json.overview.summary) setSummary(json.overview.summary);
        if (json.overview.monthStatus !== undefined) setMonthStatus(json.overview.monthStatus);
      } else {
        await loadData(syncMonth, { silent: true });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Sync failed";
      setActionError(msg);
      toast.error(msg);
    } finally {
      setSyncing(false);
    }
  };

  const patchEmployeeAccount = async (
    employeeId: string,
    payload: Record<string, unknown>,
    successMsg: string
  ): Promise<boolean> => {
    setSavingEmpId(employeeId);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/payroll/retention-credits/${employeeId}?month=${encodeURIComponent(syncMonth)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify(payload),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          `Update failed (${res.status}): ${json?.error || res.statusText || "Request failed"}`
        );
      }

      if (json?.overview && Array.isArray(json.overview.employees)) {
        setEmployees(json.overview.employees);
        if (json.overview.summary) setSummary(json.overview.summary);
        if (json.overview.monthStatus !== undefined) setMonthStatus(json.overview.monthStatus);
      } else if (json?.account) {
        setEmployees((prev) =>
          prev.map((emp) => {
            if (emp.employeeId !== employeeId) return emp;
            const updatedAcc = {
              ...emp.account,
              ...json.account,
              notice_end_date:
                json.account.notice_end_date ??
                computeNoticeEndDate(
                  json.account.notice_start_date,
                  json.account.notice_period_months || 2
                ),
            };
            return {
              ...emp,
              account: updatedAcc,
            };
          })
        );
        await loadData(syncMonth, { silent: true });
      } else {
        await loadData(syncMonth, { silent: true });
      }

      toast.success(successMsg);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Update failed";
      setActionError(msg);
      toast.error(msg);
      return false;
    } finally {
      setSavingEmpId(null);
    }
  };

  const handleReleasePayout = async () => {
    if (!payoutTarget) return;
    if (!payoutTarget.releaseCheck.allowed) {
      toast.error(payoutTarget.releaseCheck.reasons[0] || "Release conditions are not met");
      return;
    }
    const ref = payoutReference.trim();
    if (!ref || ref.length < 5) {
      toast.error("Please enter a valid bank UTR / payout reference (min 5 chars)");
      return;
    }
    const reasonText = releaseReason.trim();
    if (reasonText.length < 3) {
      toast.error("Please enter a release reason for the audit log");
      return;
    }
    const ok = await patchEmployeeAccount(
      payoutTarget.employeeId,
      {
        status: "PAID",
        payout_reference: ref,
        reason: reasonText,
      },
      `Retention credit payout released for ${payoutTarget.fullName}`
    );
    if (ok) {
      setPayoutTarget(null);
      setPayoutReference("");
      setReleaseReason("");
    }
  };

  const handleConfirmModalSubmit = async () => {
    if (!confirmModal) return;
    const emp = confirmModal.employee;
    if (confirmModal.kind === "kt") {
      const ok = await patchEmployeeAccount(
        emp.employeeId,
        {
          kt_completed: confirmModal.nextKtCompleted,
          kt_notes: confirmModal.notes.trim() || null,
        },
        confirmModal.nextKtCompleted
          ? `KT marked completed for ${emp.fullName}`
          : `KT reverted to pending for ${emp.fullName}`
      );
      if (ok) setConfirmModal(null);
      return;
    }
    if (confirmModal.kind === "forfeit") {
      if (confirmModal.reason.trim().length < 3) {
        toast.error("A reason (min 3 characters) is required to forfeit retention credits");
        return;
      }
      const ok = await patchEmployeeAccount(
        emp.employeeId,
        {
          status: "FORFEITED",
          reason: confirmModal.reason.trim(),
        },
        `Retention credits forfeited for ${emp.fullName}`
      );
      if (ok) setConfirmModal(null);
      return;
    }
    if (confirmModal.kind === "adjust") {
      const numericAmount = Number(confirmModal.amount);
      if (!Number.isFinite(numericAmount) || numericAmount === 0) {
        toast.error("Enter a non-zero adjustment amount");
        return;
      }
      if (confirmModal.reason.trim().length < 3) {
        toast.error("A reason (min 3 characters) is required for manual adjustments");
        return;
      }
      const ok = await patchEmployeeAccount(
        emp.employeeId,
        {
          adjustment_amount: Math.round(numericAmount),
          reason: confirmModal.reason.trim(),
        },
        `Manual adjustment recorded for ${emp.fullName}`
      );
      if (ok) setConfirmModal(null);
    }
  };

  const departments = React.useMemo(() => {
    const set = new Set<string>();
    for (const emp of employees) {
      if (emp.department) set.add(emp.department);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [employees]);

  const syncFiltersToUrl = React.useCallback((nextStatus: string, nextDept: string) => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (nextStatus && nextStatus !== "ALL") {
      url.searchParams.set("retention_status", nextStatus);
    } else {
      url.searchParams.delete("retention_status");
    }
    if (nextDept && nextDept !== "ALL") {
      url.searchParams.set("retention_dept", nextDept);
    } else {
      url.searchParams.delete("retention_dept");
    }
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  const handleStatusFilterChange = (nextStatus: string) => {
    setStatusFilter(nextStatus);
    syncFiltersToUrl(nextStatus, departmentFilter);
  };

  const handleDepartmentFilterChange = (nextDept: string) => {
    setDepartmentFilter(nextDept);
    syncFiltersToUrl(statusFilter, nextDept);
  };

  const filteredEmployees = React.useMemo(() => {
    return employees.filter((emp) => {
      if (statusFilter === "KT_PENDING") {
        if (emp.account.kt_completed) return false;
      } else if (statusFilter === "KT_COMPLETED") {
        if (!emp.account.kt_completed) return false;
      } else if (statusFilter !== "ALL" && emp.lifecycleStatus !== statusFilter) {
        return false;
      }
      if (
        departmentFilter !== "ALL" &&
        (emp.department ?? "").trim().toLowerCase() !== departmentFilter.trim().toLowerCase()
      ) {
        return false;
      }
      return true;
    });
  }, [employees, statusFilter, departmentFilter]);

  const handleExportCsv = () => {
    const headers = [
      "Employee",
      "Department",
      "Status",
      "Total Accrued (INR)",
      "Held Balance (INR)",
      "Forfeited (INR)",
      "Released (INR)",
      "Notice Start (dd/mm/yyyy)",
      "Notice End (+2m dd/mm/yyyy)",
      "KT Completed",
      "Relieving Date (dd/mm/yyyy)",
      "Payout Ref",
    ];
    const rows = filteredEmployees.map((emp) => {
      const noticeEnd =
        emp.account.notice_end_date ??
        computeNoticeEndDate(
          emp.account.notice_start_date,
          emp.account.notice_period_months || 2
        );
      return [
        emp.fullName,
        emp.department ?? "",
        LIFECYCLE_BADGE[emp.lifecycleStatus]?.label ?? emp.lifecycleStatus,
        emp.totalAccrued,
        emp.heldBalance,
        emp.forfeitedAmount,
        emp.releasedAmount,
        formatDdMmYyyy(emp.account.notice_start_date),
        formatDdMmYyyy(noticeEnd),
        emp.account.kt_completed ? "Yes" : "No",
        formatDdMmYyyy(emp.account.relieving_date),
        emp.account.payout_reference ?? "",
      ]
        .map((cell) => sanitizeCsvCell(cell))
        .join(",");
    });

    const csvContent = [headers.map((h) => sanitizeCsvCell(h)).join(","), ...rows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `retention-credits-${syncMonth}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success(`Exported ${filteredEmployees.length} row(s) to CSV`);
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-8 text-center text-sm text-zinc-500">
        Loading retention credits...
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-6 text-sm text-rose-700 dark:text-rose-300">
        <div className="font-medium">Unable to load Retention Credits</div>
        <div className="mt-1 text-xs opacity-80">{loadError}</div>
      </div>
    );
  }

  if (isIntern) {
    return (
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 text-sm text-zinc-600 dark:text-zinc-400">
        Retention credits are not applicable for intern accounts.
      </div>
    );
  }

  // Employee self-service read-only view
  if (!isAdmin) {
    const self = employees[0] ?? null;
    const noticeEnd = self
      ? self.account.notice_end_date ??
        computeNoticeEndDate(
          self.account.notice_start_date,
          self.account.notice_period_months || 2
        )
      : null;

    return (
      <div className="space-y-4">
        <PolicyDisclaimerBanner />

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                My Retention Credits
              </h2>
              <p className="text-xs text-zinc-500">
                10% of approved monthly payable salary (after LOP), held separately and released
                after 2 months&apos; notice and KT sign-off.
              </p>
            </div>
            {self && (
              <span
                className={cn(
                  "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
                  LIFECYCLE_BADGE[self.lifecycleStatus]?.className
                )}
              >
                {LIFECYCLE_BADGE[self.lifecycleStatus]?.label ?? self.lifecycleStatus}
              </span>
            )}
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 p-3.5">
              <div className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">
                Held Balance
              </div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                {formatInr(self?.heldBalance ?? 0)}
              </div>
            </div>
            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 p-3.5">
              <div className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">
                Total Accrued
              </div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                {formatInr(self?.totalAccrued ?? 0)}
              </div>
            </div>
            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 p-3.5">
              <div className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">
                Notice Window
              </div>
              <div className="mt-1 text-xs font-medium text-zinc-900 dark:text-zinc-100">
                {self?.account.notice_start_date
                  ? `${formatDdMmYyyy(self.account.notice_start_date)} → ${formatDdMmYyyy(
                      noticeEnd
                    )}`
                  : "Not in notice"}
              </div>
            </div>
            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 p-3.5">
              <div className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">
                KT &amp; Payout Status
              </div>
              <div className="mt-1 text-xs font-medium text-zinc-800 dark:text-zinc-200">
                {self?.account.kt_completed ? "KT Verified" : "KT Pending"}
                {self?.account.payout_reference ? ` · Ref: ${self.account.payout_reference}` : ""}
              </div>
            </div>
          </div>

          <div className="mt-5">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Append-Only Ledger History
            </h3>
            {!self || self.ledger.length === 0 ? (
              <div className="rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800 p-4 text-xs text-zinc-500">
                No retention credit ledger entries recorded yet. Credits (10% of approved monthly
                payable salary after LOP) appear here once payroll is approved and synced.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">Date</th>
                      <th className="px-3 py-2 font-medium">Month</th>
                      <th className="px-3 py-2 font-medium">Entry Type</th>
                      <th className="px-3 py-2 font-medium text-right">Payable Basis</th>
                      <th className="px-3 py-2 font-medium text-right">Amount</th>
                      <th className="px-3 py-2 font-medium">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {self.ledger.map((row) => (
                      <tr key={row.id}>
                        <td className="px-3 py-2 tabular-nums text-zinc-600 dark:text-zinc-400">
                          {formatDdMmYyyy(row.created_at)}
                        </td>
                        <td className="px-3 py-2 font-medium">{row.payroll_month}</td>
                        <td className="px-3 py-2">
                          <span
                            className={cn(
                              "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-medium",
                              ENTRY_TYPE_BADGE[row.entry_type] ?? ""
                            )}
                          >
                            {row.entry_type}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {row.basis_amount > 0 ? formatInr(row.basis_amount) : "—"}
                        </td>
                        <td
                          className={cn(
                            "px-3 py-2 text-right font-semibold tabular-nums",
                            row.amount >= 0
                              ? "text-emerald-700 dark:text-emerald-400"
                              : "text-rose-700 dark:text-rose-400"
                          )}
                        >
                          {row.amount >= 0 ? `+${formatInr(row.amount)}` : formatInr(row.amount)}
                        </td>
                        <td className="px-3 py-2 text-zinc-500">{row.reason || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const skippedByReason = (lastSyncResult?.skipped ?? []).reduce<
    Record<string, Array<{ employeeId: string; fullName: string }>>
  >((acc, item) => {
    const key = item.reason;
    if (!acc[key]) acc[key] = [];
    acc[key].push({ employeeId: item.employeeId, fullName: item.fullName });
    return acc;
  }, {});

  const showUnapprovedCallout =
    summary.accruedThisMonth === 0 &&
    monthStatus &&
    monthStatus.unapprovedCount > 0 &&
    monthStatus.approvedCount === 0;

  // Admin management view
  return (
    <div className="space-y-4">
      <PolicyDisclaimerBanner />

      {showUnapprovedCallout && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/30 bg-sky-500/5 px-4 py-3 text-xs text-sky-900 dark:text-sky-200"
        >
          <div className="flex items-center gap-2">
            <Info className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
            <span>
              No approved <strong>{formatMonthLabel(syncMonth)}</strong> payroll yet for{" "}
              <strong>{monthStatus.unapprovedCount}</strong>{" "}
              {monthStatus.unapprovedCount === 1 ? "employee" : "employees"}. Retention credits
              accrue only after payroll runs are approved.
            </span>
          </div>
          <Link
            href={`/payroll?tab=runs&month=${encodeURIComponent(syncMonth)}`}
            className="inline-flex items-center gap-1 rounded-lg border border-sky-500/30 bg-white dark:bg-zinc-900 px-3 py-1.5 font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-zinc-800"
          >
            Go to Period Calculation &amp; Apply
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>Accrued This Month ({syncMonth})</span>
            <Award className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {formatInr(summary.accruedThisMonth)}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            Approved payroll runs only · 10% after LOP
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>On Hold</span>
            <Wallet className="h-4 w-4 text-sky-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {formatInr(summary.onHoldTotal)}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {summary.eligibleEmployeesCount} eligible active employee(s)
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>Forfeited</span>
            <Ban className="h-4 w-4 text-rose-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {formatInr(summary.forfeitedTotal)}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            Forfeited due to policy / incomplete KT
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>Ready for Payout</span>
            <Clock className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-1.5 text-2xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {summary.readyForPayoutCount}
          </div>
          <div
            className="mt-1 text-[11px] text-zinc-500 truncate"
            title={summary.readyForPayoutEmployees.map((e) => e.fullName).join(", ")}
          >
            {summary.readyForPayoutEmployees.length > 0
              ? summary.readyForPayoutEmployees
                  .map((e) => `${e.fullName} (${formatInr(e.heldBalance)})`)
                  .join(", ")
              : "KT + 2m notice + relieving required"}
          </div>
        </div>
      </div>

      {/* Sync Toolbar + Filters + Export */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
            Sync Month
          </label>
          <input
            type="month"
            aria-label="Sync Month"
            value={syncMonth}
            onChange={(e) => setSyncMonth(e.target.value)}
            className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={handleSyncMonth}
            disabled={syncing}
            title={
              syncing
                ? "Sync in progress..."
                : monthStatus && monthStatus.approvedCount === 0
                ? `No approved payroll run for ${syncMonth} yet — syncing will report skipped employees`
                : `Sync approved payroll runs for ${syncMonth}`
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 dark:bg-lime-400 px-3 py-1.5 text-xs font-medium text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-50"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", syncing && "animate-spin")} />
            {syncing ? "Syncing..." : "Sync Month"}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 text-xs text-zinc-500">
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => handleStatusFilterChange(e.target.value)}
              className="cursor-pointer rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1 text-xs text-zinc-900 dark:text-zinc-100"
            >
              <option value="ALL">All statuses</option>
              <option value="KT_PENDING">KT Pending</option>
              <option value="KT_COMPLETED">KT Done</option>
              <option value="ACCRUING">Accruing</option>
              <option value="ELIGIBLE">Eligible</option>
              <option value="APPROVED_FOR_RELEASE">Ready for Payout</option>
              <option value="PAID">Paid</option>
              <option value="FORFEITED">Forfeited</option>
            </select>

            <select
              aria-label="Filter by department"
              value={departmentFilter}
              onChange={(e) => handleDepartmentFilterChange(e.target.value)}
              className="cursor-pointer rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2 py-1 text-xs text-zinc-900 dark:text-zinc-100"
            >
              <option value="ALL">All departments</option>
              {departments.map((dept) => (
                <option key={dept} value={dept}>
                  {dept}
                </option>
              ))}
            </select>

            {(statusFilter !== "ALL" || departmentFilter !== "ALL") && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter("ALL");
                  setDepartmentFilter("ALL");
                  syncFiltersToUrl("ALL", "ALL");
                }}
                className="rounded-md px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Clear filters
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Action Error Banner */}
      {actionError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-800 dark:text-rose-200"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-[11px] font-medium hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Structured Sync Report Banner */}
      {lastSyncResult && (
        <div
          aria-live="polite"
          className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-900/80 p-3.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-zinc-900 dark:text-zinc-100">
              Sync Report for {lastSyncResult.payrollMonth}:{" "}
              <span className="text-emerald-700 dark:text-emerald-400">
                {lastSyncResult.syncedCount} synced ({lastSyncResult.newlyAccruedCount} new)
              </span>
              {" · "}
              <span className="text-amber-700 dark:text-amber-400">
                {lastSyncResult.skipped.length} skipped
              </span>
              <span className="ml-2 font-normal text-zinc-500">
                Last synced at {lastSyncResult.syncedAtLabel}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setLastSyncResult(null)}
              className="text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
            >
              Dismiss
            </button>
          </div>

          {lastSyncResult.synced.length > 0 && (
            <div className="mt-1.5 text-[11px] text-emerald-700 dark:text-emerald-400">
              Synced:{" "}
              {lastSyncResult.synced
                .map((s) => `${s.fullName} (${formatInr(s.creditAmount)})`)
                .join(", ")}
            </div>
          )}

          {lastSyncResult.skipped.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {Object.entries(skippedByReason).map(([reason, items]) => (
                <div
                  key={reason}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1 text-[11px]"
                >
                  <span className="font-medium text-zinc-800 dark:text-zinc-200">
                    {SKIP_REASON_LABELS[reason as RetentionSkipReason] ?? reason}:
                  </span>{" "}
                  <span className="text-zinc-500">
                    {items.map((i) => i.fullName).join(", ")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Employee Retention Table */}
      <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-500">
            <tr>
              <th className="px-3 py-2.5 font-medium">Employee</th>
              <th className="px-3 py-2.5 font-medium text-right">Held Balance</th>
              <th className="px-3 py-2.5 font-medium">Status</th>
              <th
                className="px-3 py-2.5 font-medium"
                title="2-month notice rule: Notice End Date is automatically calculated as +2 months from Notice Start (dd/mm/yyyy)."
              >
                Notice Start / End (+2m)
              </th>
              <th className="px-3 py-2.5 font-medium">KT Sign-off</th>
              <th className="px-3 py-2.5 font-medium">Relieving Date</th>
              <th
                className="px-3 py-2.5 font-medium text-right"
                title="Release Payout requires positive held balance, KT completed, 2-month notice satisfied, relieving date reached, and bank UTR verification."
              >
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {filteredEmployees.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-zinc-500">
                  No employees match the current filters.
                </td>
              </tr>
            ) : (
              filteredEmployees.map((emp) => {
                const isExpanded = Boolean(expandedRows[emp.employeeId]);
                const badge =
                  LIFECYCLE_BADGE[emp.lifecycleStatus] ?? LIFECYCLE_BADGE.ACCRUING;
                const isSaving = savingEmpId === emp.employeeId;
                const computedNoticeEnd =
                  emp.account.notice_end_date ??
                  computeNoticeEndDate(
                    emp.account.notice_start_date,
                    emp.account.notice_period_months || 2
                  );

                return (
                  <React.Fragment key={emp.employeeId}>
                    <tr className="hover:bg-zinc-50/70 dark:hover:bg-zinc-950/40">
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRows((prev) => ({
                                ...prev,
                                [emp.employeeId]: !prev[emp.employeeId],
                              }))
                            }
                            aria-label={`Toggle ledger for ${emp.fullName}`}
                            className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <div>
                            <div className="font-medium text-zinc-900 dark:text-zinc-100">
                              {emp.fullName}
                            </div>
                            <div className="text-[11px] text-zinc-500">
                              {emp.designation || emp.department || "Employee"}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-right tabular-nums">
                        <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                          {formatInr(emp.heldBalance)}
                        </div>
                        {emp.forfeitedAmount > 0 && (
                          <div className="text-[10px] text-rose-600">
                            Forfeited {formatInr(emp.forfeitedAmount)}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5">
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                            badge.className
                          )}
                        >
                          {badge.label}
                        </span>
                        {emp.account.payout_reference && (
                          <div className="mt-1 text-[10px] text-zinc-500">
                            UTR: {emp.account.payout_reference}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5">
                        <DdMmYyyyDateInput
                          ariaLabel={`Notice start date for ${emp.fullName}`}
                          valueIso={emp.account.notice_start_date}
                          disabled={isSaving || emp.lifecycleStatus === "PAID"}
                          saving={isSaving}
                          onCommitIso={(nextIso) =>
                            patchEmployeeAccount(
                              emp.employeeId,
                              { notice_start_date: nextIso },
                              `Updated notice start date for ${emp.fullName}`
                            )
                          }
                        />
                        {computedNoticeEnd && (
                          <div className="mt-0.5 text-[10px] text-zinc-500">
                            Notice End: {formatDdMmYyyy(computedNoticeEnd)}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          disabled={isSaving || emp.lifecycleStatus === "PAID"}
                          title={
                            emp.lifecycleStatus === "PAID"
                              ? "Locked: retention payout has already been released"
                              : emp.account.kt_completed
                              ? "Click to revert Knowledge Transfer (KT) status"
                              : "Click to confirm Knowledge Transfer (KT) sign-off"
                          }
                          onClick={() =>
                            setConfirmModal({
                              kind: "kt",
                              employee: emp,
                              nextKtCompleted: !emp.account.kt_completed,
                              notes: emp.account.kt_notes ?? "",
                            })
                          }
                          className={cn(
                            "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition",
                            emp.account.kt_completed
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                              : "border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                          )}
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          {emp.account.kt_completed ? "KT Done" : "Pending KT"}
                        </button>
                        {emp.account.kt_verified_at && (
                          <div className="mt-0.5 text-[10px] text-zinc-500">
                            {formatDdMmYyyy(emp.account.kt_verified_at)}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2.5">
                        <DdMmYyyyDateInput
                          ariaLabel={`Relieving date for ${emp.fullName}`}
                          valueIso={emp.account.relieving_date}
                          disabled={isSaving || emp.lifecycleStatus === "PAID"}
                          saving={isSaving}
                          onCommitIso={(nextIso) =>
                            patchEmployeeAccount(
                              emp.employeeId,
                              { relieving_date: nextIso },
                              `Updated relieving date for ${emp.fullName}`
                            )
                          }
                        />
                      </td>

                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={isSaving || emp.lifecycleStatus === "PAID"}
                            title={
                              emp.releaseCheck.allowed
                                ? "Release retention payout via normal payout UTR verification"
                                : emp.releaseCheck.reasons.join(" · ")
                            }
                            onClick={() => {
                              if (!emp.releaseCheck.allowed) {
                                toast.error(emp.releaseCheck.reasons[0] || "Release blocked");
                                return;
                              }
                              setPayoutTarget(emp);
                              setPayoutReference(emp.account.payout_reference ?? "");
                              setReleaseReason("");
                            }}
                            className={cn(
                              "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium",
                              emp.releaseCheck.allowed
                                ? "bg-emerald-600 text-white hover:bg-emerald-700"
                                : "border border-zinc-300 dark:border-zinc-700 text-zinc-400 cursor-not-allowed"
                            )}
                          >
                            <Send className="h-3 w-3" />
                            {emp.lifecycleStatus === "PAID" ? "Paid" : "Release Payout"}
                          </button>

                          {emp.lifecycleStatus !== "PAID" &&
                            emp.lifecycleStatus !== "FORFEITED" && (
                              <>
                                <button
                                  type="button"
                                  disabled={isSaving}
                                  title="Record a manual retention credit adjustment (reason required)"
                                  onClick={() =>
                                    setConfirmModal({
                                      kind: "adjust",
                                      employee: emp,
                                      amount: "",
                                      reason: "",
                                    })
                                  }
                                  className="rounded-md border border-zinc-300 dark:border-zinc-700 px-2 py-1 text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                                >
                                  Adjust
                                </button>
                                <button
                                  type="button"
                                  disabled={isSaving || emp.heldBalance <= 0}
                                  title={
                                    emp.heldBalance <= 0
                                      ? "Disabled: ₹0 held balance to forfeit"
                                      : "Forfeit held retention credits (reason required)"
                                  }
                                  onClick={() =>
                                    setConfirmModal({
                                      kind: "forfeit",
                                      employee: emp,
                                      reason: "",
                                    })
                                  }
                                  className="rounded-md border border-rose-500/30 px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-500/10 disabled:opacity-40 disabled:cursor-not-allowed"
                                >
                                  Forfeit
                                </button>
                              </>
                            )}
                        </div>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr className="bg-zinc-50/70 dark:bg-zinc-950/60">
                        <td colSpan={7} className="px-6 py-3">
                          <div className="mb-2 flex items-center justify-between">
                            <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                              Append-Only Ledger ({emp.ledger.length} entries)
                            </div>
                            <div className="text-[11px] text-zinc-500">
                              Total Accrued {formatInr(emp.totalAccrued)} · Released{" "}
                              {formatInr(emp.releasedAmount)} · Forfeited{" "}
                              {formatInr(emp.forfeitedAmount)} · Held{" "}
                              {formatInr(emp.heldBalance)}
                            </div>
                          </div>
                          {emp.ledger.length === 0 ? (
                            <div className="text-xs text-zinc-500">No ledger entries yet.</div>
                          ) : (
                            <table className="w-full text-left text-[11px]">
                              <thead className="text-zinc-500">
                                <tr>
                                  <th className="py-1 pr-3 font-medium">Date</th>
                                  <th className="py-1 pr-3 font-medium">Month</th>
                                  <th className="py-1 pr-3 font-medium">Type</th>
                                  <th className="py-1 pr-3 font-medium text-right">Basis</th>
                                  <th className="py-1 pr-3 font-medium text-right">Rate</th>
                                  <th className="py-1 pr-3 font-medium text-right">Amount</th>
                                  <th className="py-1 pr-3 font-medium">Run</th>
                                  <th className="py-1 font-medium">Reason</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
                                {emp.ledger.map((row) => (
                                  <tr key={row.id}>
                                    <td className="py-1.5 pr-3 tabular-nums text-zinc-500">
                                      {formatDdMmYyyy(row.created_at)}
                                    </td>
                                    <td className="py-1.5 pr-3 font-medium">{row.payroll_month}</td>
                                    <td className="py-1.5 pr-3">
                                      <span
                                        className={cn(
                                          "inline-flex rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                                          ENTRY_TYPE_BADGE[row.entry_type] ?? ""
                                        )}
                                      >
                                        {row.entry_type}
                                      </span>
                                    </td>
                                    <td className="py-1.5 pr-3 text-right tabular-nums">
                                      {row.basis_amount > 0 ? formatInr(row.basis_amount) : "—"}
                                    </td>
                                    <td className="py-1.5 pr-3 text-right tabular-nums">
                                      {row.rate > 0 ? `${row.rate}%` : "—"}
                                    </td>
                                    <td
                                      className={cn(
                                        "py-1.5 pr-3 text-right font-semibold tabular-nums",
                                        row.amount >= 0
                                          ? "text-emerald-700 dark:text-emerald-400"
                                          : "text-rose-700 dark:text-rose-400"
                                      )}
                                    >
                                      {row.amount >= 0
                                        ? `+${formatInr(row.amount)}`
                                        : formatInr(row.amount)}
                                    </td>
                                    <td className="py-1.5 pr-3 text-zinc-500">
                                      v{row.run_version}
                                    </td>
                                    <td className="py-1.5 text-zinc-500">{row.reason || "—"}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Payout UTR & Reason Modal */}
      {payoutTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 shadow-xl">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Release Retention Payout — {payoutTarget.fullName}
              </h3>
            </div>
            <p className="mt-1 text-xs text-zinc-500">
              Routes{" "}
              <strong className="text-zinc-800 dark:text-zinc-200">
                {formatInr(payoutTarget.heldBalance)}
              </strong>{" "}
              through the normal payout flow with UTR verification and an append-only{" "}
              <code className="text-[11px]">RELEASE</code> audit entry.
            </p>
            <div className="mt-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-[11px] text-zinc-600 dark:text-zinc-400">
              KT: {payoutTarget.account.kt_completed ? "Verified" : "Pending"} · Notice End:{" "}
              {formatDdMmYyyy(
                payoutTarget.account.notice_end_date ??
                  computeNoticeEndDate(
                    payoutTarget.account.notice_start_date,
                    payoutTarget.account.notice_period_months || 2
                  )
              )}{" "}
              · Relieving: {formatDdMmYyyy(payoutTarget.account.relieving_date)}
            </div>
            <div className="mt-3 space-y-2.5">
              <div>
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Bank UTR / Payout Reference (required)
                </label>
                <input
                  type="text"
                  value={payoutReference}
                  onChange={(e) => setPayoutReference(e.target.value)}
                  placeholder="e.g. UTR-HDFC-20261215-001"
                  className="mt-1 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Release Reason / Approval Note (required)
                </label>
                <input
                  type="text"
                  value={releaseReason}
                  onChange={(e) => setReleaseReason(e.target.value)}
                  placeholder="e.g. 2-month notice & KT verified by HR"
                  className="mt-1 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPayoutTarget(null)}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleReleasePayout}
                disabled={savingEmpId === payoutTarget.employeeId}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                Confirm Release &amp; Mark Paid
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal (KT / Forfeit / Adjustment) */}
      {confirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 shadow-xl">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {confirmModal.kind === "kt" &&
                  `${confirmModal.nextKtCompleted ? "Confirm KT Completion" : "Revert KT Status"} — ${confirmModal.employee.fullName}`}
                {confirmModal.kind === "forfeit" &&
                  `Forfeit Retention Credits — ${confirmModal.employee.fullName}`}
                {confirmModal.kind === "adjust" &&
                  `Manual Ledger Adjustment — ${confirmModal.employee.fullName}`}
              </h3>
            </div>

            {confirmModal.kind === "kt" && (
              <div className="mt-3 space-y-2">
                <p className="text-xs text-zinc-500">
                  This action records your admin identity and timestamp in the audit log.
                </p>
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  KT Handover Notes (optional)
                </label>
                <input
                  type="text"
                  value={confirmModal.notes}
                  onChange={(e) =>
                    setConfirmModal({ ...confirmModal, notes: e.target.value })
                  }
                  placeholder="Handover signed off by reporting manager"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
              </div>
            )}

            {confirmModal.kind === "forfeit" && (
              <div className="mt-3 space-y-2">
                <p className="text-xs text-zinc-500">
                  Forfeiting{" "}
                  <strong>{formatInr(confirmModal.employee.heldBalance)}</strong> appends an
                  immutable <code className="text-[11px]">FORFEIT</code> entry and zeroes the
                  held balance.
                </p>
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Forfeiture Reason (required)
                </label>
                <input
                  type="text"
                  value={confirmModal.reason}
                  onChange={(e) =>
                    setConfirmModal({ ...confirmModal, reason: e.target.value })
                  }
                  placeholder="e.g. Left without completing 2-month notice / KT"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
              </div>
            )}

            {confirmModal.kind === "adjust" && (
              <div className="mt-3 space-y-2">
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Adjustment Amount (₹, positive or negative)
                </label>
                <input
                  type="number"
                  value={confirmModal.amount}
                  onChange={(e) =>
                    setConfirmModal({ ...confirmModal, amount: e.target.value })
                  }
                  placeholder="e.g. 500 or -500"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
                <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Adjustment Reason (required)
                </label>
                <input
                  type="text"
                  value={confirmModal.reason}
                  onChange={(e) =>
                    setConfirmModal({ ...confirmModal, reason: e.target.value })
                  }
                  placeholder="e.g. Manual reconciliation correction"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 py-2 text-xs"
                />
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmModal(null)}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmModalSubmit}
                disabled={savingEmpId === confirmModal.employee.employeeId}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50",
                  confirmModal.kind === "forfeit"
                    ? "bg-rose-600 hover:bg-rose-700"
                    : "bg-zinc-900 dark:bg-lime-400 dark:text-zinc-950"
                )}
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
