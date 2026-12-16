"use client";

import * as React from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { cn, sanitizeCsvCell } from "@/lib/utils";
import type { LeaveRequest } from "../types";
import {
  CanonicalLedgerEventType,
  LeaveLedgerOperationGroup,
  RawLedgerInputRow,
  extractUnpaidLeaveUsage,
  formatShortDateRange,
  groupOperations,
  normalizeLeaveCategoryCode,
  normalizeLedgerRecordsForView,
  sanitizeLedgerReasonText,
  summarizeLedgerByType,
} from "../leave-ledger";

type CategoryFilter = "ALL" | "CL" | "SL" | "EL" | "UNPAID";

export interface AuditableBalanceLedgerProps {
  title?: string;
  subtitle?: string;
  entries: RawLedgerInputRow[];
  requests?: LeaveRequest[];
  employees?: Array<{ id: string; full_name: string; email?: string | null }>;
  employeeId?: string | null;
  showEmployeeColumn?: boolean;
  defaultExpanded?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  isSpinning?: boolean;
  refreshButtonAriaLabel?: string;
  collapsedCountSuffix?: "entry" | "Entry";
  panelId?: string;
  onSelectRequest?: (requestId: string) => void;
  variant?: "section" | "card";
  className?: string;
}

const TYPE_CHIP_CLASSES: Record<string, string> = {
  CL: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
  SL: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
  EL: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  UNPAID: "bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20",
};

const EVENT_BADGE: Record<
  CanonicalLedgerEventType | "updated",
  { label: string; className: string }
> = {
  credit: {
    label: "Credit",
    className: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
  },
  debit: {
    label: "Debit",
    className: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20",
  },
  reversal: {
    label: "Reversal",
    className: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/20",
  },
  adjustment: {
    label: "Adjustment",
    className: "bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/20",
  },
  updated: {
    label: "Updated",
    className: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
  },
};

function formatDaysDelta(delta: number): string {
  const n = Number(Number(delta || 0).toFixed(2));
  if (n > 0) return `+${n}d`;
  if (n < 0) return `${n}d`;
  return "0d";
}

function formatMonthHeading(isoDate?: string | null): string {
  const iso = String(isoDate || "").slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(iso)) return "Earlier Activity";
  const [y, m] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, 1));
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(dt);
}

function getMonthKey(isoDate?: string | null): string {
  const iso = String(isoDate || "").slice(0, 7);
  return /^\d{4}-\d{2}$/.test(iso) ? iso : "0000-00";
}

function formatShortRef(id?: string | null): string {
  if (!id) return "—";
  const cleaned = String(id).trim();
  if (!cleaned) return "—";
  return `#${cleaned.slice(0, 6)}`;
}

function resolveEmployeeDisplayName(
  empId: string,
  employees: Array<{ id: string; full_name: string }>,
  requests: LeaveRequest[]
): string {
  const fromEmp = employees.find((e) => e.id === empId)?.full_name;
  if (fromEmp) return fromEmp;
  const fromReq = requests.find((r) => r.employee_id === empId)?.employees?.full_name;
  if (fromReq) return fromReq;
  if (empId.startsWith("emp-")) return "Active User";
  return empId.slice(0, 8);
}

export function AuditableBalanceLedger({
  title = "Auditable Balance Ledger",
  subtitle = "Immutable credits, adjustments, approved deductions & reversals",
  entries,
  requests = [],
  employees = [],
  employeeId = null,
  showEmployeeColumn = false,
  defaultExpanded = false,
  expanded: controlledExpanded,
  onExpandedChange,
  onRefresh,
  isRefreshing = false,
  isSpinning = false,
  refreshButtonAriaLabel = "Refresh auditable balance ledger",
  collapsedCountSuffix = "entry",
  panelId = "auditable-balance-ledger-body",
  onSelectRequest,
  variant = "section",
  className,
}: AuditableBalanceLedgerProps) {
  const [internalExpanded, setInternalExpanded] = React.useState(defaultExpanded);
  const isExpanded = controlledExpanded !== undefined ? controlledExpanded : internalExpanded;
  const setIsExpanded = React.useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === "function" ? next(isExpanded) : next;
      if (controlledExpanded === undefined) {
        setInternalExpanded(resolved);
      }
      onExpandedChange?.(resolved);
    },
    [controlledExpanded, isExpanded, onExpandedChange]
  );

  const normalizedPaid = React.useMemo(
    () => normalizeLedgerRecordsForView(entries),
    [entries]
  );

  const unpaidSummary = React.useMemo(
    () => extractUnpaidLeaveUsage(requests, employeeId),
    [requests, employeeId]
  );

  const currentYear = new Date().getFullYear();
  const availableYears = React.useMemo(() => {
    const years = new Set<number>([currentYear]);
    for (const e of normalizedPaid) {
      const y = Number(String(e.effectiveDate || e.recordedAt).slice(0, 4));
      if (y >= 2000 && y <= 2100) years.add(y);
    }
    for (const u of unpaidSummary.entries) {
      const y = Number(String(u.fromDate || u.createdAt).slice(0, 4));
      if (y >= 2000 && y <= 2100) years.add(y);
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [normalizedPaid, unpaidSummary.entries, currentYear]);

  const [categoryFilter, setCategoryFilter] = React.useState<CategoryFilter>("ALL");
  const [selectedYear, setSelectedYear] = React.useState<number | "all">(currentYear);
  const [employeeFilter, setEmployeeFilter] = React.useState<string>("all");
  const [showReversals, setShowReversals] = React.useState(false);
  const [expandedGroupIds, setExpandedGroupIds] = React.useState<Record<string, boolean>>({});
  const [visibleLimit, setVisibleLimit] = React.useState(20);

  const effectiveEmployeeFilter = employeeId || (employeeFilter !== "all" ? employeeFilter : null);

  const employeeListOptions = React.useMemo(() => {
    if (!showEmployeeColumn) return [];
    const seen = new Map<string, string>();
    for (const e of normalizedPaid) {
      if (e.employeeId && !seen.has(e.employeeId)) {
        seen.set(e.employeeId, resolveEmployeeDisplayName(e.employeeId, employees, requests));
      }
    }
    for (const u of unpaidSummary.entries) {
      if (u.employeeId && !seen.has(u.employeeId)) {
        seen.set(u.employeeId, resolveEmployeeDisplayName(u.employeeId, employees, requests));
      }
    }
    return Array.from(seen.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [showEmployeeColumn, normalizedPaid, unpaidSummary.entries, employees, requests]);

  const yearAndEmployeePaidEntries = React.useMemo(() => {
    return normalizedPaid.filter((e) => {
      if (effectiveEmployeeFilter && e.employeeId !== effectiveEmployeeFilter) return false;
      if (selectedYear !== "all") {
        const y = Number(String(e.effectiveDate || e.recordedAt).slice(0, 4));
        if (y && y !== selectedYear) return false;
      }
      return true;
    });
  }, [normalizedPaid, effectiveEmployeeFilter, selectedYear]);

  const statementSummaries = React.useMemo(
    () =>
      summarizeLedgerByType(yearAndEmployeePaidEntries, {
        employeeId: effectiveEmployeeFilter || undefined,
        year: "all",
      }),
    [yearAndEmployeePaidEntries, effectiveEmployeeFilter]
  );

  const categoryCounts = React.useMemo(() => {
    const counts = { ALL: 0, CL: 0, SL: 0, EL: 0, UNPAID: 0 };
    for (const e of yearAndEmployeePaidEntries) {
      counts.ALL += 1;
      const cat = normalizeLeaveCategoryCode(e.leaveType || e.leaveTypeCode);
      if (cat === "CL") counts.CL += 1;
      else if (cat === "SL") counts.SL += 1;
      else if (cat === "EL") counts.EL += 1;
    }
    for (const u of unpaidSummary.entries) {
      if (effectiveEmployeeFilter && u.employeeId !== effectiveEmployeeFilter) continue;
      if (selectedYear !== "all") {
        const y = Number(String(u.fromDate || u.createdAt).slice(0, 4));
        if (y && y !== selectedYear) continue;
      }
      counts.UNPAID += 1;
    }
    return counts;
  }, [yearAndEmployeePaidEntries, unpaidSummary.entries, effectiveEmployeeFilter, selectedYear]);

  const filteredPaidEntries = React.useMemo(() => {
    if (categoryFilter === "UNPAID") return [];
    if (categoryFilter === "ALL") return yearAndEmployeePaidEntries;
    return yearAndEmployeePaidEntries.filter(
      (e) => normalizeLeaveCategoryCode(e.leaveType || e.leaveTypeCode) === categoryFilter
    );
  }, [yearAndEmployeePaidEntries, categoryFilter]);

  const groupedPaidOperations = React.useMemo(
    () => groupOperations(filteredPaidEntries),
    [filteredPaidEntries]
  );

  const hiddenZeroNetCount = React.useMemo(
    () => groupedPaidOperations.filter((g) => g.isReversedZeroNet).length,
    [groupedPaidOperations]
  );

  const visibleGroups = React.useMemo(() => {
    if (showReversals) return groupedPaidOperations;
    return groupedPaidOperations.filter((g) => !g.isReversedZeroNet);
  }, [groupedPaidOperations, showReversals]);

  const pagedGroups = React.useMemo(
    () => visibleGroups.slice(0, visibleLimit),
    [visibleGroups, visibleLimit]
  );

  const filteredUnpaidUsage = React.useMemo(() => {
    const filtered = unpaidSummary.entries.filter((u) => {
      if (effectiveEmployeeFilter && u.employeeId !== effectiveEmployeeFilter) return false;
      if (selectedYear !== "all") {
        const y = Number(String(u.fromDate || u.createdAt).slice(0, 4));
        if (y && y !== selectedYear) return false;
      }
      return true;
    });
    return {
      entries: filtered,
      approvedDays: Number(
        filtered
          .filter((e) => e.status === "approved")
          .reduce((s, e) => s + Number(e.days || 0), 0)
          .toFixed(2)
      ),
      pendingDays: Number(
        filtered
          .filter((e) => e.status === "pending")
          .reduce((s, e) => s + Number(e.days || 0), 0)
          .toFixed(2)
      ),
      cancelledDays: Number(
        filtered
          .filter((e) => e.status === "cancelled")
          .reduce((s, e) => s + Number(e.days || 0), 0)
          .toFixed(2)
      ),
    };
  }, [unpaidSummary.entries, effectiveEmployeeFilter, selectedYear]);

  // Group displayed paid operations by month header (`YYYY-MM`) while preserving order
  const monthBuckets = React.useMemo(() => {
    const buckets: Array<{
      monthKey: string;
      monthLabel: string;
      groups: LeaveLedgerOperationGroup[];
    }> = [];
    for (const g of pagedGroups) {
      const mKey = getMonthKey(g.effectiveDate || g.recordedAt);
      const lastBucket = buckets[buckets.length - 1];
      if (!lastBucket || lastBucket.monthKey !== mKey) {
        buckets.push({
          monthKey: mKey,
          monthLabel: formatMonthHeading(g.effectiveDate || g.recordedAt),
          groups: [g],
        });
      } else {
        lastBucket.groups.push(g);
      }
    }
    return buckets;
  }, [pagedGroups]);

  const totalCount = normalizedPaid.length;
  const countLabel =
    collapsedCountSuffix === "Entry"
      ? `${totalCount} ${totalCount === 1 ? "Entry" : "Entries"}`
      : `${totalCount} ${totalCount === 1 ? "entry" : "entries"}`;

  const toggleGroupExpand = (groupId: string) => {
    setExpandedGroupIds((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const handleExportCsv = () => {
    if (categoryFilter === "UNPAID") {
      const headers = showEmployeeColumn
        ? ["Leave Date", "Employee", "Type", "Status", "Days", "Day Part", "Reason", "Request Ref"]
        : ["Leave Date", "Type", "Status", "Days", "Day Part", "Reason", "Request Ref"];
      const rows = filteredUnpaidUsage.entries.map((u) => {
        const base = [
          formatShortDateRange(u.fromDate, u.toDate) || u.fromDate,
          ...(showEmployeeColumn
            ? [resolveEmployeeDisplayName(u.employeeId, employees, requests)]
            : []),
          "UNPAID",
          u.status,
          `${u.days}d`,
          u.dayPart,
          sanitizeLedgerReasonText(u.reason) || u.reason,
          formatShortRef(u.requestId),
        ];
        return base.map(sanitizeCsvCell).join(",");
      });
      const csv = [headers.map(sanitizeCsvCell).join(","), ...rows].join("\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `unpaid-leave-usage-${selectedYear}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    const headers = showEmployeeColumn
      ? [
          "Leave Date",
          "Posted Date",
          "Employee",
          "Type",
          "Event",
          "Days (+/-)",
          "Balance After",
          "Summary",
          "Request Ref",
        ]
      : [
          "Leave Date",
          "Posted Date",
          "Type",
          "Event",
          "Days (+/-)",
          "Balance After",
          "Summary",
          "Request Ref",
        ];

    const rows = visibleGroups.map((g) => {
      const isEditGroup = g.steps.some((s) => s.canonicalType === "debit") && g.hasReversals && g.netDelta !== 0;
      const eventName = isEditGroup
        ? "Updated"
        : EVENT_BADGE[g.canonicalType]?.label || g.canonicalType;
      const rowValues = [
        formatShortDateRange(g.fromDate || g.effectiveDate, g.toDate) || g.effectiveDate,
        g.postedDate,
        ...(showEmployeeColumn
          ? [resolveEmployeeDisplayName(g.employeeId, employees, requests)]
          : []),
        g.leaveType,
        eventName,
        formatDaysDelta(g.netDelta),
        `${g.balanceAfter}d`,
        g.summaryLabel,
        formatShortRef(g.leaveRequestId),
      ];
      return rowValues.map(sanitizeCsvCell).join(",");
    });

    const csv = [headers.map(sanitizeCsvCell).join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `leave-balance-ledger-${selectedYear}-${categoryFilter.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const activeStatementCategories: Array<"CL" | "SL" | "EL"> =
    categoryFilter === "CL" || categoryFilter === "SL" || categoryFilter === "EL"
      ? [categoryFilter]
      : ["CL", "SL", "EL"];

  const headerContent = (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2",
        variant === "section"
          ? "border-b border-border-light/60 pb-2.5"
          : cn("p-4", isExpanded && "border-b border-border-light/60")
      )}
    >
      <div className="flex items-center gap-2 min-w-0">
        {onRefresh && (
          <button
            type="button"
            disabled={isRefreshing}
            aria-busy={isSpinning}
            onClick={onRefresh}
            className="relative z-10 inline-flex items-center justify-center shrink-0 p-1.5 -ml-1.5 rounded-lg bg-card/60 border border-border-light/80 text-text-secondary hover:text-text-primary hover:bg-card-subtle transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            title={isSpinning ? "Refreshing ledger..." : "Refresh ledger & balances"}
            aria-label={refreshButtonAriaLabel}
          >
            <RefreshCw
              className={cn(
                "w-3.5 h-3.5 text-text-secondary transition-transform",
                isSpinning && "animate-spin text-text-primary"
              )}
            />
          </button>
        )}
        <div className="min-w-0">
          {variant === "section" ? (
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-text-primary">{title}</h2>
              {!isExpanded && (
                <span className="text-[11px] font-medium text-text-tertiary px-2 py-0.5 rounded-full bg-card-subtle border border-border-light/60">
                  {countLabel}
                </span>
              )}
            </div>
          ) : (
            <div>
              <h3 className="text-xs font-extrabold text-text-primary">{title}</h3>
              <p className="text-[11px] text-text-tertiary">{subtitle}</p>
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        {variant === "section" ? (
          <span className="text-[11px] text-text-tertiary hidden sm:inline">{subtitle}</span>
        ) : (
          <span className="text-xs text-text-tertiary font-medium">{countLabel}</span>
        )}
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-controls={panelId}
          onClick={() => setIsExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-card/60 border border-border-light/80 text-[11px] font-medium text-text-secondary hover:text-text-primary hover:bg-card-subtle transition-colors cursor-pointer"
        >
          {isExpanded ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              Collapse
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              Expand
            </>
          )}
        </button>
      </div>
    </div>
  );

  const bodyContent = isExpanded ? (
    <div
      id={panelId}
      className={cn(
        "space-y-3",
        variant === "section"
          ? "bg-card border border-border-light rounded-2xl overflow-hidden shadow-sm p-4"
          : "p-4"
      )}
    >
      {/* Controls Bar: Type Filter Chips, Year Selector, Employee Filter, Reversals Toggle & CSV Export */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border-light/60">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter ledger by leave type">
          {(
            [
              { id: "ALL", label: "All", count: categoryCounts.ALL },
              { id: "CL", label: "CL", count: categoryCounts.CL },
              { id: "SL", label: "SL", count: categoryCounts.SL },
              { id: "EL", label: "EL", count: categoryCounts.EL },
              { id: "UNPAID", label: "Unpaid", count: categoryCounts.UNPAID },
            ] as const
          ).map((chip) => {
            const active = categoryFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setCategoryFilter(chip.id);
                  setVisibleLimit(20);
                }}
                className={cn(
                  "px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer inline-flex items-center gap-1 border",
                  active
                    ? "bg-text-primary text-background border-text-primary shadow-xs"
                    : "bg-card-subtle text-text-secondary border-border-light/70 hover:text-text-primary"
                )}
              >
                <span>{chip.label}</span>
                <span
                  className={cn(
                    "text-[10px] px-1.5 py-0.2 rounded-full",
                    active ? "bg-background/20 text-background" : "bg-card text-text-tertiary"
                  )}
                >
                  {chip.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showEmployeeColumn && employeeListOptions.length > 1 && (
            <select
              aria-label="Filter ledger by employee"
              value={employeeFilter}
              onChange={(e) => {
                setEmployeeFilter(e.target.value);
                setVisibleLimit(20);
              }}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-card-subtle border border-border-light text-text-primary focus:outline-none focus:ring-1 focus:ring-brand-purple"
            >
              <option value="all">All employees</option>
              {employeeListOptions.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.name}
                </option>
              ))}
            </select>
          )}

          <select
            aria-label="Leave year filter"
            value={selectedYear === "all" ? "all" : String(selectedYear)}
            onChange={(e) => {
              const val = e.target.value;
              setSelectedYear(val === "all" ? "all" : Number(val));
              setVisibleLimit(20);
            }}
            className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-card-subtle border border-border-light text-text-primary focus:outline-none focus:ring-1 focus:ring-brand-purple"
          >
            {availableYears.map((yr) => (
              <option key={yr} value={String(yr)}>
                {yr}
              </option>
            ))}
            <option value="all">All years</option>
          </select>

          {categoryFilter !== "UNPAID" && (
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-card-subtle border border-border-light/70 text-[11px] font-medium text-text-secondary cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showReversals}
                onChange={(e) => setShowReversals(e.target.checked)}
                className="rounded border-border-light accent-brand-purple cursor-pointer"
              />
              <span>
                Show reversals
                {hiddenZeroNetCount > 0 ? ` (${hiddenZeroNetCount})` : ""}
              </span>
            </label>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={
              categoryFilter === "UNPAID"
                ? filteredUnpaidUsage.entries.length === 0
                : visibleGroups.length === 0
            }
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-card-subtle border border-border-light text-[11px] font-semibold text-text-secondary hover:text-text-primary transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Download className="w-3 h-3" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Per-Type Statement Summary Cards (Never mix CL/SL/EL balances) */}
      {categoryFilter !== "UNPAID" ? (
        <div
          className={cn(
            "grid gap-2",
            activeStatementCategories.length === 1 ? "grid-cols-1" : "grid-cols-1 md:grid-cols-3"
          )}
        >
          {activeStatementCategories.map((cat) => {
            const st = statementSummaries[cat];
            return (
              <div
                key={cat}
                className="rounded-xl border border-border-light/70 bg-card-subtle/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
              >
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "px-2 py-0.5 rounded-md font-bold border text-[10px]",
                      TYPE_CHIP_CLASSES[cat] || TYPE_CHIP_CLASSES.UNPAID
                    )}
                  >
                    {cat}
                  </span>
                  <span className="font-semibold text-text-secondary">
                    Closing: <strong className="text-text-primary font-mono">{st.closing}d</strong>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 text-text-tertiary font-mono text-[10px]">
                  <span>Open {st.opening}d</span>
                  <span className="text-emerald-600 dark:text-emerald-400">+{st.credits}d cr</span>
                  {st.adjustments !== 0 && (
                    <span className="text-violet-600 dark:text-violet-400">
                      {st.adjustments > 0 ? `+${st.adjustments}d` : `${st.adjustments}d`} adj
                    </span>
                  )}
                  <span className="text-rose-600 dark:text-rose-400">-{st.used}d used</span>
                  {st.reversed > 0 && (
                    <span className="text-indigo-600 dark:text-indigo-400">
                      +{st.reversed}d rev
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl border border-border-light/70 bg-card-subtle/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div>
            <span className="font-bold text-text-primary">Unpaid Leave Usage</span>
            <span className="ml-2 text-[11px] text-text-tertiary">
              Tracked separately — does not credit or deduct from paid CL / SL / EL balances.
            </span>
          </div>
          <div className="flex items-center gap-3 text-[11px] font-mono">
            <span className="text-text-primary font-semibold">
              Approved: {filteredUnpaidUsage.approvedDays}d
            </span>
            <span className="text-amber-600 dark:text-amber-400">
              Pending: {filteredUnpaidUsage.pendingDays}d
            </span>
            <span className="text-text-tertiary">
              Cancelled: {filteredUnpaidUsage.cancelledDays}d
            </span>
          </div>
        </div>
      )}

      {/* Table Content */}
      {categoryFilter === "UNPAID" ? (
        filteredUnpaidUsage.entries.length === 0 ? (
          <div className="p-5 text-xs text-text-tertiary text-center">
            No unpaid leave requests recorded for this selection.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[420px] rounded-xl border border-border-light/60">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-card-subtle border-b border-border-light/70">
                <tr className="text-[10px] font-bold uppercase text-text-tertiary tracking-wider">
                  <th className="py-2.5 px-3">Leave Date</th>
                  {showEmployeeColumn && <th className="py-2.5 px-3">Employee</th>}
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3 text-right">Days</th>
                  <th className="py-2.5 px-3">Reason</th>
                  <th className="py-2.5 px-3 text-right">Request Link</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-light/40">
                {filteredUnpaidUsage.entries.map((item) => (
                  <tr key={item.requestId} className="hover:bg-card-subtle/40">
                    <td className="py-2.5 px-3 font-medium text-text-primary whitespace-nowrap">
                      {formatShortDateRange(item.fromDate, item.toDate) || item.fromDate}
                    </td>
                    {showEmployeeColumn && (
                      <td className="py-2.5 px-3 font-semibold text-text-primary">
                        {resolveEmployeeDisplayName(item.employeeId, employees, requests)}
                      </td>
                    )}
                    <td className="py-2.5 px-3">
                      <span
                        className={cn(
                          "px-2 py-0.5 rounded-md font-bold border text-[10px]",
                          TYPE_CHIP_CLASSES.UNPAID
                        )}
                      >
                        UNPAID
                      </span>
                    </td>
                    <td className="py-2.5 px-3 capitalize text-text-secondary">{item.status}</td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-text-primary">
                      {item.days}d
                    </td>
                    <td className="py-2.5 px-3 text-text-secondary max-w-xs truncate">
                      {item.reason}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {onSelectRequest ? (
                        <button
                          type="button"
                          onClick={() => onSelectRequest(item.requestId)}
                          className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-brand-purple hover:underline cursor-pointer"
                        >
                          <span>{formatShortRef(item.requestId)}</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      ) : (
                        <span className="font-mono text-[11px] text-text-tertiary">
                          {formatShortRef(item.requestId)}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : visibleGroups.length === 0 ? (
        <div className="p-5 text-xs text-text-tertiary text-center">
          No paid leave ledger movements match the active filter.
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="overflow-x-auto max-h-[460px] rounded-xl border border-border-light/60">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-card-subtle border-b border-border-light/70">
                <tr className="text-[10px] font-bold uppercase text-text-tertiary tracking-wider">
                  <th className="py-2.5 px-3">Leave Date</th>
                  {showEmployeeColumn && <th className="py-2.5 px-3">Employee</th>}
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Event</th>
                  <th className="py-2.5 px-3 text-right">Days (+/-)</th>
                  <th className="py-2.5 px-3 text-right">Balance After</th>
                  <th className="py-2.5 px-3 text-right">Request Link</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-light/40">
                {monthBuckets.map((bucket) => (
                  <React.Fragment key={bucket.monthKey}>
                    <tr className="bg-card-subtle/80">
                      <td
                        colSpan={showEmployeeColumn ? 7 : 6}
                        className="py-1.5 px-3 text-[10px] font-extrabold uppercase tracking-wider text-text-tertiary"
                      >
                        {bucket.monthLabel}
                      </td>
                    </tr>
                    {bucket.groups.map((group) => {
                      const isGroupExpanded = Boolean(expandedGroupIds[group.groupId]);
                      const isEditGroup =
                        group.steps.some((s) => s.canonicalType === "debit") &&
                        group.hasReversals &&
                        group.netDelta !== 0;
                      const badge = isEditGroup
                        ? EVENT_BADGE.updated
                        : EVENT_BADGE[group.canonicalType] || EVENT_BADGE.adjustment;
                      const dateLabel =
                        formatShortDateRange(
                          group.fromDate || group.effectiveDate,
                          group.toDate
                        ) || group.effectiveDate;

                      return (
                        <React.Fragment key={group.groupId}>
                          <tr
                            className={cn(
                              "hover:bg-card-subtle/40 transition-colors",
                              group.isReversedZeroNet && "opacity-75"
                            )}
                          >
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <div className="font-medium text-text-primary">{dateLabel}</div>
                              {group.postedDate &&
                                group.postedDate !== (group.fromDate || group.effectiveDate) && (
                                  <div className="text-[10px] font-mono text-text-tertiary">
                                    Posted {group.postedDate}
                                  </div>
                                )}
                            </td>
                            {showEmployeeColumn && (
                              <td className="py-2.5 px-3 font-semibold text-text-primary whitespace-nowrap">
                                {resolveEmployeeDisplayName(group.employeeId, employees, requests)}
                              </td>
                            )}
                            <td className="py-2.5 px-3">
                              <span
                                className={cn(
                                  "px-2 py-0.5 rounded-md font-bold border text-[10px]",
                                  TYPE_CHIP_CLASSES[group.leaveType] || TYPE_CHIP_CLASSES.UNPAID
                                )}
                              >
                                {group.leaveType}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 max-w-md">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={cn(
                                    "px-2 py-0.5 rounded-md font-bold border text-[10px]",
                                    badge.className
                                  )}
                                >
                                  {badge.label}
                                </span>
                                <span className="font-medium text-text-primary truncate">
                                  {group.summaryLabel}
                                </span>
                                {group.isMultiStep && (
                                  <button
                                    type="button"
                                    aria-expanded={isGroupExpanded}
                                    onClick={() => toggleGroupExpand(group.groupId)}
                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-card-subtle border border-border-light text-[10px] font-semibold text-text-secondary hover:text-text-primary cursor-pointer"
                                  >
                                    {isGroupExpanded ? (
                                      <ChevronDown className="w-3 h-3" />
                                    ) : (
                                      <ChevronRight className="w-3 h-3" />
                                    )}
                                    <span>{group.steps.length} steps</span>
                                  </button>
                                )}
                              </div>
                            </td>
                            <td
                              className={cn(
                                "py-2.5 px-3 text-right font-mono font-bold whitespace-nowrap",
                                group.netDelta > 0
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : group.netDelta < 0
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "text-text-tertiary"
                              )}
                            >
                              {formatDaysDelta(group.netDelta)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-text-secondary whitespace-nowrap">
                              <span className="text-text-tertiary">{group.balanceBefore}d → </span>
                              <span className="font-bold text-text-primary">{group.balanceAfter}d</span>
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              {group.leaveRequestId ? (
                                onSelectRequest ? (
                                  <button
                                    type="button"
                                    onClick={() => onSelectRequest(group.leaveRequestId!)}
                                    className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold text-brand-purple hover:underline cursor-pointer"
                                  >
                                    <span>{formatShortRef(group.leaveRequestId)}</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </button>
                                ) : (
                                  <span className="font-mono text-[11px] text-text-secondary">
                                    {formatShortRef(group.leaveRequestId)}
                                  </span>
                                )
                              ) : (
                                <span className="text-text-tertiary">—</span>
                              )}
                            </td>
                          </tr>
                          {group.isMultiStep &&
                            isGroupExpanded &&
                            group.steps.map((step) => {
                              const stepBadge = EVENT_BADGE[step.canonicalType];
                              return (
                                <tr
                                  key={step.id}
                                  className="bg-card-subtle/45 text-[11px] text-text-secondary"
                                >
                                  <td className="py-2 pl-6 pr-3 font-mono text-[10px] text-text-tertiary whitespace-nowrap">
                                    {step.postedDate || step.effectiveDate}
                                  </td>
                                  {showEmployeeColumn && <td className="py-2 px-3" />}
                                  <td className="py-2 px-3">
                                    <span className="text-[10px] font-mono text-text-tertiary">
                                      ↳ {step.leaveType}
                                    </span>
                                  </td>
                                  <td className="py-2 px-3">
                                    <div className="flex items-center gap-1.5">
                                      <span
                                        className={cn(
                                          "px-1.5 py-0.2 rounded border text-[9px] font-bold",
                                          stepBadge.className
                                        )}
                                      >
                                        {stepBadge.label}
                                      </span>
                                      <span>{step.displayLabel}</span>
                                    </div>
                                  </td>
                                  <td
                                    className={cn(
                                      "py-2 px-3 text-right font-mono font-semibold whitespace-nowrap",
                                      step.delta > 0
                                        ? "text-emerald-600"
                                        : step.delta < 0
                                        ? "text-rose-600"
                                        : "text-text-tertiary"
                                    )}
                                  >
                                    {formatDaysDelta(step.delta)}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono text-[10px] whitespace-nowrap">
                                    {step.balanceBefore}d → {step.balanceAfter}d
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono text-[10px] text-text-tertiary whitespace-nowrap">
                                    {formatShortRef(step.leaveRequestId)}
                                  </td>
                                </tr>
                              );
                            })}
                        </React.Fragment>
                      );
                    })}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>

          {visibleGroups.length > visibleLimit && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + 20)}
                className="px-4 py-1.5 rounded-lg bg-card-subtle border border-border-light text-[11px] font-semibold text-text-secondary hover:text-text-primary transition-colors cursor-pointer"
              >
                Load more ({visibleGroups.length - visibleLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  ) : null;

  if (variant === "card") {
    return (
      <div className={cn("bg-card border border-border-light rounded-2xl overflow-hidden shadow-sm", className)}>
        {headerContent}
        {bodyContent}
      </div>
    );
  }

  return (
    <section className={cn("space-y-3 min-w-0", className)}>
      {headerContent}
      {bodyContent}
    </section>
  );
}
