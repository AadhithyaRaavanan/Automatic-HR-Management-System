"use client";

import * as React from "react";
import { IndianRupee, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  canManagePayroll,
  formatInr,
  getSalaryProfilePolicyPreview,
  normalizePayrollDepartmentLabel,
} from "@/features/payroll/mock-data";
import type { PayrollPolicyConfig } from "@/features/payroll/engine/types";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";

interface PayProfilesTabProps {
  employee: DirectoryPayrollEmployee;
  organizationId?: string | null;
  policy?: Partial<PayrollPolicyConfig>;
  userRole?: string;
  onProfileSaved: (
    employeeId?: string,
    savedProfile?: { monthlySalary: number; updatedAt?: string }
  ) => Promise<void> | void;
}

export function PayProfilesTab({
  employee,
  organizationId,
  policy,
  userRole,
  onProfileSaved,
}: PayProfilesTabProps) {
  const isAdminOrHr = canManagePayroll(userRole ?? "admin");
  const [monthlySalary, setMonthlySalary] = React.useState<string>(
    employee.profile.monthlySalary > 0 ? String(employee.profile.monthlySalary) : ""
  );
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    setMonthlySalary(
      employee.profile.monthlySalary > 0 ? String(employee.profile.monthlySalary) : ""
    );
  }, [employee.employeeId, employee.profile.monthlySalary]);

  const parsedSalary = Math.max(0, Number(monthlySalary) || 0);
  const policyPreview = React.useMemo(
    () =>
      getSalaryProfilePolicyPreview({
        monthlySalary: parsedSalary,
        divisorMode: policy?.divisorMode,
      }),
    [parsedSalary, policy?.divisorMode]
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedSalary <= 0) {
      toast.error("Monthly salary must be greater than zero.");
      return;
    }

    setSaving(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/profiles", {
        method: "PUT",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({
          employeeId: employee.employeeId,
          monthlySalary: parsedSalary,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to save monthly salary.");
        return;
      }

      toast.success(`Saved ${employee.fullName}: ${formatInr(parsedSalary)}/mo`);
      await onProfileSaved(employee.employeeId, {
        monthlySalary: Number(data?.profile?.monthlySalary ?? parsedSalary),
        updatedAt: data?.profile?.updatedAt,
      });
    } catch {
      toast.error("Network error while saving monthly salary.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSave}
      className="rounded-2xl bg-card border border-border-light shadow-sm p-5 sm:p-6 space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-border-light pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-extrabold text-text-primary">
              Monthly Salary — {employee.fullName}
            </h2>
            <span className="px-2 py-0.5 rounded-full bg-card-subtle border border-border-light text-[10px] font-bold text-text-secondary">
              {normalizePayrollDepartmentLabel(employee.department)}
            </span>
          </div>
          <p className="text-xs text-text-secondary mt-0.5">
            {employee.designation} · {employee.email} · Last updated {employee.profile.updatedAt}
          </p>
        </div>

        {isAdminOrHr && (
          <div className="px-3.5 py-2 rounded-xl bg-brand-purple/5 border border-brand-purple/15 sm:text-right shrink-0">
            <p className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">
              {policyPreview.rateLabel}
            </p>
            <p className="text-sm font-extrabold text-brand-purple tabular-nums">
              {parsedSalary > 0 ? `${formatInr(policyPreview.dailyRatePreview)} / day` : "—"}
            </p>
          </div>
        )}
      </div>

      {/* Monthly Salary */}
      <div className="space-y-1.5">
        <label
          htmlFor="payroll-monthly-salary"
          className="block text-xs font-bold text-text-primary"
        >
          Monthly Salary (INR)
        </label>
        <div className="relative max-w-md">
          <IndianRupee className="w-4 h-4 text-text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id="payroll-monthly-salary"
            type="number"
            min={0}
            step={100}
            required
            placeholder="Enter monthly salary in INR"
            value={monthlySalary}
            onChange={(e) => setMonthlySalary(e.target.value)}
            className="w-full pl-9 pr-4 py-2.5 rounded-xl bg-card-subtle border border-border-light text-sm font-bold text-text-primary placeholder:font-normal placeholder:text-text-secondary/70 tabular-nums focus:outline-none focus:ring-2 focus:ring-brand-purple/25"
          />
        </div>
        <p className="text-[11px] text-text-secondary">
          {policyPreview.helperText}
        </p>
      </div>

      <div className="flex justify-end pt-3 border-t border-border-light">
        <button
          type="submit"
          disabled={saving}
          className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-brand-purple hover:bg-brand-purple-hover disabled:opacity-60 text-white text-xs font-bold transition-all shadow-sm cursor-pointer active:scale-95 inline-flex items-center justify-center gap-1.5"
        >
          {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{saving ? "Saving..." : "Save Salary"}</span>
        </button>
      </div>
    </form>
  );
}
