"use client";

import * as React from "react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import {
  useLeaveTypes,
  useHRAdjustBalance,
  useHrLeaveEmployees,
} from "../hooks/use-leave";
import { isUnpaidLeaveCategory } from "../leave-ledger";
import { useAppSession } from "@/components/shell/app-shell";
import { AlertCircle, RefreshCw } from "lucide-react";

interface HRAdjustBalanceModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preselectedEmployeeId?: string;
}

export function HRAdjustBalanceModal({
  open,
  onOpenChange,
  preselectedEmployeeId,
}: HRAdjustBalanceModalProps) {
  const { organizationId, userId } = useAppSession();
  const { data: rawLeaveTypes = [] } = useLeaveTypes();
  const leaveTypes = React.useMemo(
    () => rawLeaveTypes.filter((t) => !isUnpaidLeaveCategory(t.code, t.is_paid)),
    [rawLeaveTypes]
  );
  const {
    data: employees = [],
    isLoading: employeesLoading,
    error: employeesError,
    refetch: refetchEmployees,
  } = useHrLeaveEmployees(organizationId, open);
  const adjustMutation = useHRAdjustBalance();

  const [employeeId, setEmployeeId] = React.useState<string>(preselectedEmployeeId || "");
  const [leaveTypeId, setLeaveTypeId] = React.useState<string>("");
  const [amount, setAmount] = React.useState<string>("1.0");
  const [reason, setReason] = React.useState<string>("");

  React.useEffect(() => {
    if (!open || employees.length === 0) return;
    if (preselectedEmployeeId && employees.some((e) => e.id === preselectedEmployeeId)) {
      setEmployeeId(preselectedEmployeeId);
      return;
    }
    if (!employeeId || !employees.some((e) => e.id === employeeId)) {
      const preferred = employees.find((e) => e.id !== userId) || employees[0];
      setEmployeeId(preferred?.id || "");
    }
  }, [open, employees, preselectedEmployeeId, employeeId, userId]);

  React.useEffect(() => {
    if (leaveTypes.length > 0 && !leaveTypeId) {
      setLeaveTypeId(leaveTypes[0].id);
    }
  }, [leaveTypes, leaveTypeId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numAmount = parseFloat(amount);
    if (!employeeId || !leaveTypeId || isNaN(numAmount) || numAmount === 0 || !reason.trim()) {
      return;
    }

    await adjustMutation.mutateAsync({
      employeeId,
      leaveTypeId,
      amount: numAmount,
      reason: reason.trim(),
    });

    onOpenChange(false);
    setReason("");
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Adjust Employee Leave Balance"
      description="Credit or deduct leave balance days with full audit logging."
    >
      <form onSubmit={handleSubmit} className="space-y-4 pt-2">
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="block text-xs font-bold text-text-secondary">
              Employee
            </label>
            {employeesError && (
              <button
                type="button"
                onClick={() => void refetchEmployees()}
                className="text-[11px] font-bold text-brand-purple hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Retry
              </button>
            )}
          </div>
          <select
            value={employeeId}
            onChange={(e) => setEmployeeId(e.target.value)}
            disabled={employeesLoading || employees.length === 0}
            className="w-full px-3 py-2 text-xs bg-card border border-border-light rounded-xl text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple disabled:opacity-60"
          >
            {employeesLoading ? (
              <option value="">Loading organization employees...</option>
            ) : employees.length === 0 ? (
              <option value="">
                {employeesError
                  ? "Unable to load employees"
                  : "No active employees found in this organization"}
              </option>
            ) : (
              employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.full_name}
                  {e.email ? ` (${e.email})` : ""}
                  {userId && e.id === userId ? " — You (cannot self-adjust)" : ""}
                </option>
              ))
            )}
          </select>
          {employeesError && (
            <p className="mt-1 text-[11px] text-rose-600 flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{(employeesError as Error).message || "Failed to load employees."}</span>
            </p>
          )}
          {!employeesLoading && !employeesError && employees.length === 0 && (
            <p className="mt-1 text-[11px] text-amber-600">
              No active employee profiles exist in your active workspace yet. Approve or activate an employee under Employees first.
            </p>
          )}
        </div>

        <div>
          <label className="block text-xs font-bold text-text-secondary mb-1">
            Leave Type
          </label>
          <select
            value={leaveTypeId}
            onChange={(e) => setLeaveTypeId(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-card border border-border-light rounded-xl text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple"
          >
            {leaveTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.code})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-bold text-text-secondary mb-1">
            Adjustment Amount (Days)
          </label>
          <input
            type="number"
            step="0.5"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="e.g. 2.0 or -1.5"
            className="w-full px-3 py-2 text-xs bg-card border border-border-light rounded-xl text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple"
          />
          <p className="text-[11px] text-text-tertiary mt-1">
            Use positive numbers (e.g. +2) to grant extra days, or negative (e.g. -1) to deduct days.
          </p>
        </div>

        <div>
          <label className="block text-xs font-bold text-text-secondary mb-1">
            Adjustment Reason
          </label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Overtime comp-off earned, Manual audit correction"
            className="w-full px-3 py-2 text-xs bg-card border border-border-light rounded-xl text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple"
          />
        </div>

        <div className="pt-2 flex items-center justify-end gap-2.5">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={adjustMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!employeeId || !leaveTypeId || !reason.trim() || adjustMutation.isPending}
            isLoading={adjustMutation.isPending}
          >
            Apply Adjustment
          </Button>
        </div>
      </form>
    </Modal>
  );
}
