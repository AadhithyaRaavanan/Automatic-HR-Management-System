"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AppShell, useAppSession } from "@/components/shell/app-shell";
import { cn } from "@/lib/utils";
import { canManagePayroll } from "@/features/payroll/mock-data";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";
import type { PayrollPolicyConfig } from "@/features/payroll/engine/types";
import { PayProfilesTab } from "@/features/payroll/components/pay-profiles-tab";
import { PayrollRunsTab } from "@/features/payroll/components/payroll-runs-tab";
import { MyPayslipsView } from "@/features/payroll/components/my-payslips-view";
import { RetentionCreditsTab } from "@/features/payroll/components/retention-credits-tab";
import { AlertTriangle, Award, FileText, PlayCircle, RefreshCw, UserCog, Wallet } from "lucide-react";

type PayrollTab = "profiles" | "runs" | "my_payslips" | "retention_credits";

export default function PayrollPage() {
  return (
    <AppShell>
      <React.Suspense
        fallback={
          <div className="max-w-7xl mx-auto space-y-5">
            <div className="h-10 w-60 rounded-xl bg-card-subtle animate-pulse" />
            <div className="h-44 rounded-2xl bg-card-subtle animate-pulse" />
          </div>
        }
      >
        <PayrollWorkspace />
      </React.Suspense>
    </AppShell>
  );
}

function findScrollableAncestor(node: HTMLElement | null): HTMLElement | null {
  let current = node?.parentElement || null;
  while (current) {
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      current.scrollHeight > current.clientHeight
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return (document.scrollingElement as HTMLElement | null) || document.documentElement;
}

function PayrollWorkspace() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { userId, userRole, organizationId, isLoaded } = useAppSession();
  const isAdminOrHr = canManagePayroll(userRole);
  const workspaceRef = React.useRef<HTMLDivElement | null>(null);
  const pendingScrollRef = React.useRef<{
    container: HTMLElement | null;
    top: number;
    winX: number;
    winY: number;
  } | null>(null);

  const tabParam = searchParams.get("tab");
  const empParam = searchParams.get("employee") || searchParams.get("employee_id");
  const rawMonthParam = searchParams.get("month");
  const monthParam = /^\d{4}-\d{2}$/.test(rawMonthParam || "") ? rawMonthParam! : "2026-11";
  const rawDetailTabParam = searchParams.get("detailTab");
  const detailTabParam: "summary" | "leave" | "notifications" | "audit" =
    rawDetailTabParam === "leave" ||
    rawDetailTabParam === "notifications" ||
    rawDetailTabParam === "audit"
      ? rawDetailTabParam
      : "summary";

  const [activeTab, setActiveTab] = React.useState<PayrollTab>(() => {
    if (
      tabParam === "profiles" ||
      tabParam === "runs" ||
      tabParam === "my_payslips" ||
      tabParam === "retention_credits"
    ) {
      return tabParam;
    }
    return isAdminOrHr ? "runs" : "my_payslips";
  });
  const [retentionTabVisible, setRetentionTabVisible] = React.useState<boolean>(
    () => userRole === "admin"
  );
  const [retentionEligibilityChecked, setRetentionEligibilityChecked] = React.useState<boolean>(
    () => userRole === "admin"
  );
  const [selectedMonthKey, setSelectedMonthKey] = React.useState<string>(monthParam);
  const [drawerOpen, setDrawerOpen] = React.useState<boolean>(() => Boolean(empParam));
  const [detailTab, setDetailTab] = React.useState<"summary" | "leave" | "notifications" | "audit">(
    detailTabParam
  );
  const didResolveInitialTabRef = React.useRef(false);
  const lastObservedTabParamRef = React.useRef<string | null>(tabParam);

  React.useLayoutEffect(() => {
    const snap = pendingScrollRef.current;
    if (!snap) return;
    pendingScrollRef.current = null;

    const restore = () => {
      if (snap.container && snap.container.scrollTop !== snap.top) {
        snap.container.scrollTop = snap.top;
      }
      if (window.scrollX !== snap.winX || window.scrollY !== snap.winY) {
        window.scrollTo({ top: snap.winY, left: snap.winX, behavior: "auto" });
      }
    };

    restore();
    const rafId = window.requestAnimationFrame(restore);
    return () => window.cancelAnimationFrame(rafId);
  }, [activeTab]);

  const [employees, setEmployees] = React.useState<DirectoryPayrollEmployee[]>([]);
  const [activePolicy, setActivePolicy] = React.useState<Partial<PayrollPolicyConfig>>({});
  const [selectedEmployeeId, setSelectedEmployeeId] = React.useState<string>("");
  const [dirLoading, setDirLoading] = React.useState<boolean>(false);
  const [migrationPending, setMigrationPending] = React.useState<boolean>(false);
  const [directoryError, setDirectoryError] = React.useState<string | null>(null);

  const buildCleanedUrlParams = React.useCallback(
    (nextTab: PayrollTab) => {
      const next = new URLSearchParams(searchParams.toString());
      // Strip stray bare tab keys such as `?tab=runs&retention_credits`
      for (const tabKey of ["profiles", "runs", "my_payslips", "retention_credits"]) {
        if (next.has(tabKey) && !next.get(tabKey)) {
          next.delete(tabKey);
        }
      }
      next.set("tab", nextTab);
      if (nextTab === "runs") {
        next.set("month", selectedMonthKey);
        if (drawerOpen && selectedEmployeeId) {
          next.set("employee", selectedEmployeeId);
          next.delete("employee_id");
          if (detailTab !== "summary") {
            next.set("detailTab", detailTab);
          } else {
            next.delete("detailTab");
          }
        } else {
          next.delete("employee");
          next.delete("employee_id");
          next.delete("detailTab");
        }
      } else {
        if (nextTab === "retention_credits" && selectedMonthKey) {
          next.set("month", selectedMonthKey);
        }
        next.delete("employee");
        next.delete("employee_id");
        next.delete("detailTab");
      }
      return next;
    },
    [searchParams, selectedMonthKey, drawerOpen, selectedEmployeeId, detailTab]
  );

  const handleTabChange = React.useCallback(
    (nextTab: PayrollTab) => {
      if (nextTab === activeTab) return;
      if (typeof window !== "undefined") {
        const container = findScrollableAncestor(workspaceRef.current);
        pendingScrollRef.current = {
          container,
          top: container ? container.scrollTop : 0,
          winX: window.scrollX,
          winY: window.scrollY,
        };
      }
      setActiveTab(nextTab);
      if (pathname) {
        const nextStr = buildCleanedUrlParams(nextTab).toString();
        if (nextStr !== searchParams.toString()) {
          router.replace(`${pathname}?${nextStr}`, { scroll: false });
        }
      }
    },
    [activeTab, pathname, buildCleanedUrlParams, searchParams, router]
  );

  // Sync external URL ?tab= changes (initial load or browser back/forward) -> state
  React.useEffect(() => {
    if (!isLoaded) return;
    const isInitial = !didResolveInitialTabRef.current;
    const tabParamChanged = tabParam !== lastObservedTabParamRef.current;
    lastObservedTabParamRef.current = tabParam;

    if (!isAdminOrHr) {
      if (tabParam === "retention_credits" && (!retentionEligibilityChecked || retentionTabVisible)) {
        if (activeTab !== "retention_credits") setActiveTab("retention_credits");
      } else if (retentionEligibilityChecked && !retentionTabVisible && activeTab === "retention_credits") {
        setActiveTab("my_payslips");
      } else if (isInitial || (tabParamChanged && tabParam !== "retention_credits")) {
        setActiveTab("my_payslips");
      }
      didResolveInitialTabRef.current = true;
      return;
    }

    if (isInitial || tabParamChanged) {
      didResolveInitialTabRef.current = true;
      if (
        tabParam === "profiles" ||
        tabParam === "runs" ||
        tabParam === "my_payslips" ||
        tabParam === "retention_credits"
      ) {
        if (activeTab !== tabParam) setActiveTab(tabParam);
        return;
      }
      if (isInitial) {
        setActiveTab("runs");
      }
    }
  }, [
    isLoaded,
    isAdminOrHr,
    tabParam,
    retentionTabVisible,
    retentionEligibilityChecked,
    activeTab,
  ]);

  // Sync drawer/month/cleaned query state -> URL without bouncing tab state
  React.useEffect(() => {
    if (!isLoaded || !pathname || !didResolveInitialTabRef.current) return;
    if (
      (tabParam === "profiles" ||
        tabParam === "runs" ||
        tabParam === "my_payslips" ||
        tabParam === "retention_credits") &&
      activeTab !== tabParam
    ) {
      return;
    }
    if (!isAdminOrHr && activeTab === "retention_credits" && !retentionEligibilityChecked) {
      return;
    }
    const nextStr = buildCleanedUrlParams(activeTab).toString();
    if (nextStr !== searchParams.toString()) {
      router.replace(`${pathname}?${nextStr}`, { scroll: false });
    }
  }, [
    isLoaded,
    isAdminOrHr,
    retentionEligibilityChecked,
    pathname,
    router,
    searchParams,
    tabParam,
    activeTab,
    buildCleanedUrlParams,
  ]);

  const loadDirectory = React.useCallback(async () => {
    if (!isLoaded || !isAdminOrHr) return;

    setDirLoading(true);
    setDirectoryError(null);
    try {
      const res = await fetch("/api/payroll/directory", {
        cache: "no-store",
        credentials: "same-origin",
        headers: organizationId ? { "x-organization-id": organizationId } : undefined,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setEmployees([]);
        setDirectoryError(data?.error || "Failed to load live payroll directory.");
        return;
      }

      setMigrationPending(Boolean(data?.migrationPending));
      if (data?.policy && typeof data.policy === "object") {
        setActivePolicy(data.policy);
      }
      const list: DirectoryPayrollEmployee[] = Array.isArray(data?.employees)
        ? data.employees
        : [];
      setEmployees(list);

      if (empParam && list.some((e) => e.employeeId === empParam)) {
        setSelectedEmployeeId(empParam);
      } else {
        setSelectedEmployeeId((prev) =>
          prev && list.some((e) => e.employeeId === prev)
            ? prev
            : list[0]?.employeeId || ""
        );
      }
    } catch {
      setEmployees([]);
      setDirectoryError("Network error while loading live payroll directory.");
    } finally {
      setDirLoading(false);
    }
  }, [isLoaded, isAdminOrHr, organizationId, empParam]);

  React.useEffect(() => {
    loadDirectory();
  }, [loadDirectory]);

  const handleProfileSaved = React.useCallback(
    async (
      employeeId?: string,
      savedProfile?: { monthlySalary: number; updatedAt?: string }
    ) => {
      if (employeeId && savedProfile) {
        setEmployees((prev) =>
          prev.map((emp) =>
            emp.employeeId === employeeId
              ? {
                  ...emp,
                  profile: {
                    ...emp.profile,
                    monthlySalary: savedProfile.monthlySalary,
                    updatedAt: savedProfile.updatedAt || emp.profile.updatedAt,
                  },
                }
              : emp
          )
        );
      }
      await loadDirectory();
    },
    [loadDirectory]
  );

  const selectedEmployee = React.useMemo(
    () => employees.find((e) => e.employeeId === selectedEmployeeId) || employees[0] || null,
    [employees, selectedEmployeeId]
  );

  if (!isLoaded) {
    return (
      <div className="max-w-7xl mx-auto space-y-5 min-h-[780px]">
        <div className="h-10 w-60 rounded-xl bg-card-subtle animate-pulse" />
        <div className="h-24 rounded-2xl bg-card-subtle animate-pulse" />
        <div className="h-96 rounded-2xl bg-card-subtle animate-pulse" />
      </div>
    );
  }

  return (
    <div
      ref={workspaceRef}
      style={{ scrollbarGutter: "stable" }}
      className="max-w-7xl mx-auto space-y-5 [overflow-anchor:none]"
    >
      {/* Page Header */}
      <section className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-brand-purple/10 text-brand-purple flex items-center justify-center shrink-0 border border-brand-purple/15">
            <Wallet className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-text-primary">
              Payroll &amp; Payslips
            </h1>
            <p className="text-xs text-text-secondary mt-0.5 leading-relaxed">
              {isAdminOrHr
                ? "Select an employee to review monthly salary, days worked, and calculate current payroll."
                : "Review your published monthly payslips, earnings breakdown, and payment alerts."}
            </p>
          </div>
        </div>
      </section>

      {migrationPending && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>
            <strong>Database Migration Pending:</strong> Live Supabase payroll tables have not been
            applied yet. Run the payroll migrations in{" "}
            <code className="font-mono">supabase/migrations</code> to persist salary profiles,
            payroll runs, and payouts.
          </span>
        </div>
      )}

      {directoryError && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs text-rose-900"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
            <span>
              <strong>Failed to load payroll employee directory:</strong> {directoryError}
            </span>
          </div>
          <button
            type="button"
            onClick={loadDirectory}
            disabled={dirLoading}
            className="px-3 py-1.5 rounded-lg bg-card border border-rose-200 text-rose-800 font-bold hover:bg-rose-100/50 inline-flex items-center gap-1.5 self-start sm:self-auto cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={cn("w-3.5 h-3.5", dirLoading && "animate-spin")} />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* Role-Aware Tab Bar */}
      <nav
        aria-label="Payroll sections"
        className="flex items-center gap-2 overflow-x-auto pb-3 border-b border-border-light/70"
      >
        {isAdminOrHr && (
          <>
            <button
              type="button"
              onClick={() => handleTabChange("profiles")}
              className={cn(
                "px-4 py-2 rounded-full text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0",
                activeTab === "profiles"
                  ? "bg-brand-purple text-white shadow-sm"
                  : "text-text-secondary hover:text-text-primary bg-card-subtle hover:bg-card border border-border-light"
              )}
            >
              <UserCog className="w-3.5 h-3.5" />
              <span>Salary &amp; Payout</span>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange("runs")}
              className={cn(
                "px-4 py-2 rounded-full text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0",
                activeTab === "runs"
                  ? "bg-brand-purple text-white shadow-sm"
                  : "text-text-secondary hover:text-text-primary bg-card-subtle hover:bg-card border border-border-light"
              )}
            >
              <PlayCircle className="w-3.5 h-3.5" />
              <span>Period Calculation &amp; Apply</span>
            </button>
          </>
        )}

        <button
          type="button"
          onClick={() => handleTabChange("my_payslips")}
          className={cn(
            "px-4 py-2 rounded-full text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0",
            activeTab === "my_payslips"
              ? "bg-brand-purple text-white shadow-sm"
              : "text-text-secondary hover:text-text-primary bg-card-subtle hover:bg-card border border-border-light"
          )}
        >
          <FileText className="w-3.5 h-3.5" />
          <span>My Payslips</span>
        </button>

        {(userRole === "admin" || retentionTabVisible) && (
          <button
            type="button"
            onClick={() => handleTabChange("retention_credits")}
            className={cn(
              "px-4 py-2 rounded-full text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap shrink-0",
              activeTab === "retention_credits"
                ? "bg-brand-purple text-white shadow-sm"
                : "text-text-secondary hover:text-text-primary bg-card-subtle hover:bg-card border border-border-light"
            )}
          >
            <Award className="w-3.5 h-3.5" />
            <span>Retention Credits</span>
          </button>
        )}
      </nav>

      {/* Tab Content (mounted and toggled via hidden to prevent unmount/height-collapse jumps) */}
      <div className="min-h-[760px] [overflow-anchor:none]">
        {isAdminOrHr && (
          <>
            <div
              className={activeTab === "profiles" ? "block" : "hidden"}
              aria-hidden={activeTab !== "profiles"}
            >
              {dirLoading && !selectedEmployee ? (
                <div className="h-[520px] rounded-2xl bg-card-subtle animate-pulse" />
              ) : directoryError ? (
                <div className="rounded-2xl bg-card border border-rose-200 shadow-sm p-8 text-center text-xs text-rose-800">
                  Employee directory query failed. Fix the error above and click Retry.
                </div>
              ) : selectedEmployee ? (
                <PayProfilesTab
                  employee={selectedEmployee}
                  employees={employees}
                  organizationId={organizationId}
                  policy={activePolicy}
                  userRole={userRole}
                  onProfileSaved={handleProfileSaved}
                />
              ) : (
                <div className="rounded-2xl bg-card border border-border-light shadow-sm p-8 text-center text-xs text-text-secondary">
                  No active employees available in Supabase for payroll configuration.
                </div>
              )}
            </div>

            <div
              className={activeTab === "runs" ? "block" : "hidden"}
              aria-hidden={activeTab !== "runs"}
            >
              {dirLoading && !selectedEmployee ? (
                <div className="h-[640px] rounded-2xl bg-card-subtle animate-pulse" />
              ) : directoryError ? (
                <div className="rounded-2xl bg-card border border-rose-200 shadow-sm p-8 text-center text-xs text-rose-800">
                  Employee directory query failed. Fix the error above and click Retry.
                </div>
              ) : selectedEmployee ? (
                <PayrollRunsTab
                  employee={selectedEmployee}
                  employees={employees}
                  selectedEmployeeId={selectedEmployeeId}
                  onSelectEmployee={(id) => {
                    setSelectedEmployeeId(id);
                    setDrawerOpen(true);
                  }}
                  organizationId={organizationId}
                  currentUserId={userId}
                  userRole={userRole}
                  onNavigateToProfile={() => handleTabChange("profiles")}
                  initialMonthKey={selectedMonthKey}
                  onMonthKeyChange={setSelectedMonthKey}
                  initialDrawerOpen={drawerOpen}
                  drawerOpen={drawerOpen}
                  onDrawerOpenChange={setDrawerOpen}
                  initialInnerTab={detailTab}
                  onInnerTabChange={setDetailTab}
                />
              ) : (
                <div className="rounded-2xl bg-card border border-border-light shadow-sm p-8 text-center text-xs text-text-secondary">
                  No active employees available in Supabase to calculate payroll runs.
                </div>
              )}
            </div>
          </>
        )}

        <div
          className={activeTab === "my_payslips" ? "block" : "hidden"}
          aria-hidden={activeTab !== "my_payslips"}
        >
          <MyPayslipsView />
        </div>

        <div
          className={
            activeTab === "retention_credits" &&
            (userRole === "admin" || retentionTabVisible || !retentionEligibilityChecked)
              ? "block"
              : "hidden"
          }
          aria-hidden={activeTab !== "retention_credits"}
        >
          <RetentionCreditsTab
            organizationId={organizationId}
            userRole={userRole}
            selectedMonthKey={selectedMonthKey}
            sessionLoaded={isLoaded}
            onVisibilityResolved={(visible) => {
              setRetentionEligibilityChecked(true);
              setRetentionTabVisible(userRole === "admin" || visible);
            }}
          />
        </div>
      </div>
    </div>
  );
}
