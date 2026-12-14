"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { AppShell, useAppSession } from "@/components/shell/app-shell";
import { LeaveBalanceCard } from "@/features/leave/components/leave-balance-card";
import { LeaveHistoryTable } from "@/features/leave/components/leave-history-table";
import { ApplyLeaveModal } from "@/features/leave/components/apply-leave-modal";
import { EmptyState } from "@/components/shared/empty-state";
import {
  useLeaveBalances,
  useLeaveRequests,
  useLeaveLedger,
  useLeaveTypes,
  useZenXeaPolicyConfig,
} from "@/features/leave/hooks/use-leave";
import { ensureSeparateCategoryBalances } from "@/features/leave/leave-balances";
import { Plus, RefreshCw, Calendar, Filter, CalendarDays, ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

function LeavePageContent() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { userId, organizationId } = useAppSession();
  const [applyModalOpen, setApplyModalOpen] = React.useState(false);
  const [statusFilter, setStatusFilter] = React.useState<string>("all");
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [ledgerExpanded, setLedgerExpanded] = React.useState(false);

  const {
    data: rawBalances = [],
    isLoading: balancesLoading,
    isFetching: balancesFetching = false,
    refetch: refetchBalances,
  } = useLeaveBalances(userId || undefined, {
    selfOnly: true,
    organizationId,
  });

  const { data: leaveTypes = [] } = useLeaveTypes();

  const balances = React.useMemo(
    () => ensureSeparateCategoryBalances(rawBalances, leaveTypes, userId, organizationId),
    [rawBalances, leaveTypes, userId, organizationId]
  );

  const hasOnlyZeroPlaceholders =
    rawBalances.length === 0 ||
    rawBalances.every((b) => String(b.id || "").startsWith("unallocated-"));

  const {
    data: requests = [],
    isLoading: requestsLoading,
    isFetching: requestsFetching = false,
    refetch: refetchRequests,
  } = useLeaveRequests(statusFilter, {
    selfOnly: true,
    employeeId: userId,
  });

  const {
    data: policyConfig,
    isFetching: policyFetching = false,
    refetch: refetchPolicyConfig,
  } = useZenXeaPolicyConfig();
  const {
    data: ledgerEntries = [],
    isFetching: ledgerFetching = false,
    refetch: refetchLedger,
  } = useLeaveLedger(userId);

  const isSpinning =
    isRefreshing ||
    balancesFetching ||
    requestsFetching ||
    policyFetching ||
    ledgerFetching;

  const handleRefresh = React.useCallback(async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["leave-balances"] }),
        queryClient.invalidateQueries({ queryKey: ["leave-requests"] }),
        queryClient.invalidateQueries({ queryKey: ["leave-ledger"] }),
        queryClient.invalidateQueries({ queryKey: ["zenxea-policy-config"] }),
        queryClient.invalidateQueries({ queryKey: ["leave-types"] }),
        queryClient.invalidateQueries({ queryKey: ["leave-policies"] }),
        queryClient.invalidateQueries({ queryKey: ["holidays"] }),
        queryClient.invalidateQueries({ queryKey: ["company-days-off"] }),
      ]);
      const [balRes, reqRes] = await Promise.all([
        refetchBalances({ throwOnError: true }),
        refetchRequests({ throwOnError: true }),
        refetchLedger ? refetchLedger() : Promise.resolve(null),
        refetchPolicyConfig ? refetchPolicyConfig() : Promise.resolve(null),
        new Promise((resolve) => setTimeout(resolve, 250)),
      ]);
      if (balRes?.isError || balRes?.error) {
        throw new Error(
          (balRes.error as any)?.message || "Failed to refresh leave balances."
        );
      }
      if (reqRes?.isError || reqRes?.error) {
        throw new Error(
          (reqRes.error as any)?.message || "Failed to refresh leave history."
        );
      }
      router.refresh();
      toast.success("Leave data refreshed.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to refresh leave data.");
    } finally {
      setIsRefreshing(false);
    }
  }, [
    isRefreshing,
    queryClient,
    refetchBalances,
    refetchRequests,
    refetchLedger,
    refetchPolicyConfig,
    router,
  ]);

  const pendingCount = requests.filter((r) => r.status === "pending").length;

  return (
    <div className="space-y-6 w-full min-w-0 overflow-x-clip">
      {/* Header */}
      <section className="flex flex-col md:flex-row md:items-center justify-between gap-4 pt-1 pb-2 min-w-0">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-text-primary tracking-tight">
            Leave
          </h1>
          <p className="text-xs text-text-secondary mt-1">
            Check leave balances, submit time-off requests, and track status.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0 relative z-10">
          <button
            type="button"
            disabled={isRefreshing}
            aria-busy={isSpinning}
            onClick={() => void handleRefresh()}
            className="relative z-10 inline-flex items-center justify-center shrink-0 p-2 rounded-lg bg-card border border-border-light text-text-tertiary hover:text-text-primary hover:bg-card-subtle transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            title={isSpinning ? "Refreshing leave data..." : "Refresh balances"}
            aria-label="Refresh leave balances"
          >
            <RefreshCw
              className={cn(
                "w-4 h-4 text-text-secondary transition-transform",
                isSpinning && "animate-spin text-text-primary"
              )}
            />
          </button>

          <button
            data-tour="leave-apply"
            type="button"
            onClick={() => setApplyModalOpen(true)}
            className="px-3.5 py-1.5 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Apply for leave</span>
          </button>
        </div>
      </section>

      {/* Balance Cards Grid */}
      <section className="min-w-0">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-medium text-text-secondary">
            Current balances
          </h2>
          {!balancesLoading && hasOnlyZeroPlaceholders && (
            <span className="text-[11px] text-text-tertiary">
              No HR quotas allocated yet (0d available until allocated)
            </span>
          )}
        </div>

        {balancesLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-40 rounded-xl bg-card-subtle animate-pulse border border-border-light" />
            ))}
          </div>
        ) : balances.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 min-w-0">
            {balances.map((b) => {
              const pendingDaysForType = requests
                .filter((r) => r.status === "pending" && r.leave_type_id === b.leave_type_id)
                .reduce((acc, r) => acc + Number(r.total_days || 0), 0);
              return (
                <LeaveBalanceCard
                  key={b.leave_type_id || b.id}
                  balance={b}
                  pendingDays={pendingDaysForType}
                  policyConfig={policyConfig}
                />
              );
            })}
          </div>
        ) : (
          <EmptyState
            icon={<CalendarDays className="w-6 h-6" />}
            title="No leave balances allocated yet"
            description="Ask your HR administrator to allocate leave quotas for the current leave year."
          />
        )}
      </section>

      {/* History Section & Filter */}
      <section className="space-y-3 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border-light/60 pb-3 min-w-0">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-text-secondary" />
            <h2 className="text-sm font-semibold text-text-primary">Leave history</h2>
          </div>

          {/* Filter Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <Filter className="w-3 h-3 text-text-tertiary mr-1 shrink-0" />
            {(["all", "pending", "approved", "rejected", "cancelled"] as const).map((tab) => {
              const isActive = statusFilter === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setStatusFilter(tab)}
                  className={cn(
                    "px-2.5 py-1 rounded-md text-xs font-medium capitalize transition-colors cursor-pointer shrink-0",
                    isActive
                      ? "bg-brand-purple text-white"
                      : "text-text-secondary hover:text-text-primary bg-card border border-border-light"
                  )}
                >
                  {tab}
                  {tab === "pending" && pendingCount > 0 && (
                    <span className="ml-1.5 px-1.5 py-0.2 rounded-full text-[10px] bg-status-warning-bg text-status-warning-text font-medium">
                      {pendingCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <LeaveHistoryTable requests={requests} isLoading={requestsLoading} />
      </section>

      {/* Immutable Auditable Leave Balance Ledger */}
      <section className="space-y-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-light/60 pb-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isRefreshing}
              aria-busy={isSpinning}
              onClick={() => void handleRefresh()}
              className="relative z-10 inline-flex items-center justify-center shrink-0 p-1.5 -ml-1.5 rounded-lg bg-card/60 border border-border-light/80 text-text-secondary hover:text-text-primary hover:bg-card-subtle transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              title={isSpinning ? "Refreshing ledger..." : "Refresh ledger & balances"}
              aria-label="Refresh auditable balance ledger"
            >
              <RefreshCw
                className={cn(
                  "w-3.5 h-3.5 text-text-secondary transition-transform",
                  isSpinning && "animate-spin text-text-primary"
                )}
              />
            </button>
            <h2 className="text-sm font-semibold text-text-primary">Auditable Balance Ledger</h2>
            {!ledgerExpanded && (
              <span className="text-[11px] font-medium text-text-tertiary px-2 py-0.5 rounded-full bg-card-subtle border border-border-light/60">
                {ledgerEntries.length} {ledgerEntries.length === 1 ? "entry" : "entries"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <span className="text-[11px] text-text-tertiary">
              Immutable credits, adjustments, approved deductions &amp; reversals
            </span>
            <button
              type="button"
              aria-expanded={ledgerExpanded}
              aria-controls="auditable-balance-ledger-body"
              onClick={() => setLedgerExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-card/60 border border-border-light/80 text-[11px] font-medium text-text-secondary hover:text-text-primary hover:bg-card-subtle transition-colors cursor-pointer"
            >
              {ledgerExpanded ? (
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

        {ledgerExpanded && (
          <div
            id="auditable-balance-ledger-body"
            className="bg-card border border-border-light rounded-2xl overflow-hidden shadow-sm"
          >
            {ledgerEntries.length === 0 ? (
              <div className="p-5 text-xs text-text-tertiary text-center">
                No ledger movements recorded yet. Monthly accruals, approvals, and cancellations appear here chronologically.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-border-light/60 bg-card-subtle text-[10px] font-bold uppercase text-text-tertiary">
                      <th className="py-2.5 px-4">Timestamp</th>
                      <th className="py-2.5 px-4">Category</th>
                      <th className="py-2.5 px-4">Entry Type</th>
                      <th className="py-2.5 px-4">Delta</th>
                      <th className="py-2.5 px-4">Balance Shift</th>
                      <th className="py-2.5 px-4">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-light/40">
                    {ledgerEntries.slice(0, 20).map((entry) => (
                      <tr key={entry.id}>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-text-tertiary">
                          {entry.recordedAt.slice(0, 16).replace("T", " ")}
                        </td>
                        <td className="py-2.5 px-4 font-bold text-text-primary">
                          {entry.leaveTypeCode}
                        </td>
                        <td className="py-2.5 px-4 capitalize text-text-secondary">
                          {entry.entryType.replace(/_/g, " ")}
                        </td>
                        <td
                          className={cn(
                            "py-2.5 px-4 font-bold",
                            entry.delta > 0
                              ? "text-emerald-600"
                              : entry.delta < 0
                              ? "text-rose-600"
                              : "text-text-tertiary"
                          )}
                        >
                          {entry.delta > 0 ? `+${entry.delta}d` : `${entry.delta}d`}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-text-secondary">
                          {entry.balanceBefore}d → {entry.balanceAfter}d
                        </td>
                        <td className="py-2.5 px-4 text-text-secondary max-w-sm truncate">
                          {entry.reason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Apply Leave Modal */}
      <ApplyLeaveModal open={applyModalOpen} onOpenChange={setApplyModalOpen} />
    </div>
  );
}

export default function LeavePage() {
  return (
    <AppShell primaryActionLabel="Apply for leave">
      <LeavePageContent />
    </AppShell>
  );
}
