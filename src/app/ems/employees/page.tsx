"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell, useAppSession } from "@/components/shell/app-shell";
import { EmsNavigationHeader } from "@/features/ems/components/ems-navigation-header";
import { DeleteEmployeeModal } from "@/components/employees/delete-employee-modal";
import {
  Users,
  Search,
  Download,
  Building2,
  Briefcase,
  Mail,
  ExternalLink,
  Plus,
  Shield,
  AlertTriangle,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export default function EmsEmployeesPage() {
  const router = useRouter();
  const { userRole, userId, isLoaded } = useAppSession();
  const [employees, setEmployees] = React.useState<any[]>([]);
  const [departments, setDepartments] = React.useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = React.useState(true);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState("");
  const [selectedDept, setSelectedDept] = React.useState("all");
  const [selectedCategory, setSelectedCategory] = React.useState("all");
  const [deleteTarget, setDeleteTarget] = React.useState<{
    id: string;
    full_name?: string | null;
    email?: string | null;
  } | null>(null);
  const [deletingEmployee, setDeletingEmployee] = React.useState(false);

  const loadEmployees = React.useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const params = new URLSearchParams();
      if (search) params.set("search", search);
      if (selectedDept !== "all") params.set("departmentId", selectedDept);
      if (selectedCategory !== "all") params.set("category", selectedCategory);

      const res = await fetch(`/api/employees?${params.toString()}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error || `Failed to load workforce directory (${res.status})`;
        setErrorMessage(msg);
        setEmployees([]);
        toast.error(msg);
        return;
      }

      const list = Array.isArray(data?.employees) ? data.employees : [];
      setEmployees(list);
      setDepartments((prev) => {
        const map = new Map<string, string>(prev.map((d) => [d.id, d.name]));
        list.forEach((e: any) => {
          if (e.departments?.id && e.departments?.name) {
            map.set(e.departments.id, e.departments.name);
          }
        });
        return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
      });
    } catch (err: any) {
      const msg = err?.message || "Failed to load workforce directory";
      setErrorMessage(msg);
      setEmployees([]);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  }, [search, selectedDept, selectedCategory]);

  React.useEffect(() => {
    loadEmployees();
  }, [loadEmployees]);

  const hasActiveFilters = Boolean(
    search.trim() || selectedDept !== "all" || selectedCategory !== "all"
  );

  return (
    <AppShell>
      <div className="space-y-6 w-full max-w-7xl min-w-0 mx-auto">
        <EmsNavigationHeader />

        {/* Toolbar */}
        <div className="p-4 rounded-2xl bg-card/60 backdrop-blur-md border border-border-light shadow-sm w-full min-w-0 max-w-full flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-1 flex-wrap items-center gap-2.5 w-full min-w-0">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-text-muted absolute left-3.5 top-3" />
              <input
                type="text"
                placeholder="Search by name, ID (e.g. ZX-EMP-001), designation..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full min-w-0 pl-9 pr-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs text-text-primary focus:ring-2 focus:ring-brand-purple/20 focus:border-brand-purple"
              />
            </div>

            <select
              aria-label="Filter by department"
              value={selectedDept}
              onChange={(e) => setSelectedDept(e.target.value)}
              className="min-w-0 max-w-full px-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs text-text-primary"
            >
              <option value="all">All Departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by category"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="min-w-0 max-w-full px-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs text-text-primary"
            >
              <option value="all">All Categories</option>
              <option value="full_time">Full-Time</option>
              <option value="intern">Intern</option>
              <option value="contract">Contract</option>
              <option value="part_time">Part-Time</option>
            </select>
          </div>

          <Link
            href="/ems/employees/new"
            className="px-4 py-2 rounded-xl text-xs font-bold bg-brand-purple text-white hover:bg-brand-purple/90 shrink-0 whitespace-nowrap inline-flex items-center justify-center gap-1.5 shadow-sm w-full sm:w-auto lg:w-auto self-end lg:self-auto"
          >
            <Plus className="w-3.5 h-3.5" />
            New Employee
          </Link>
        </div>

        {/* Inline Error Banner */}
        {errorMessage && (
          <div
            role="alert"
            className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-medium"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-500" />
              <span>{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={loadEmployees}
              className="px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-rose-500/30 text-rose-600 dark:text-rose-300 font-semibold hover:bg-rose-500/10 inline-flex items-center gap-1.5 self-start sm:self-auto"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          </div>
        )}

        {/* Employees Table */}
        {loading ? (
          <div className="h-64 rounded-3xl bg-card/40 border border-border-light animate-pulse" />
        ) : (
          <div className="w-full min-w-0 max-w-full rounded-3xl bg-card/60 backdrop-blur-md border border-border-light overflow-hidden shadow-sm">
            <div className="w-full min-w-0 overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-border-light text-text-muted bg-card-subtle/50 font-bold uppercase tracking-wider">
                    <th className="px-3 py-3 lg:px-4 whitespace-nowrap">Employee</th>
                    <th className="px-3 py-3 lg:px-4 whitespace-nowrap">ID</th>
                    <th className="px-3 py-3 lg:px-4 whitespace-nowrap">Department & Title</th>
                    <th className="px-3 py-3 lg:px-4 whitespace-nowrap">Category</th>
                    <th className="px-3 py-3 lg:px-4 whitespace-nowrap">Role</th>
                    <th className="px-3 py-3 lg:px-4 whitespace-nowrap">Status</th>
                    <th className="px-3 py-3 lg:px-4 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-light/40">
                  {employees.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-14 px-6 text-center">
                        <div className="max-w-sm mx-auto space-y-2.5">
                          <Users className="w-9 h-9 text-text-muted mx-auto opacity-60" />
                          <h3 className="text-sm font-semibold text-text-primary">No employees found</h3>
                          <p className="text-xs text-text-secondary">
                            {errorMessage
                              ? "Workforce records could not be loaded. Check your permissions or try retrying."
                              : hasActiveFilters
                              ? "No employees match your current search or filter criteria."
                              : "No active employees are listed yet. Provision an employee to get started."}
                          </p>
                          <div className="pt-2 flex items-center justify-center gap-2">
                            {hasActiveFilters && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSearch("");
                                  setSelectedDept("all");
                                  setSelectedCategory("all");
                                }}
                                className="px-3.5 py-1.5 rounded-lg bg-card-subtle hover:bg-card border border-border-light text-xs font-semibold text-text-primary"
                              >
                                Clear filters
                              </button>
                            )}
                            <Link
                              href="/ems/employees/new"
                              className="px-3.5 py-1.5 rounded-lg bg-brand-purple text-white hover:bg-brand-purple/90 text-xs font-bold inline-flex items-center gap-1"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              New Employee
                            </Link>
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    employees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-card-subtle/40 transition-colors">
                      <td className="px-3 py-3 lg:px-4">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 lg:w-9 lg:h-9 rounded-xl bg-brand-purple/10 border border-brand-purple/20 flex items-center justify-center font-bold text-xs text-brand-purple shrink-0">
                            {emp.full_name?.slice(0, 2).toUpperCase() || "ZX"}
                          </div>
                          <div className="min-w-0 max-w-[180px] xl:max-w-[220px]">
                            <p className="font-bold text-text-primary truncate">{emp.full_name}</p>
                            <p className="text-[11px] text-text-muted truncate">{emp.email}</p>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-3 lg:px-4 font-mono font-semibold text-brand-purple whitespace-nowrap">
                        {emp.employee_number || emp.id.slice(0, 8)}
                      </td>

                      <td className="px-3 py-3 lg:px-4 min-w-[130px] max-w-[180px]">
                        <p className="font-semibold text-text-primary truncate">{emp.job_titles?.title_name || "Specialist"}</p>
                        <p className="text-[11px] text-text-muted truncate">{emp.departments?.name || "General"}</p>
                      </td>

                      <td className="px-3 py-3 lg:px-4 whitespace-nowrap">
                        <span
                          className={cn(
                            "text-[10px] font-bold px-2 py-0.5 rounded-full border uppercase tracking-wider whitespace-nowrap",
                            emp.employment_category === "intern"
                              ? "bg-amber-500/10 text-amber-500 border-amber-500/20"
                              : emp.employment_category === "contract"
                              ? "bg-purple-500/10 text-purple-500 border-purple-500/20"
                              : "bg-lime/20 text-black border-lime/40"
                          )}
                        >
                          {emp.employment_category?.replace("_", " ") || "Full-Time"}
                        </span>
                      </td>

                      <td className="px-3 py-3 lg:px-4 whitespace-nowrap">
                        <span
                          className={cn(
                            "font-bold text-xs px-2.5 py-1 rounded-lg inline-flex items-center tracking-tight whitespace-nowrap",
                            (emp.role || "").toLowerCase() === "admin"
                              ? "bg-purple-500/10 text-purple-600 border border-purple-500/20"
                              : (emp.role || "").toLowerCase() === "hr"
                              ? "bg-indigo-500/10 text-indigo-600 border border-indigo-500/20"
                              : (emp.role || "").toLowerCase() === "manager"
                              ? "bg-blue-500/10 text-blue-600 border border-blue-500/20"
                              : (emp.role || "").toLowerCase() === "team_lead"
                              ? "bg-amber-500/10 text-amber-600 border border-amber-500/20"
                              : "bg-slate-500/10 text-slate-600 border border-slate-500/20"
                          )}
                        >
                          {(emp.role || "").toLowerCase() === "admin"
                            ? "Super Admin"
                            : (emp.role || "").toLowerCase() === "hr"
                            ? "HR Lead"
                            : (emp.role || "").toLowerCase() === "manager"
                            ? "Team Manager"
                            : (emp.role || "").toLowerCase() === "team_lead"
                            ? "Team Lead"
                            : "Employee"}
                        </span>
                      </td>

                      <td className="px-3 py-3 lg:px-4 whitespace-nowrap">
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-lime/20 text-black border border-lime/40 uppercase whitespace-nowrap">
                          {emp.status || "Active"}
                        </span>
                      </td>

                      <td className="px-3 py-3 lg:px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5 flex-wrap xl:flex-nowrap">
                          <Link
                            href={`/employees/${emp.id}`}
                            className="px-2.5 py-1.5 rounded-xl bg-card-subtle hover:bg-brand-purple/10 border border-border-light text-brand-purple font-semibold text-xs inline-flex items-center gap-1 transition-all whitespace-nowrap"
                          >
                            360° Profile
                            <ExternalLink className="w-3 h-3" />
                          </Link>
                          {isLoaded && userRole === "admin" && userId !== emp.id && (
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteTarget({
                                  id: emp.id,
                                  full_name: emp.full_name,
                                  email: emp.email,
                                })
                              }
                              className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 hover:bg-rose-500/10 border border-rose-500/30 text-rose-600 font-semibold text-xs inline-flex items-center gap-1 transition-all cursor-pointer whitespace-nowrap"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete Employee
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <DeleteEmployeeModal
          open={Boolean(deleteTarget)}
          employee={deleteTarget}
          deleting={deletingEmployee}
          onClose={() => {
            if (!deletingEmployee) setDeleteTarget(null);
          }}
          onConfirm={async () => {
            if (!deleteTarget) return;
            setDeletingEmployee(true);
            try {
              const res = await fetch(`/api/employees/${encodeURIComponent(deleteTarget.id)}`, {
                method: "DELETE",
              });
              const data = await res.json().catch(() => ({}));
              if (!res.ok || !data?.success) {
                throw new Error(data?.error || "Failed to delete employee");
              }
              toast.success(`${deleteTarget.full_name || "Employee"} permanently deleted.`);
              setDeleteTarget(null);
              await loadEmployees();
              router.refresh();
            } catch (err: any) {
              toast.error(err?.message || "Failed to delete employee");
            } finally {
              setDeletingEmployee(false);
            }
          }}
        />
      </div>
    </AppShell>
  );
}
