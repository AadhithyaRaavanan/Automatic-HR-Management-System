"use client";

import * as React from "react";
import { Check, ChevronDown, Search, UserCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatInr } from "@/features/payroll/mock-data";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";

interface EmployeeSelectorHeaderProps {
  employees: DirectoryPayrollEmployee[];
  selectedEmployeeId: string;
  onSelectEmployee: (employeeId: string) => void;
  loading?: boolean;
  error?: string | null;
}

export function EmployeeSelectorHeader({
  employees,
  selectedEmployeeId,
  onSelectEmployee,
  loading = false,
  error = null,
}: EmployeeSelectorHeaderProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  const selected = React.useMemo(
    () => employees.find((e) => e.employeeId === selectedEmployeeId) || employees[0],
    [employees, selectedEmployeeId]
  );

  React.useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter(
      (e) =>
        e.fullName.toLowerCase().includes(q) ||
        e.designation.toLowerCase().includes(q) ||
        e.employeeId.toLowerCase().includes(q) ||
        e.department.toLowerCase().includes(q) ||
        e.profile.upiIdMasked.toLowerCase().includes(q)
    );
  }, [employees, query]);

  if (loading && !selected) {
    return (
      <div className="rounded-2xl bg-card border border-border-light shadow-sm p-4 sm:p-5">
        <div className="h-11 rounded-xl bg-card-subtle animate-pulse" />
      </div>
    );
  }

  if (error) {
    return null;
  }

  if (!selected) {
    return (
      <div className="rounded-2xl bg-card border border-border-light shadow-sm p-4 text-xs text-text-secondary">
        No active employees found in this organization.
      </div>
    );
  }

  const badgeLabel =
    selected.profile.paymentMethod === "upi"
      ? "UPI"
      : selected.profile.paymentMethod === "payout_link"
      ? "Payout Link"
      : "Net Banking";
  const maskedSummary =
    selected.profile.paymentMethod === "upi"
      ? selected.profile.upiIdMasked || "Not configured"
      : selected.profile.paymentMethod === "payout_link"
      ? selected.profile.payoutLinkContactMasked || "Masked contact"
      : `${selected.profile.bankName || "Bank"} • ${selected.profile.maskedAccount || "••••"}`;

  return (
    <div
      ref={containerRef}
      className="relative rounded-2xl bg-card border border-border-light shadow-sm p-4 sm:p-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-brand-purple/10 text-brand-purple flex items-center justify-center shrink-0">
            <UserCheck className="w-4 h-4" />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-text-secondary">
              Selected Employee Account
            </p>
            <p className="text-xs text-text-secondary">
              Choose an employee to configure salary, payout method, and run automated payroll.
            </p>
          </div>
        </div>

        <button
          type="button"
          aria-expanded={open}
          aria-haspopup="listbox"
          onClick={() => setOpen((v) => !v)}
          className="w-full sm:w-auto sm:min-w-[340px] px-3.5 py-2.5 rounded-xl bg-card-subtle hover:bg-card border border-border-light flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-extrabold text-text-primary truncate">
                {selected.fullName}
              </span>
              <span
                className={cn(
                  "px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0",
                  selected.profile.paymentMethod === "upi"
                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                    : selected.profile.paymentMethod === "payout_link"
                    ? "bg-violet-50 text-brand-purple border border-brand-purple/25"
                    : "bg-blue-50 text-blue-700 border border-blue-200"
                )}
              >
                {badgeLabel}
              </span>
            </div>
            <p className="text-[11px] text-text-secondary truncate mt-0.5 tabular-nums">
              {selected.designation} · {selected.department} ·{" "}
              {selected.profile.monthlySalary > 0
                ? `${formatInr(selected.profile.monthlySalary)}/mo`
                : "Salary not set"}
            </p>
          </div>
          <ChevronDown
            className={cn(
              "w-4 h-4 text-text-secondary shrink-0 transition-transform",
              open && "rotate-180"
            )}
          />
        </button>
      </div>

      {open && (
        <div
          role="listbox"
          className="absolute right-4 sm:right-5 top-full mt-2 w-[calc(100%-2rem)] sm:w-[400px] z-30 rounded-2xl bg-card border border-border-light shadow-xl p-3 space-y-2.5"
        >
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search employee name, role, dept, ID..."
              className="w-full pl-8 pr-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-brand-purple/25"
            />
          </div>

          <div className="max-h-64 overflow-y-auto space-y-1 pr-1">
            {filtered.length === 0 ? (
              <p className="text-xs text-text-secondary text-center py-4">
                No matching employees found.
              </p>
            ) : (
              filtered.map((emp) => {
                const isSelected = emp.employeeId === selected.employeeId;
                const empBadge =
                  emp.profile.paymentMethod === "upi"
                    ? "UPI"
                    : emp.profile.paymentMethod === "payout_link"
                    ? "Payout Link"
                    : "Net Banking";
                const empMasked =
                  emp.profile.paymentMethod === "upi"
                    ? emp.profile.upiIdMasked || "Not configured"
                    : emp.profile.paymentMethod === "payout_link"
                    ? emp.profile.payoutLinkContactMasked || "Masked contact"
                    : `${emp.profile.bankName || "Bank"} • ${emp.profile.maskedAccount || "••••"}`;
                return (
                  <button
                    key={emp.employeeId}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      onSelectEmployee(emp.employeeId);
                      setOpen(false);
                      setQuery("");
                    }}
                    className={cn(
                      "w-full text-left p-2.5 rounded-xl border transition-colors cursor-pointer flex items-center justify-between gap-2",
                      isSelected
                        ? "bg-brand-purple/5 border-brand-purple"
                        : "bg-transparent border-transparent hover:bg-card-subtle"
                    )}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-text-primary truncate">
                          {emp.fullName}
                        </span>
                        <span
                          className={cn(
                            "px-1.5 py-0.5 rounded-full text-[10px] font-bold shrink-0",
                            emp.profile.paymentMethod === "upi"
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : emp.profile.paymentMethod === "payout_link"
                              ? "bg-violet-50 text-brand-purple border border-brand-purple/25"
                              : "bg-blue-50 text-blue-700 border border-blue-200"
                          )}
                        >
                          {empBadge}
                        </span>
                      </div>
                      <p className="text-[11px] text-text-secondary truncate">
                        {emp.designation} · {emp.department} · {empMasked}
                      </p>
                    </div>
                    {isSelected && <Check className="w-4 h-4 text-brand-purple shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
          <p className="text-[10px] text-text-secondary px-1">
            Showing {filtered.length} active employee(s) · {maskedSummary}
          </p>
        </div>
      )}
    </div>
  );
}
