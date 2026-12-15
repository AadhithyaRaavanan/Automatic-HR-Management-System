"use client";

import * as React from "react";
import Link from "next/link";
import { AppShell, useAppSession } from "@/components/shell/app-shell";
import { EmsNavigationHeader } from "@/features/ems/components/ems-navigation-header";
import {
  GitPullRequest,
  Building2,
  Network,
  Users,
  ChevronDown,
  ChevronRight,
  UserCheck,
  Briefcase,
  ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  buildOrganizationTreeData,
  getEmployeeDisplayRole,
  type OrgEmployee,
} from "@/features/ems/organization-tree";

function StaffMemberList({
  staff,
  emptyLabel = "No staff assigned to this department yet.",
}: {
  staff: OrgEmployee[];
  emptyLabel?: string;
}) {
  if (staff.length === 0) {
    return (
      <div className="px-3 py-2.5 rounded-xl bg-card/60 border border-dashed border-border-light text-[11px] text-text-muted">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {staff.map((emp) => {
        const displayName = emp.full_name?.trim() || emp.email?.trim() || "Unnamed Employee";
        const displayRole = getEmployeeDisplayRole(emp);
        const statusText = emp.status?.trim();

        return (
          <div
            key={emp.id}
            className="px-3 py-2.5 rounded-xl bg-card border border-border-light flex flex-wrap items-center justify-between gap-2 text-xs min-w-0"
          >
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="w-7 h-7 rounded-lg bg-brand-purple/10 text-brand-purple flex items-center justify-center shrink-0">
                <UserCheck className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <Link
                  href={`/employees/${emp.id}`}
                  className="font-semibold text-text-primary hover:text-brand-purple transition-colors inline-flex items-center gap-1 truncate"
                >
                  <span className="truncate">{displayName}</span>
                  <ExternalLink className="w-3 h-3 opacity-50 shrink-0" />
                </Link>
                <div className="flex items-center gap-1.5 text-[11px] text-text-muted truncate">
                  <Briefcase className="w-3 h-3 shrink-0" />
                  <span className="truncate">{displayRole}</span>
                </div>
              </div>
            </div>

            {statusText && (
              <span
                className={cn(
                  "px-2 py-0.5 rounded-full text-[10px] font-semibold capitalize shrink-0 whitespace-nowrap border",
                  statusText.toLowerCase() === "active"
                    ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/20"
                    : "bg-card-subtle text-text-muted border-border-light"
                )}
              >
                {statusText}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function EmsOrganizationTreeContent() {
  const { organizationName } = useAppSession();
  const orgDisplayName = organizationName?.trim() || "Organization";
  const orgInitials = React.useMemo(() => {
    const words = orgDisplayName.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return `${words[0][0]}${words[1][0]}`.toUpperCase();
    }
    return orgDisplayName.slice(0, 2).toUpperCase() || "OR";
  }, [orgDisplayName]);

  const [departments, setDepartments] = React.useState<any[]>([]);
  const [teams, setTeams] = React.useState<any[]>([]);
  const [employees, setEmployees] = React.useState<any[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [expandedDepts, setExpandedDepts] = React.useState<Record<string, boolean>>({});

  React.useEffect(() => {
    async function loadTree() {
      try {
        const [dRes, tRes, eRes] = await Promise.all([
          fetch("/api/admin/departments"),
          fetch("/api/ems/teams"),
          fetch("/api/employees"),
        ]);
        const dJson = await dRes.json();
        const tJson = await tRes.json();
        const eJson = await eRes.json();
        if (dJson.departments) {
          setDepartments(dJson.departments);
          // Expand all by default
          const exp: Record<string, boolean> = { __unassigned__: true };
          dJson.departments.forEach((d: any) => (exp[d.id] = true));
          setExpandedDepts(exp);
        } else {
          setExpandedDepts({ __unassigned__: true });
        }
        if (tJson.teams) setTeams(tJson.teams);
        if (eJson.employees) setEmployees(eJson.employees);
      } catch {
        toast.error("Failed to load organization hierarchy");
      } finally {
        setLoading(false);
      }
    }
    loadTree();
  }, []);

  const toggleDept = (id: string) => {
    setExpandedDepts((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const {
    topLevelDepts,
    childDeptsByParent,
    teamsByDept,
    employeesByDept,
    unassignedEmployees,
  } = React.useMemo(
    () => buildOrganizationTreeData(departments, teams, employees),
    [departments, teams, employees]
  );

  return (
      <div className="space-y-6 w-full max-w-7xl min-w-0 mx-auto">
        <EmsNavigationHeader />

        <div>
          <h2 className="text-base font-bold text-text-primary">
            {orgDisplayName} Organizational Hierarchy
          </h2>
          <p className="text-xs text-text-secondary mt-0.5">
            Interactive reporting tree visualizing departments, subdepartments, teams, and staff.
          </p>
        </div>

        {/* Tree Container */}
        {loading ? (
          <div className="h-64 rounded-3xl bg-card/40 border border-border-light animate-pulse" />
        ) : (
          <div className="p-4 sm:p-6 rounded-3xl bg-card/60 backdrop-blur-md border border-border-light shadow-sm space-y-6 w-full min-w-0 max-w-full">
            {/* Root Node */}
            <div className="p-4 rounded-xl bg-card border border-border-light flex flex-wrap items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-card-subtle border border-border-light text-text-secondary flex items-center justify-center font-medium text-xs shrink-0">
                  {orgInitials}
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-text-primary truncate">
                    {orgDisplayName} Headquarters
                  </h3>
                  <p className="text-xs text-text-secondary truncate">Organization root</p>
                </div>
              </div>
              <span className="text-xs font-medium px-2 py-0.5 rounded-md bg-card-subtle text-text-secondary border border-border-light shrink-0 whitespace-nowrap">
                {employees.length} employees
              </span>
            </div>

            {/* Departments Sub-tree */}
            <div className="space-y-4 pl-3 sm:pl-4 border-l-2 border-dashed border-border-light ml-2 sm:ml-5 min-w-0">
              {topLevelDepts.map((dept) => {
                const childDepts = childDeptsByParent[dept.id] || [];
                const deptTeams = teamsByDept[dept.id] || [];
                const deptEmps = employeesByDept[dept.id] || [];
                const subDeptEmpCount = childDepts.reduce(
                  (sum, sub) => sum + (employeesByDept[sub.id]?.length || 0),
                  0
                );
                const totalDeptStaffCount = deptEmps.length + subDeptEmpCount;
                const isExpanded = Boolean(expandedDepts[dept.id]);

                return (
                  <div key={dept.id} className="space-y-3 min-w-0">
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={isExpanded}
                      onClick={() => toggleDept(dept.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          toggleDept(dept.id);
                        }
                      }}
                      className="p-3.5 sm:p-4 rounded-2xl bg-card-subtle hover:bg-card-subtle/80 border border-border-light cursor-pointer flex flex-wrap items-center justify-between gap-2 transition-all min-w-0"
                    >
                      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-brand-purple shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-text-muted shrink-0" />
                        )}
                        <Building2 className="w-4 h-4 text-brand-purple shrink-0" />
                        <div className="min-w-0 truncate">
                          <span className="font-bold text-xs text-text-primary">{dept.name}</span>
                          {dept.code && (
                            <span className="text-[11px] text-text-muted font-mono ml-2">({dept.code})</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 text-xs shrink-0 flex-wrap">
                        <span className="text-text-muted">Head:</span>
                        <span className="font-semibold text-text-primary">
                          {dept.name === "HR Consultancy"
                            ? "Internal HR Manager"
                            : dept.head?.full_name || "Vacant"}
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-brand-purple/10 text-brand-purple text-[10px] font-bold whitespace-nowrap">
                          {totalDeptStaffCount} Staff
                        </span>
                      </div>
                    </div>

                    {/* Children: Subdepartments, Teams & Staff */}
                    {isExpanded && (
                      <div className="pl-3 sm:pl-6 border-l-2 border-border-light/60 space-y-3 ml-2 sm:ml-4 min-w-0">
                        {/* Child Departments (e.g. SEO) */}
                        {childDepts.map((sub) => {
                          const subEmps = employeesByDept[sub.id] || [];
                          return (
                            <div key={sub.id} className="space-y-2 min-w-0">
                              <div className="p-3.5 rounded-2xl bg-card border border-cyan-500/30 flex flex-wrap items-center justify-between gap-2 text-xs min-w-0">
                                <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                                  <span className="w-2 h-2 rounded-full bg-cyan-500 shrink-0" />
                                  <span className="font-bold text-text-primary truncate">{sub.name} (Subdepartment)</span>
                                  {sub.code && (
                                    <span className="font-mono text-[10px] text-cyan-600 bg-cyan-500/10 px-1.5 py-0.5 rounded shrink-0">
                                      {sub.code}
                                    </span>
                                  )}
                                </div>
                                <span className="font-mono text-text-muted shrink-0 whitespace-nowrap">{subEmps.length} Employees</span>
                              </div>
                              {subEmps.length > 0 && (
                                <div className="pl-3 sm:pl-5 border-l border-border-light/60 ml-2">
                                  <StaffMemberList staff={subEmps} />
                                </div>
                              )}
                            </div>
                          );
                        })}

                        {/* Operational Teams */}
                        {deptTeams.map((team) => (
                          <div
                            key={team.id}
                            className="p-3 rounded-2xl bg-card border border-border-light flex flex-wrap items-center justify-between gap-2 text-xs min-w-0"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Network className="w-3.5 h-3.5 text-brand-cyan shrink-0" />
                              <span className="font-semibold text-text-primary truncate">{team.name}</span>
                            </div>
                            <span className="text-text-muted shrink-0">
                              Lead: <strong className="text-text-primary">{team.team_lead?.full_name || "Vacant"}</strong>
                            </span>
                          </div>
                        ))}

                        {/* Direct Department Staff */}
                        <StaffMemberList
                          staff={deptEmps}
                          emptyLabel={
                            childDepts.length > 0 || deptTeams.length > 0
                              ? "No direct staff assigned at top level."
                              : "No staff assigned to this department yet."
                          }
                        />
                      </div>
                    )}
                  </div>
                );
              })}

              {unassignedEmployees.length > 0 && (
                <div className="space-y-3 min-w-0">
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={Boolean(expandedDepts.__unassigned__)}
                    onClick={() => toggleDept("__unassigned__")}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleDept("__unassigned__");
                      }
                    }}
                    className="p-3.5 sm:p-4 rounded-2xl bg-card-subtle hover:bg-card-subtle/80 border border-dashed border-border-light cursor-pointer flex flex-wrap items-center justify-between gap-2 transition-all min-w-0"
                  >
                    <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
                      {expandedDepts.__unassigned__ ? (
                        <ChevronDown className="w-4 h-4 text-text-muted shrink-0" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-text-muted shrink-0" />
                      )}
                      <Users className="w-4 h-4 text-text-secondary shrink-0" />
                      <div className="min-w-0 truncate">
                        <span className="font-bold text-xs text-text-primary">Unassigned / Other Staff</span>
                        <span className="text-[11px] text-text-muted ml-2">No department linked</span>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-card text-text-secondary border border-border-light text-[10px] font-bold whitespace-nowrap">
                      {unassignedEmployees.length} Staff
                    </span>
                  </div>

                  {expandedDepts.__unassigned__ && (
                    <div className="pl-3 sm:pl-6 border-l-2 border-border-light/60 space-y-2 ml-2 sm:ml-4 min-w-0">
                      <StaffMemberList staff={unassignedEmployees} />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
  );
}

export default function EmsOrganizationTreePage() {
  return (
    <AppShell>
      <EmsOrganizationTreeContent />
    </AppShell>
  );
}
