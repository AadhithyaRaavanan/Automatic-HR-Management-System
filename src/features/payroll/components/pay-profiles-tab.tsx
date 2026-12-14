"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Download,
  Loader2,
  Search,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Modal } from "@/components/ui/modal";
import {
  parseBulkSalaryCsv,
  type BulkSalaryCsvPreviewRow,
} from "@/features/payroll/bulk-salary";
import {
  formatInr,
  getSalaryProfilePolicyPreview,
  normalizePayrollDepartmentLabel,
} from "@/features/payroll/mock-data";
import type { PayrollPolicyConfig } from "@/features/payroll/engine/types";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";

export type SalaryFilterTab = "all" | "not_set" | "edited";

interface PayProfilesTabProps {
  employee: DirectoryPayrollEmployee;
  employees?: DirectoryPayrollEmployee[];
  organizationId?: string | null;
  policy?: Partial<PayrollPolicyConfig>;
  userRole?: string;
  initialFilter?: SalaryFilterTab;
  initialDrafts?: Record<string, string>;
  onProfileSaved: (
    employeeId?: string,
    savedProfile?: { monthlySalary: number; updatedAt?: string }
  ) => Promise<void> | void;
}

export interface SalaryRowValidation {
  isEdited: boolean;
  parsedSalary: number;
  blockingError: string | null;
  percentWarning: string | null;
  deltaPercent: number | null;
}

export function formatSalaryWithCommas(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed).toLocaleString("en-IN");
  }
  return trimmed;
}

export function evaluateSalaryDraft(
  draftValue: string | undefined,
  currentSalary: number
): SalaryRowValidation {
  const initialStr = currentSalary > 0 ? String(currentSalary) : "";
  const raw = draftValue === undefined ? initialStr : draftValue;
  const cleaned = raw.replace(/,/g, "").trim();

  // Untouched row
  if (cleaned === initialStr) {
    return {
      isEdited: false,
      parsedSalary: currentSalary,
      blockingError: null,
      percentWarning: null,
      deltaPercent: null,
    };
  }

  // Edited row
  if (cleaned === "") {
    return {
      isEdited: true,
      parsedSalary: 0,
      blockingError: "Salary cannot be blank",
      percentWarning: null,
      deltaPercent: null,
    };
  }

  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) {
    return {
      isEdited: true,
      parsedSalary: 0,
      blockingError: "Enter a valid number",
      percentWarning: null,
      deltaPercent: null,
    };
  }

  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return {
      isEdited: true,
      parsedSalary: 0,
      blockingError: "Must be greater than ₹0",
      percentWarning: null,
      deltaPercent: null,
    };
  }

  const rounded = Math.round(parsed);
  if (rounded === currentSalary) {
    return {
      isEdited: false,
      parsedSalary: rounded,
      blockingError: null,
      percentWarning: null,
      deltaPercent: null,
    };
  }

  let deltaPercent: number | null = null;
  let percentWarning: string | null = null;
  if (currentSalary > 0) {
    const pct = ((rounded - currentSalary) / currentSalary) * 100;
    deltaPercent = Math.round(pct);
    if (Math.abs(pct) > 25) {
      const sign = deltaPercent > 0 ? "+" : "";
      percentWarning = `Change exceeds ±25% (${sign}${deltaPercent}%)`;
    }
  }

  return {
    isEdited: true,
    parsedSalary: rounded,
    blockingError: null,
    percentWarning,
    deltaPercent,
  };
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function PayProfilesTab({
  employee,
  employees = [],
  organizationId,
  policy,
  initialFilter = "all",
  initialDrafts,
  onProfileSaved,
}: PayProfilesTabProps) {
  const activePolicyPreview = React.useMemo(
    () =>
      getSalaryProfilePolicyPreview({
        monthlySalary: 1,
        divisorMode: policy?.divisorMode,
      }),
    [policy?.divisorMode]
  );
  const activeDivisorDays =
    typeof policy?.customDivisorDays === "number" && policy.customDivisorDays > 0
      ? Math.round(policy.customDivisorDays)
      : activePolicyPreview.divisorDays;
  const listEmployees = React.useMemo(
    () => (employees.length > 0 ? employees : [employee]),
    [employees, employee]
  );

  const [filterTab, setFilterTab] = React.useState<SalaryFilterTab>(initialFilter);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [drafts, setDrafts] = React.useState<Record<string, string>>(() => {
    const seed: Record<string, string> = {};
    for (const emp of listEmployees) {
      seed[emp.employeeId] =
        initialDrafts?.[emp.employeeId] !== undefined
          ? initialDrafts[emp.employeeId]
          : emp.profile.monthlySalary > 0
          ? String(emp.profile.monthlySalary)
          : "";
    }
    return seed;
  });

  const [bulkSaving, setBulkSaving] = React.useState(false);
  const [drawerEmployeeId, setDrawerEmployeeId] = React.useState<string | null>(null);
  const [csvMenuOpen, setCsvMenuOpen] = React.useState(false);
  const [csvModalOpen, setCsvModalOpen] = React.useState(false);
  const [csvText, setCsvText] = React.useState("");
  const [csvSaving, setCsvSaving] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    setDrafts((prev) => {
      const next: Record<string, string> = {};
      for (const emp of listEmployees) {
        const currentSaved =
          emp.profile.monthlySalary > 0 ? String(emp.profile.monthlySalary) : "";
        if (prev[emp.employeeId] !== undefined && !(prev[emp.employeeId] === "" && currentSaved !== "")) {
          next[emp.employeeId] = prev[emp.employeeId];
        } else {
          next[emp.employeeId] = currentSaved;
        }
      }
      return next;
    });
  }, [listEmployees]);

  const rowStates = React.useMemo(() => {
    const map = new Map<string, SalaryRowValidation>();
    for (const emp of listEmployees) {
      map.set(
        emp.employeeId,
        evaluateSalaryDraft(drafts[emp.employeeId], emp.profile.monthlySalary)
      );
    }
    return map;
  }, [listEmployees, drafts]);

  const notSetCount = React.useMemo(
    () => listEmployees.filter((e) => e.profile.monthlySalary <= 0).length,
    [listEmployees]
  );

  const editedEmployees = React.useMemo(
    () => listEmployees.filter((e) => rowStates.get(e.employeeId)?.isEdited),
    [listEmployees, rowStates]
  );

  const editedCount = editedEmployees.length;
  const blockingErrorCount = React.useMemo(
    () =>
      editedEmployees.filter((e) => Boolean(rowStates.get(e.employeeId)?.blockingError))
        .length,
    [editedEmployees, rowStates]
  );

  const filteredEmployees = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return listEmployees.filter((emp) => {
      const state = rowStates.get(emp.employeeId);
      if (filterTab === "not_set" && emp.profile.monthlySalary > 0) return false;
      if (filterTab === "edited" && !state?.isEdited) return false;
      if (!q) return true;
      return (
        emp.fullName.toLowerCase().includes(q) ||
        emp.email.toLowerCase().includes(q) ||
        emp.department.toLowerCase().includes(q)
      );
    });
  }, [listEmployees, rowStates, filterTab, searchQuery]);

  const drawerEmployee = React.useMemo(
    () => listEmployees.find((e) => e.employeeId === drawerEmployeeId) || null,
    [listEmployees, drawerEmployeeId]
  );

  const csvPreviewRows: BulkSalaryCsvPreviewRow[] = React.useMemo(() => {
    if (!csvText.trim()) return [];
    return parseBulkSalaryCsv(
      csvText,
      listEmployees.map((e) => ({
        employeeId: e.employeeId,
        fullName: e.fullName,
        email: e.email,
        department: e.department,
        monthlySalary: e.profile.monthlySalary,
      }))
    );
  }, [csvText, listEmployees]);

  const handleSalaryInputChange = (empId: string, rawInput: string) => {
    const stripped = rawInput.replace(/,/g, "");
    setDrafts((prev) => ({
      ...prev,
      [empId]: stripped,
    }));
  };

  const handleDiscard = () => {
    const reset: Record<string, string> = {};
    for (const emp of listEmployees) {
      reset[emp.employeeId] =
        emp.profile.monthlySalary > 0 ? String(emp.profile.monthlySalary) : "";
    }
    setDrafts(reset);
    if (filterTab === "edited") {
      setFilterTab("all");
    }
  };

  const handleSaveAll = async () => {
    if (editedCount === 0 || blockingErrorCount > 0) return;
    const entries = editedEmployees.map((emp) => {
      const st = rowStates.get(emp.employeeId)!;
      return {
        employeeId: emp.employeeId,
        email: emp.email,
        monthlySalary: st.parsedSalary,
      };
    });

    setBulkSaving(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/profiles/bulk", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({ entries }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to save salary changes.");
        return;
      }
      toast.success(`Saved ${data?.savedCount ?? entries.length} salary change(s).`);
      const nextDrafts = { ...drafts };
      for (const entry of entries) {
        nextDrafts[entry.employeeId] = String(entry.monthlySalary);
      }
      setDrafts(nextDrafts);
      await onProfileSaved();
    } catch {
      toast.error("Network error while saving salary changes.");
    } finally {
      setBulkSaving(false);
    }
  };

  const handleDownloadTemplate = () => {
    const header = "email,monthly_salary,payment_method";
    const sampleRows = listEmployees.slice(0, 5).map(
      (emp) =>
        `${emp.email},${emp.profile.monthlySalary > 0 ? emp.profile.monthlySalary : ""},${emp.profile.paymentMethod || "net_banking"}`
    );
    const csvContent = [header, ...sampleRows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "salary-template.csv";
    link.click();
    URL.revokeObjectURL(url);
    setCsvMenuOpen(false);
  };

  const handleCsvFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    setCsvMenuOpen(false);
    setCsvModalOpen(true);
  };

  const handleCsvCommit = async () => {
    const validEntries = csvPreviewRows
      .filter((r) => r.valid && r.employeeId)
      .map((r) => ({
        employeeId: r.employeeId as string,
        email: r.email,
        monthlySalary: r.monthlySalary,
        paymentMethod: r.paymentMethod,
      }));
    if (validEntries.length === 0) {
      toast.error("No valid CSV rows to import.");
      return;
    }

    setCsvSaving(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (organizationId) headers["x-organization-id"] = organizationId;
      const res = await fetch("/api/payroll/profiles/bulk", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({ entries: validEntries }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "CSV import failed.");
        return;
      }
      toast.success(`Imported ${data?.savedCount ?? validEntries.length} salary profile(s).`);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const item of validEntries) {
          next[item.employeeId] = String(item.monthlySalary);
        }
        return next;
      });
      setCsvModalOpen(false);
      setCsvText("");
      await onProfileSaved();
    } catch {
      toast.error("Network error during CSV import.");
    } finally {
      setCsvSaving(false);
    }
  };

  return (
    <div className="space-y-4 pb-16">
      <div className="rounded-2xl bg-card border border-border-light shadow-sm overflow-visible">
        {/* Filter Strip, Search & CSV Dropdown */}
        <div className="px-5 py-3.5 border-b border-border-light flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFilterTab("all")}
              aria-pressed={filterTab === "all"}
              className={cn(
                "px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer",
                filterTab === "all"
                  ? "bg-text-primary text-white border-text-primary"
                  : "bg-card text-text-secondary border-border-light hover:text-text-primary"
              )}
            >
              All ({listEmployees.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterTab("not_set")}
              aria-pressed={filterTab === "not_set"}
              className={cn(
                "px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer",
                filterTab === "not_set"
                  ? "bg-amber-600 text-white border-amber-600"
                  : "bg-card text-text-secondary border-border-light hover:text-text-primary"
              )}
            >
              Not set ({notSetCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterTab("edited")}
              aria-pressed={filterTab === "edited"}
              className={cn(
                "px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer",
                filterTab === "edited"
                  ? "bg-brand-purple text-white border-brand-purple"
                  : "bg-card text-text-secondary border-border-light hover:text-text-primary"
              )}
            >
              Edited ({editedCount})
            </button>

            {notSetCount === 0 && listEmployees.length > 0 && (
              <span className="ml-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>All employees have a salary</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-text-tertiary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search employees..."
                aria-label="Search employees"
                className="w-56 pl-8 pr-3 py-1.5 rounded-xl bg-card-subtle border border-border-light text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-brand-purple/20"
              />
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => setCsvMenuOpen((prev) => !prev)}
                aria-expanded={csvMenuOpen}
                className="px-3 py-1.5 rounded-xl bg-card border border-border-light hover:bg-card-subtle text-xs font-medium text-text-primary inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span>CSV Import</span>
                <ChevronDown className="w-3.5 h-3.5 text-text-secondary" />
              </button>

              {csvMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-48 rounded-xl bg-card border border-border-light shadow-lg py-1 z-20">
                  <button
                    type="button"
                    onClick={handleDownloadTemplate}
                    className="w-full px-3 py-2 text-left text-xs text-text-primary hover:bg-card-subtle flex items-center gap-2 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-text-secondary" />
                    <span>Download template</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCsvMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="w-full px-3 py-2 text-left text-xs text-text-primary hover:bg-card-subtle flex items-center gap-2 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5 text-text-secondary" />
                    <span>Upload file</span>
                  </button>
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={handleCsvFileChange}
                className="hidden"
              />
            </div>
          </div>
        </div>

        {/* Main Employee Salary Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-border-light bg-card-subtle/40 text-[11px] font-medium uppercase tracking-wider text-text-tertiary">
                <th className="py-2.5 px-5">Employee</th>
                <th className="py-2.5 px-4 text-right">Current / Change</th>
                <th className="py-2.5 px-4 text-right">Monthly Salary</th>
                <th className="py-2.5 px-4 text-right">Daily Rate</th>
                <th className="py-2.5 px-4">Last Updated</th>
                <th className="py-2.5 px-5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-light">
              {filteredEmployees.map((emp) => {
                const state = rowStates.get(emp.employeeId)!;
                const currentSalary = emp.profile.monthlySalary;
                const displaySalaryValue = state.isEdited
                  ? state.blockingError
                    ? drafts[emp.employeeId] ?? ""
                    : formatSalaryWithCommas(String(state.parsedSalary))
                  : currentSalary > 0
                  ? formatSalaryWithCommas(String(currentSalary))
                  : "";
                const liveSalary = state.blockingError ? 0 : state.parsedSalary;
                const dailyRate =
                  liveSalary > 0 && activeDivisorDays > 0
                    ? Math.round(liveSalary / activeDivisorDays)
                    : 0;
                const statusLabel = state.isEdited
                  ? "Edited"
                  : currentSalary > 0
                  ? "Set"
                  : "Not set";

                return (
                  <tr
                    key={emp.employeeId}
                    onClick={() => setDrawerEmployeeId(emp.employeeId)}
                    className={cn(
                      "cursor-pointer transition-colors hover:bg-card-subtle/50",
                      state.isEdited && "bg-brand-purple/[0.03]"
                    )}
                  >
                    {/* Employee */}
                    <td className="py-3 px-5">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-card-subtle border border-border-light flex items-center justify-center text-[11px] font-semibold text-text-secondary shrink-0">
                          {getInitials(emp.fullName)}
                        </div>
                        <div className="min-w-0">
                          <div className="font-medium text-text-primary truncate">
                            {emp.fullName}
                          </div>
                          <div className="text-[11px] text-text-tertiary truncate">
                            {emp.email}
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Current / Change */}
                    <td className="py-3 px-4 text-right tabular-nums">
                      {state.isEdited && !state.blockingError ? (
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <span className="text-text-secondary">
                            {currentSalary > 0 ? formatInr(currentSalary) : "Not set"} →{" "}
                            <span className="font-medium text-text-primary">
                              {formatInr(state.parsedSalary)}
                            </span>
                          </span>
                          {state.deltaPercent !== null && (
                            <span
                              className={cn(
                                "px-1.5 py-0.5 rounded text-[10px] font-medium border",
                                Math.abs(state.deltaPercent) > 25
                                  ? "bg-amber-50 text-amber-800 border-amber-200"
                                  : "bg-emerald-50 text-emerald-700 border-emerald-200"
                              )}
                            >
                              {state.deltaPercent > 0 ? "+" : ""}
                              {state.deltaPercent}%
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-text-secondary">
                          {currentSalary > 0 ? formatInr(currentSalary) : "—"}
                        </span>
                      )}
                    </td>

                    {/* Monthly Salary */}
                    <td
                      className="py-3 px-4 text-right"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex flex-col items-end">
                        <div className="relative w-36">
                          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary text-xs pointer-events-none">
                            ₹
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            aria-label={`Monthly salary for ${emp.fullName}`}
                            placeholder="0"
                            value={displaySalaryValue}
                            onChange={(e) =>
                              handleSalaryInputChange(emp.employeeId, e.target.value)
                            }
                            className={cn(
                              "w-full pl-6 pr-2.5 py-1.5 rounded-lg border text-right text-xs font-normal text-text-primary tabular-nums focus:outline-none focus:ring-2",
                              state.blockingError
                                ? "bg-rose-50/60 border-rose-300 focus:ring-rose-200"
                                : state.percentWarning
                                ? "bg-amber-50/50 border-amber-300 focus:ring-amber-200"
                                : "bg-card border-border-light focus:ring-brand-purple/20"
                            )}
                          />
                        </div>
                        {state.blockingError && (
                          <span className="text-[10px] text-rose-600 mt-1">
                            {state.blockingError}
                          </span>
                        )}
                        {!state.blockingError && state.percentWarning && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-amber-700 mt-1">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>{state.percentWarning}</span>
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Daily Rate */}
                    <td className="py-3 px-4 text-right tabular-nums text-text-secondary">
                      {dailyRate > 0 ? formatInr(dailyRate) : "—"}
                    </td>

                    {/* Last Updated */}
                    <td className="py-3 px-4 text-text-secondary tabular-nums">
                      {emp.profile.updatedAt || "Not configured"}
                    </td>

                    {/* Status */}
                    <td className="py-3 px-5 text-right">
                      <span
                        className={cn(
                          "inline-block px-2 py-0.5 rounded-full text-[10px] font-medium border",
                          statusLabel === "Edited"
                            ? "bg-brand-purple/10 text-brand-purple border-brand-purple/20"
                            : statusLabel === "Set"
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : "bg-amber-50 text-amber-800 border-amber-200"
                        )}
                      >
                        {statusLabel}
                      </span>
                    </td>
                  </tr>
                );
              })}

              {filteredEmployees.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-xs text-text-secondary">
                    No employees match the current filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sticky Bottom Save Bar (visible only when editedCount > 0) */}
      {editedCount > 0 && (
        <div className="sticky bottom-3 z-20 rounded-2xl bg-card border border-border-light shadow-lg px-5 py-3 flex items-center justify-between gap-4">
          <div className="text-xs text-text-secondary">
            <span className="font-medium text-text-primary">
              {editedCount} unsaved change{editedCount > 1 ? "s" : ""}
            </span>
            {blockingErrorCount > 0 && (
              <span className="ml-2 text-rose-600">
                · Fix {blockingErrorCount} invalid row{blockingErrorCount > 1 ? "s" : ""} before saving
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleDiscard}
              disabled={bulkSaving}
              className="px-3.5 py-1.5 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-xs font-medium text-text-primary cursor-pointer"
            >
              Discard
            </button>
            <button
              type="button"
              onClick={handleSaveAll}
              disabled={bulkSaving || blockingErrorCount > 0}
              className="px-4 py-1.5 rounded-xl bg-brand-purple hover:bg-brand-purple-hover disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              {bulkSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                Save {editedCount} change{editedCount > 1 ? "s" : ""}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Desktop Right Slide-Over Drawer (w-[420px]) */}
      {drawerEmployee && (() => {
        const state = rowStates.get(drawerEmployee.employeeId);
        const liveSalary =
          state && !state.blockingError
            ? state.parsedSalary
            : drawerEmployee.profile.monthlySalary;
        const dailyRate =
          liveSalary > 0 && activeDivisorDays > 0
            ? Math.round(liveSalary / activeDivisorDays)
            : 0;
        const p = drawerEmployee.profile;

        return (
          <div
            className="fixed inset-0 z-40 flex justify-end bg-black/20"
            onClick={() => setDrawerEmployeeId(null)}
          >
            <aside
              aria-label={`${drawerEmployee.fullName} salary details`}
              onClick={(e) => e.stopPropagation()}
              className="w-[420px] h-full bg-card border-l border-border-light shadow-2xl flex flex-col"
            >
              <div className="px-5 py-4 border-b border-border-light flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-card-subtle border border-border-light flex items-center justify-center text-xs font-semibold text-text-secondary shrink-0">
                    {getInitials(drawerEmployee.fullName)}
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-text-primary truncate">
                      {drawerEmployee.fullName}
                    </h3>
                    <p className="text-[11px] text-text-tertiary truncate">
                      {drawerEmployee.designation} ·{" "}
                      {normalizePayrollDepartmentLabel(drawerEmployee.department)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerEmployeeId(null)}
                  aria-label="Close details drawer"
                  className="p-1.5 rounded-lg text-text-tertiary hover:text-text-primary hover:bg-card-subtle cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-5 overflow-y-auto flex-1 text-xs">
                {/* Active Divisor Daily Rate Formula */}
                <div className="p-4 rounded-xl bg-card-subtle/60 border border-border-light space-y-1.5">
                  <p className="text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                    {activePolicyPreview.rateLabel} Formula
                  </p>
                  <p className="text-sm font-semibold text-text-primary tabular-nums">
                    {liveSalary > 0
                      ? `${formatInr(liveSalary)} ÷ ${activeDivisorDays} = ${formatInr(dailyRate)}/day`
                      : "Salary not configured"}
                  </p>
                  <p className="text-[11px] text-text-secondary">
                    Used to compute earned salary for worked and paid leave days.
                  </p>
                </div>

                {/* Payout Details */}
                <div className="p-4 rounded-xl border border-border-light space-y-2.5">
                  <p className="text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                    Payout Details
                  </p>
                  <div className="flex justify-between gap-2">
                    <span className="text-text-secondary">Payment Method</span>
                    <span className="font-medium text-text-primary">
                      {p.paymentMethod === "net_banking"
                        ? "Net Banking"
                        : p.paymentMethod === "payout_link"
                        ? "Payout Link"
                        : "UPI"}
                    </span>
                  </div>
                  {p.paymentMethod === "net_banking" && (
                    <>
                      <div className="flex justify-between gap-2">
                        <span className="text-text-secondary">Bank</span>
                        <span className="font-medium text-text-primary">
                          {p.bankName || "Not recorded"}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-text-secondary">Account</span>
                        <span className="font-medium text-text-primary tabular-nums">
                          {p.maskedAccount || "••••"}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-text-secondary">IFSC / Rail</span>
                        <span className="font-medium text-text-primary tabular-nums">
                          {p.ifsc || "—"} · {p.netBankingRail || "IMPS"}
                        </span>
                      </div>
                    </>
                  )}
                  {p.paymentMethod === "upi" && (
                    <div className="flex justify-between gap-2">
                      <span className="text-text-secondary">UPI ID</span>
                      <span className="font-medium text-text-primary">
                        {p.upiIdMasked || "UPI"}
                      </span>
                    </div>
                  )}
                  {p.paymentMethod === "payout_link" && (
                    <div className="flex justify-between gap-2">
                      <span className="text-text-secondary">Contact</span>
                      <span className="font-medium text-text-primary">
                        {p.payoutLinkContactMasked || "Masked"}
                      </span>
                    </div>
                  )}
                </div>

                {/* Update History */}
                <div className="p-4 rounded-xl border border-border-light space-y-2">
                  <p className="text-[10px] font-medium uppercase tracking-wider text-text-tertiary">
                    Update History
                  </p>
                  <div className="flex justify-between gap-2">
                    <span className="text-text-secondary">Last Updated</span>
                    <span className="font-medium text-text-primary tabular-nums">
                      {p.updatedAt || "Not configured"}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-text-secondary">Current Saved Salary</span>
                    <span className="font-medium text-text-primary tabular-nums">
                      {p.monthlySalary > 0 ? formatInr(p.monthlySalary) : "Not set"}
                    </span>
                  </div>
                </div>
              </div>
            </aside>
          </div>
        );
      })()}

      {/* CSV Import Preview Modal */}
      <Modal
        open={csvModalOpen}
        onOpenChange={setCsvModalOpen}
        title="Bulk Salary CSV Import"
        description="Review parsed rows (email,monthly_salary[,payment_method]) before saving."
        className="max-w-2xl"
      >
        <div className="space-y-4 text-xs">
          <textarea
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder={"email,monthly_salary,payment_method\naadhithya@zenxea.com,35000,net_banking"}
            className="w-full px-3 py-2 rounded-xl bg-card-subtle border border-border-light font-mono text-[11px] text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple/20"
          />

          {csvPreviewRows.length > 0 && (
            <div className="rounded-xl border border-border-light overflow-hidden">
              <div className="px-3 py-2 bg-card-subtle border-b border-border-light flex items-center justify-between font-medium">
                <span>Validation Preview ({csvPreviewRows.length} rows)</span>
                <span className="text-text-secondary">
                  {csvPreviewRows.filter((r) => r.valid).length} valid ·{" "}
                  {csvPreviewRows.filter((r) => !r.valid).length} invalid
                </span>
              </div>
              <div className="max-h-52 overflow-y-auto">
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead>
                    <tr className="border-b border-border-light text-text-tertiary">
                      <th className="py-1.5 px-3">Row</th>
                      <th className="py-1.5 px-3">Employee / Email</th>
                      <th className="py-1.5 px-3">Salary</th>
                      <th className="py-1.5 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-light">
                    {csvPreviewRows.map((row) => (
                      <tr key={`${row.rowNumber}-${row.email}`}>
                        <td className="py-1.5 px-3 tabular-nums">#{row.rowNumber}</td>
                        <td className="py-1.5 px-3">
                          <div className="font-medium text-text-primary">
                            {row.fullName || row.email}
                          </div>
                          {row.fullName && (
                            <div className="text-[10px] text-text-tertiary">{row.email}</div>
                          )}
                        </td>
                        <td className="py-1.5 px-3 tabular-nums">
                          {row.monthlySalary > 0 ? formatInr(row.monthlySalary) : "—"}
                        </td>
                        <td className="py-1.5 px-3">
                          {row.valid ? (
                            <span className="text-emerald-700 font-medium">Valid</span>
                          ) : (
                            <span className="text-rose-600 font-medium">{row.error}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCsvModalOpen(false)}
              className="px-4 py-2 rounded-xl bg-card-subtle border border-border-light font-medium text-text-primary cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleCsvCommit}
              disabled={csvSaving || csvPreviewRows.filter((r) => r.valid).length === 0}
              className="px-4 py-2 rounded-xl bg-brand-purple hover:bg-brand-purple-hover disabled:opacity-50 text-white font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              {csvSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Commit Valid Rows</span>
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
