"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  RefreshCw,
  Send,
  Users,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type {
  RetentionCreditStatus,
  RetentionEmployeeSummary,
} from "@/features/payroll/engine/retention-credits";

interface RetentionCreditsTabProps {
  organizationId: string | null;
  userRole: string;
  selectedMonthKey: string;
  onVisibilityResolved?: (visible: boolean) => void;
}

const STATUS_BADGE: Record<RetentionCreditStatus, { label: string; className: string }> = {
  ACCRUING: {
    label: "Accruing",
    className: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20",
  },
  NOTICE_PERIOD: {
    label: "Notice Period",
    className: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20",
  },
  KT_COMPLETED: {
    label: "KT Completed",
    className: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/20",
  },
  ELIGIBLE_FOR_PAYOUT: {
    label: "Eligible for Payout",
    className: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20",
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

function formatInr(amount: number): string {
  return `₹${Math.round(Number(amount || 0)).toLocaleString("en-IN")}`;
}

export function RetentionCreditsTab({
  organizationId,
  userRole,
  selectedMonthKey,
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
  const [summary, setSummary] = React.useState({
    totalAccruedOrg: 0,
    eligibleEmployeesCount: 0,
    readyForPayoutCount: 0,
  });
  const [expandedRows, setExpandedRows] = React.useState<Record<string, boolean>>({});
  const [payoutTarget, setPayoutTarget] = React.useState<RetentionEmployeeSummary | null>(null);
  const [payoutReference, setPayoutReference] = React.useState<string>("");

  React.useEffect(() => {
    if (selectedMonthKey && /^\d{4}-\d{2}$/.test(selectedMonthKey)) {
      setSyncMonth(selectedMonthKey);
    }
  }, [selectedMonthKey]);

  const loadData = React.useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const headers: Record<string, string> = {};
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/retention-credits", {
        cache: "no-store",
        credentials: "same-origin",
        headers,
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json) {
        setLoadError(json?.error || "Failed to load retention credits.");
        return;
      }
      const internFlag = Boolean(json.isIntern);
      setIsAdmin(Boolean(json.isAdmin));
      setIsIntern(internFlag);
      setEmployees(Array.isArray(json.employees) ? json.employees : []);
      if (json.summary) {
        setSummary(json.summary);
      }
      onVisibilityResolved?.(!internFlag);
    } catch {
      setLoadError("Network error while loading retention credits.");
    } finally {
      setLoading(false);
    }
  }, [organizationId, onVisibilityResolved]);

  React.useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSyncMonth = async () => {
    setSyncing(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/retention-credits/sync", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({ payrollMonth: syncMonth }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(json?.error || "Failed to sync retention credits.");
        return;
      }
      toast.success(
        `Synced ${json?.syncedCount || 0} employee(s) for ${syncMonth}${
          json?.excludedInternsCount ? ` (${json.excludedInternsCount} intern(s) excluded)` : ""
        }.`
      );
      await loadData();
    } catch {
      toast.error("Network error syncing retention credits.");
    } finally {
      setSyncing(false);
    }
  };

  const patchEmployeeAccount = async (
    employeeId: string,
    payload: Record<string, any>,
    successMsg: string
  ) => {
    setSavingEmpId(employeeId);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch(
        `/api/payroll/retention-credits/${encodeURIComponent(employeeId)}`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers,
          body: JSON.stringify(payload),
        }
      );
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(json?.error || "Failed to update retention credit account.");
        return false;
      }
      toast.success(successMsg);
      await loadData();
      return true;
    } catch {
      toast.error("Network error updating retention account.");
      return false;
    } finally {
      setSavingEmpId(null);
    }
  };

  const handleReleasePayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payoutTarget) return;
    const ref = payoutReference.trim();
    if (ref.length < 3) {
      toast.error("Please enter a valid payout reference (e.g., UTR or bank reference).");
      return;
    }
    const ok = await patchEmployeeAccount(
      payoutTarget.employeeId,
      { status: "PAID", payout_reference: ref },
      `Released retention credit payout for ${payoutTarget.fullName}.`
    );
    if (ok) {
      setPayoutTarget(null);
      setPayoutReference("");
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-24 rounded-2xl bg-card-subtle animate-pulse" />
        <div className="h-72 rounded-2xl bg-card-subtle animate-pulse" />
      </div>
    );
  }

  if (isIntern) {
    return null;
  }

  if (loadError) {
    return (
      <div className="rounded-2xl bg-card border border-rose-200 p-6 shadow-sm flex flex-wrap items-center justify-between gap-3 text-xs text-rose-800">
        <span>{loadError}</span>
        <button
          type="button"
          onClick={loadData}
          className="px-3 py-1.5 rounded-lg bg-card border border-rose-200 font-bold hover:bg-rose-50 inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  // Employee Read-Only View
  if (!isAdmin) {
    const self = employees[0];
    if (!self) {
      return (
        <div className="rounded-2xl bg-card border border-border-light p-8 text-center text-xs text-text-secondary">
          No retention credit records available yet.
        </div>
      );
    }

    const badge = STATUS_BADGE[self.account.status] || STATUS_BADGE.ACCRUING;

    return (
      <div className="space-y-5">
        <div className="rounded-2xl bg-card border border-border-light p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-text-primary">My Retention Credits</h2>
              <p className="text-xs text-text-secondary mt-0.5">
                Accrued at 10% of your actual monthly payable salary (after unpaid leave / LOP), separate from monthly net pay.
              </p>
            </div>
            <span
              className={cn(
                "px-2.5 py-1 rounded-full border text-[11px] font-bold",
                badge.className
              )}
            >
              {badge.label}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="rounded-xl border border-border-light/70 bg-card-subtle/60 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-text-tertiary">
                Total Accrued Credits
              </div>
              <div className="text-2xl font-black text-text-primary mt-1 font-mono">
                {formatInr(self.totalAccrued)}
              </div>
              <div className="text-[11px] text-text-tertiary mt-1">
                Across {self.monthsCount} synced {self.monthsCount === 1 ? "month" : "months"}
              </div>
            </div>

            <div className="rounded-xl border border-border-light/70 bg-card-subtle/60 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-text-tertiary">
                Notice Period Requirement
              </div>
              <div className="text-lg font-bold text-text-primary mt-1">
                {self.account.notice_period_months} months
              </div>
              <div className="text-[11px] text-text-tertiary mt-1">
                {self.account.notice_start_date
                  ? `Started ${self.account.notice_start_date}`
                  : "Not in notice period"}
                {self.account.relieving_date ? ` · Relieving ${self.account.relieving_date}` : ""}
              </div>
            </div>

            <div className="rounded-xl border border-border-light/70 bg-card-subtle/60 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-text-tertiary">
                Knowledge Transfer (KT)
              </div>
              <div className="text-lg font-bold text-text-primary mt-1">
                {self.account.kt_completed ? "Completed" : "Pending"}
              </div>
              <div className="text-[11px] text-text-tertiary mt-1">
                {self.account.payout_reference
                  ? `Payout Ref: ${self.account.payout_reference}`
                  : "Paid as cash after relieving & KT completion"}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
            Retention credits are held separately from your regular monthly salary and paid out as cash upon relieving after completing the 2-month notice period and Knowledge Transfer (KT).
          </div>
        </div>

        <div className="rounded-2xl bg-card border border-border-light overflow-hidden shadow-sm">
          <div className="px-5 py-3.5 border-b border-border-light/70 flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-text-tertiary">
              Monthly Retention Credit Breakdown
            </h3>
          </div>
          {self.ledger.length === 0 ? (
            <div className="p-6 text-center text-xs text-text-tertiary">
              No monthly retention credits synced yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-card-subtle border-b border-border-light/70 text-[10px] font-bold uppercase text-text-tertiary">
                  <tr>
                    <th className="py-2.5 px-4">Payroll Month</th>
                    <th className="py-2.5 px-4 text-right">Fixed Salary</th>
                    <th className="py-2.5 px-4 text-right">Unpaid Leave / LOP</th>
                    <th className="py-2.5 px-4 text-right">After Unpaid Leave / Payable</th>
                    <th className="py-2.5 px-4 text-right">10% Credit</th>
                    <th className="py-2.5 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-light/40">
                  {self.ledger.map((row) => {
                    const rowBadge = STATUS_BADGE[row.status] || STATUS_BADGE.ACCRUING;
                    return (
                      <tr key={row.payroll_month} className="hover:bg-card-subtle/40">
                        <td className="py-2.5 px-4 font-mono font-semibold text-text-primary">
                          {row.payroll_month}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-text-secondary">
                          {formatInr(row.base_salary_snapshot)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-rose-600">
                          {row.lop_amount_snapshot > 0 ? `-${formatInr(row.lop_amount_snapshot)}` : "₹0"}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono font-semibold text-text-primary">
                          {formatInr(row.payable_salary_snapshot)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                          +{formatInr(row.credit_amount)}
                        </td>
                        <td className="py-2.5 px-4">
                          <span
                            className={cn(
                              "px-2 py-0.5 rounded-full border text-[10px] font-bold",
                              rowBadge.className
                            )}
                          >
                            {rowBadge.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Admin View
  return (
    <div className="space-y-5">
      {/* Top Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-2xl bg-card border border-border-light p-4 shadow-sm flex items-center justify-between">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-text-tertiary">
              Total Accrued Across Org
            </div>
            <div className="text-2xl font-black text-text-primary mt-1 font-mono">
              {formatInr(summary.totalAccruedOrg)}
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-brand-purple/10 text-brand-purple flex items-center justify-center">
            <Award className="w-5 h-5" />
          </div>
        </div>

        <div className="rounded-2xl bg-card border border-border-light p-4 shadow-sm flex items-center justify-between">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-text-tertiary">
              Eligible Employees
            </div>
            <div className="text-2xl font-black text-text-primary mt-1 font-mono">
              {summary.eligibleEmployeesCount}
            </div>
            <div className="text-[11px] text-text-tertiary">Interns excluded automatically</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-sky-500/10 text-sky-600 flex items-center justify-center">
            <Users className="w-5 h-5" />
          </div>
        </div>

        <div className="rounded-2xl bg-card border border-border-light p-4 shadow-sm flex items-center justify-between">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-text-tertiary">
              Ready for Payout
            </div>
            <div className="text-2xl font-black text-text-primary mt-1 font-mono">
              {summary.readyForPayoutCount}
            </div>
            <div className="text-[11px] text-text-tertiary">KT / Relieving verified</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Sync Bar */}
      <div className="rounded-2xl bg-card border border-border-light p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-text-primary">Retention Credits Ledger</h2>
          <p className="text-xs text-text-tertiary">
            10% of monthly payable salary (after LOP). Separate from monthly net_pay; released as cash after 2-month notice &amp; KT.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="month"
            aria-label="Sync retention month"
            value={syncMonth}
            onChange={(e) => setSyncMonth(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-card-subtle border border-border-light text-xs font-mono text-text-primary"
          />
          <button
            type="button"
            disabled={syncing}
            onClick={handleSyncMonth}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-brand-purple text-white text-xs font-bold hover:opacity-95 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={cn("w-3.5 h-3.5", syncing && "animate-spin")} />
            <span>{syncing ? "Syncing..." : "Sync Month"}</span>
          </button>
        </div>
      </div>

      {/* Employee Retention Table */}
      <div className="rounded-2xl bg-card border border-border-light overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-card-subtle border-b border-border-light/70 text-[10px] font-bold uppercase text-text-tertiary tracking-wider">
              <tr>
                <th className="py-3 px-3">Employee</th>
                <th className="py-3 px-3 text-right">Total Accrued</th>
                <th className="py-3 px-3 text-right">Monthly 10% Credit</th>
                <th className="py-3 px-3">Notice Period (2m)</th>
                <th className="py-3 px-3">KT Status</th>
                <th className="py-3 px-3">Relieving Date</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-light/40">
              {employees.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-6 text-center text-text-tertiary">
                    No eligible non-intern employees found.
                  </td>
                </tr>
              ) : (
                employees.map((emp) => {
                  const isOpen = Boolean(expandedRows[emp.employeeId]);
                  const badge = STATUS_BADGE[emp.account.status] || STATUS_BADGE.ACCRUING;
                  const isBusy = savingEmpId === emp.employeeId;
                  const canReleasePayout =
                    emp.totalAccrued > 0 &&
                    emp.account.status !== "PAID" &&
                    emp.account.status !== "FORFEITED";

                  return (
                    <React.Fragment key={emp.employeeId}>
                      <tr className="hover:bg-card-subtle/40 transition-colors">
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              aria-label={`Toggle ledger for ${emp.fullName}`}
                              onClick={() =>
                                setExpandedRows((prev) => ({
                                  ...prev,
                                  [emp.employeeId]: !prev[emp.employeeId],
                                }))
                              }
                              className="p-1 rounded-md hover:bg-card-subtle text-text-tertiary cursor-pointer"
                            >
                              {isOpen ? (
                                <ChevronDown className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <div>
                              <div className="font-semibold text-text-primary">{emp.fullName}</div>
                              <div className="text-[11px] text-text-tertiary">{emp.email}</div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-text-primary">
                          {formatInr(emp.totalAccrued)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono text-text-secondary">
                          {emp.latestPayrollMonth
                            ? `${formatInr(emp.latestMonthlyCredit)} (${emp.latestPayrollMonth})`
                            : "—"}
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] font-semibold text-text-tertiary">
                              {emp.account.notice_period_months}m
                            </span>
                            <input
                              type="date"
                              aria-label={`Notice start date for ${emp.fullName}`}
                              disabled={isBusy}
                              value={emp.account.notice_start_date || ""}
                              onChange={(e) =>
                                void patchEmployeeAccount(
                                  emp.employeeId,
                                  { notice_start_date: e.target.value || null },
                                  `Updated notice start date for ${emp.fullName}.`
                                )
                              }
                              className="px-2 py-1 rounded-lg bg-card-subtle border border-border-light text-[11px] font-mono text-text-primary"
                            />
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void patchEmployeeAccount(
                                emp.employeeId,
                                { kt_completed: !emp.account.kt_completed },
                                `Marked KT ${
                                  !emp.account.kt_completed ? "completed" : "pending"
                                } for ${emp.fullName}.`
                              )
                            }
                            className={cn(
                              "px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1",
                              emp.account.kt_completed
                                ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/25"
                                : "bg-card-subtle text-text-secondary border-border-light"
                            )}
                          >
                            {emp.account.kt_completed ? (
                              <>
                                <CheckCircle2 className="w-3 h-3" />
                                <span>KT Done</span>
                              </>
                            ) : (
                              <>
                                <Clock className="w-3 h-3" />
                                <span>Pending KT</span>
                              </>
                            )}
                          </button>
                        </td>
                        <td className="py-3 px-3">
                          <input
                            type="date"
                            aria-label={`Relieving date for ${emp.fullName}`}
                            disabled={isBusy}
                            value={emp.account.relieving_date || ""}
                            onChange={(e) =>
                              void patchEmployeeAccount(
                                emp.employeeId,
                                { relieving_date: e.target.value || null },
                                `Updated relieving date for ${emp.fullName}.`
                              )
                            }
                            className="px-2 py-1 rounded-lg bg-card-subtle border border-border-light text-[11px] font-mono text-text-primary"
                          />
                        </td>
                        <td className="py-3 px-3">
                          <span
                            className={cn(
                              "px-2 py-0.5 rounded-full border text-[10px] font-bold whitespace-nowrap",
                              badge.className
                            )}
                          >
                            {badge.label}
                          </span>
                          {emp.account.payout_reference && (
                            <div className="text-[10px] font-mono text-text-tertiary mt-0.5">
                              Ref: {emp.account.payout_reference}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          {canReleasePayout ? (
                            <button
                              type="button"
                              onClick={() => {
                                setPayoutTarget(emp);
                                setPayoutReference("");
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold hover:bg-emerald-700 cursor-pointer"
                            >
                              <Send className="w-3 h-3" />
                              <span>Release Payout</span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-text-tertiary">
                              {emp.account.status === "PAID" ? "Settled" : "—"}
                            </span>
                          )}
                        </td>
                      </tr>

                      {isOpen && (
                        <tr className="bg-card-subtle/35">
                          <td colSpan={8} className="px-6 py-3">
                            {emp.ledger.length === 0 ? (
                              <div className="text-[11px] text-text-tertiary">
                                No monthly retention credits synced yet for {emp.fullName}.
                              </div>
                            ) : (
                              <table className="w-full text-left border-collapse text-[11px]">
                                <thead>
                                  <tr className="text-[10px] font-bold uppercase text-text-tertiary border-b border-border-light/60">
                                    <th className="py-1.5 pr-3">Month</th>
                                    <th className="py-1.5 px-3 text-right">Fixed Salary</th>
                                    <th className="py-1.5 px-3 text-right">LOP Deducted</th>
                                    <th className="py-1.5 px-3 text-right">Payable Salary</th>
                                    <th className="py-1.5 px-3 text-right">10% Credit</th>
                                    <th className="py-1.5 pl-3">Status</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-border-light/30">
                                  {emp.ledger.map((m) => (
                                    <tr key={m.payroll_month}>
                                      <td className="py-1.5 pr-3 font-mono font-semibold text-text-primary">
                                        {m.payroll_month}
                                      </td>
                                      <td className="py-1.5 px-3 text-right font-mono text-text-secondary">
                                        {formatInr(m.base_salary_snapshot)}
                                      </td>
                                      <td className="py-1.5 px-3 text-right font-mono text-rose-600">
                                        {m.lop_amount_snapshot > 0
                                          ? `-${formatInr(m.lop_amount_snapshot)}`
                                          : "₹0"}
                                      </td>
                                      <td className="py-1.5 px-3 text-right font-mono text-text-primary">
                                        {formatInr(m.payable_salary_snapshot)}
                                      </td>
                                      <td className="py-1.5 px-3 text-right font-mono font-bold text-emerald-600">
                                        +{formatInr(m.credit_amount)}
                                      </td>
                                      <td className="py-1.5 pl-3 text-text-secondary">{m.status}</td>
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
      </div>

      {/* Release Payout Modal */}
      {payoutTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleReleasePayout}
            className="w-full max-w-md rounded-2xl bg-card border border-border-light p-5 shadow-xl space-y-4"
          >
            <div>
              <h3 className="text-sm font-bold text-text-primary">
                Release Retention Credit Payout
              </h3>
              <p className="text-xs text-text-secondary mt-0.5">
                Mark {formatInr(payoutTarget.totalAccrued)} cash payout as settled for{" "}
                <strong>{payoutTarget.fullName}</strong>.
              </p>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-text-secondary mb-1">
                Payout Reference (UTR / Cash Voucher / Bank Ref)
              </label>
              <input
                type="text"
                required
                value={payoutReference}
                onChange={(e) => setPayoutReference(e.target.value)}
                placeholder="e.g., UTR-20261217-RET01"
                className="w-full px-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs text-text-primary"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPayoutTarget(null)}
                className="px-4 py-1.5 rounded-xl bg-card-subtle border border-border-light text-xs font-semibold text-text-secondary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEmpId === payoutTarget.employeeId}
                className="px-4 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                Confirm Cash Payout
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
