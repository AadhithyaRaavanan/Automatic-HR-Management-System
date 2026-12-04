import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

import {
  deduplicateLeaveBalances,
  deduplicateLeaveTypes,
  ensureSeparateCategoryBalances,
} from "@/features/leave/leave-balances";
import { deriveLeaveLedgerFromState } from "@/features/leave/zenxea-leave-engine";
import type { LeaveBalance, LeaveType } from "@/features/leave/types";

const mockRouterRefresh = vi.fn();
const mockRouterPrefetch = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRouterRefresh, prefetch: mockRouterPrefetch, push: vi.fn() }),
  usePathname: () => "/leave",
}));

const mockInvalidateQueries = vi.fn().mockResolvedValue(undefined);
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

vi.mock("@/components/shell/sidebar-context", () => ({
  SidebarProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useSidebar: () => ({
    isCollapsed: false,
    toggleSidebar: vi.fn(),
    setCollapsed: vi.fn(),
    mounted: true,
  }),
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useAppSession: () => ({
    userId: "user-1",
    organizationId: "org-1",
    userRole: "admin",
    fullName: "James Aadhithyan",
    timezone: "Asia/Kolkata",
    isLoaded: true,
    jobTitleName: "admin",
  }),
}));

const mockRefetchBalances = vi.fn().mockResolvedValue({ data: [], isError: false });
const mockRefetchRequests = vi.fn().mockResolvedValue({ data: [], isError: false });
const mockUseLeaveBalances = vi.fn();
const mockUseLeaveRequests = vi.fn();
const mockUseLeaveTypes = vi.fn(() => ({ data: [] }));
const mockUseLeavePolicies = vi.fn(() => ({ data: [] }));

vi.mock("@/features/leave/hooks/use-leave", () => ({
  useLeaveBalances: (...args: any[]) => mockUseLeaveBalances(...args),
  useLeaveRequests: (...args: any[]) => mockUseLeaveRequests(...args),
  useLeaveTypes: () => mockUseLeaveTypes(),
  useLeavePolicies: () => mockUseLeavePolicies(),
  useRequestLeave: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useZenXeaPolicyConfig: () => ({ data: undefined }),
  useLeaveLedger: () => ({ data: [] }),
}));

vi.mock("@/features/leave/components/leave-balance-card", () => ({
  LeaveBalanceCard: ({ balance }: { balance: LeaveBalance }) => (
    <div data-testid="leave-balance-card">{balance.leave_types?.name}</div>
  ),
}));

vi.mock("@/features/leave/components/leave-history-table", () => ({
  LeaveHistoryTable: () => <div data-testid="leave-history-table" />,
}));

vi.mock("@/features/leave/components/apply-leave-modal", () => ({
  ApplyLeaveModal: () => null,
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      signOut: vi.fn(),
    },
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockResolvedValue({ count: 1, error: null }),
    }),
  }),
}));

import LeavePage from "@/app/leave/page";
import { CurvedSidebar } from "@/components/shell/curved-sidebar";

function makeBalance(
  id: string,
  leaveTypeId: string,
  code: string,
  name: string,
  periodStart = "2026-01-01",
  periodEnd = "2026-12-31",
  allocated = 12
): LeaveBalance {
  return {
    id,
    organization_id: "org-1",
    employee_id: "user-1",
    leave_type_id: leaveTypeId,
    period_start: periodStart,
    period_end: periodEnd,
    allocated,
    used: 0,
    carried_forward: 0,
    adjusted: 0,
    leave_types: {
      id: leaveTypeId,
      organization_id: "org-1",
      code,
      name,
      is_paid: true,
      is_active: true,
    },
  };
}

describe("Leave balance deduplication", () => {
  it("keeps only one balance per leave type and prefers the active period", () => {
    const rows: LeaveBalance[] = [
      makeBalance("b-old-cl", "lt-cl", "CL", "Casual Leave", "2025-01-01", "2025-12-31", 10),
      makeBalance("b-cur-cl", "lt-cl", "CL", "Casual Leave", "2026-01-01", "2026-12-31", 12),
      makeBalance("b-dup-cl", "lt-cl-2", "CL", "Casual Leave", "2026-01-01", "2026-12-31", 8),
      makeBalance("b-cur-sl", "lt-sl", "SL", "Sick Leave", "2026-01-01", "2026-12-31", 10),
      makeBalance("b-dup-sl", "lt-sl", "SL", "Sick Leave", "2026-01-01", "2026-12-31", 10),
      makeBalance("b-cur-el", "lt-el", "EL", "Earned Leave", "2026-01-01", "2026-12-31", 15),
    ];

    const unique = deduplicateLeaveBalances(rows, "2026-11-30");
    expect(unique).toHaveLength(3);
    expect(unique.map((b) => b.leave_types?.name)).toEqual([
      "Casual Leave",
      "Sick Leave",
      "Earned Leave",
    ]);
    expect(unique[0].id).toBe("b-cur-cl");
    expect(unique[0].allocated).toBe(12);
  });
});

describe("/leave page balances and refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const duplicatedRows = [
      makeBalance("b1", "lt-cl", "CL", "Casual Leave"),
      makeBalance("b2", "lt-sl", "SL", "Sick Leave"),
      makeBalance("b3", "lt-el", "EL", "Earned Leave"),
      makeBalance("b4", "lt-cl", "CL", "Casual Leave"),
      makeBalance("b5", "lt-sl", "SL", "Sick Leave"),
      makeBalance("b6", "lt-el", "EL", "Earned Leave"),
    ];
    mockUseLeaveBalances.mockReturnValue({
      data: duplicatedRows,
      isLoading: false,
      refetch: mockRefetchBalances,
    });
    mockUseLeaveRequests.mockReturnValue({
      data: [],
      isLoading: false,
      refetch: mockRefetchRequests,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("scopes queries to self and renders only one card per leave type across refreshes", async () => {
    render(<LeavePage />);

    expect(mockUseLeaveBalances).toHaveBeenCalledWith("user-1", {
      selfOnly: true,
      organizationId: "org-1",
    });
    expect(mockUseLeaveRequests).toHaveBeenCalledWith("all", {
      selfOnly: true,
      employeeId: "user-1",
    });

    const cards = screen.getAllByTestId("leave-balance-card");
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => c.textContent)).toEqual([
      "Casual Leave",
      "Sick Leave",
      "Earned Leave",
    ]);

    const refreshBtn = screen.getByRole("button", { name: /Refresh leave balances/i }) as HTMLButtonElement;
    fireEvent.click(refreshBtn);

    expect(refreshBtn.disabled).toBe(true);
    expect(refreshBtn.getAttribute("aria-busy")).toBe("true");
    expect(refreshBtn.querySelector("svg")?.getAttribute("class")).toContain("animate-spin");

    await waitFor(() => {
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["leave-balances"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["leave-requests"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["leave-ledger"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["zenxea-policy-config"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["leave-types"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["leave-policies"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["holidays"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["company-days-off"] });
      expect(mockRefetchBalances).toHaveBeenCalledWith({ throwOnError: true });
      expect(mockRefetchRequests).toHaveBeenCalledWith({ throwOnError: true });
      expect(mockRouterRefresh).toHaveBeenCalledTimes(1);
      expect(refreshBtn.disabled).toBe(false);
    });

    expect(screen.getAllByTestId("leave-balance-card")).toHaveLength(3);
  });

  it("refreshes balances, requests, and ledger when clicking the Auditable Balance Ledger refresh button", async () => {
    render(<LeavePage />);

    const ledgerRefreshBtn = screen.getByRole("button", {
      name: /Refresh auditable balance ledger/i,
    }) as HTMLButtonElement;
    fireEvent.click(ledgerRefreshBtn);

    expect(ledgerRefreshBtn.disabled).toBe(true);
    expect(ledgerRefreshBtn.getAttribute("aria-busy")).toBe("true");
    expect(ledgerRefreshBtn.querySelector("svg")?.getAttribute("class")).toContain("animate-spin");

    await waitFor(() => {
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["leave-ledger"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["leave-balances"] });
      expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["leave-requests"] });
      expect(mockRefetchBalances).toHaveBeenCalledWith({ throwOnError: true });
      expect(mockRefetchRequests).toHaveBeenCalledWith({ throwOnError: true });
      expect(ledgerRefreshBtn.disabled).toBe(false);
    });
  });

  it("renders separate 0d CL, SL, and EL cards without fake ledger entries when no balance rows exist", () => {
    const emptyFallback = ensureSeparateCategoryBalances([], [], "user-1", "org-1");
    expect(emptyFallback).toHaveLength(3);
    expect(emptyFallback.map((b) => b.leave_types?.code)).toEqual(["CL", "SL", "EL"]);
    expect(emptyFallback.every((b) => b.allocated === 0 && b.used === 0 && b.adjusted === 0 && b.carried_forward === 0)).toBe(true);
    expect(deriveLeaveLedgerFromState({ balances: emptyFallback, employeeId: "user-1" })).toEqual([]);

    mockUseLeaveBalances.mockReturnValue({
      data: [],
      isLoading: false,
      refetch: mockRefetchBalances,
    });
    render(<LeavePage />);

    const cards = screen.getAllByTestId("leave-balance-card");
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => c.textContent)).toEqual([
      "Casual Leave",
      "Sick Leave",
      "Earned Leave",
    ]);
    expect(screen.queryByText("No leave balances allocated yet")).toBeNull();
  });
});

describe("CurvedSidebar layout containment", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn().mockReturnValue(null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders expanded sidebar with non-shrinking width and full footer text", async () => {
    render(<CurvedSidebar userRole="admin" isCollapsed={false} />);

    const aside = screen.getByTestId("sidebar");
    expect(aside.className).toContain("w-[260px]");
    expect(aside.className).toContain("min-w-[260px]");
    expect(aside.className).toContain("overflow-x-clip");
    expect(screen.getByText("James Aadhithyan")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText(/Press (Ctrl\+B|⌘B) to collapse/i)).toBeTruthy();
    });
  });
});

describe("ApplyLeaveModal Leave Category deduplication", () => {
  afterEach(() => {
    cleanup();
  });

  it("deduplicates CL, SL, and Privilege/Earned Leave (EL) aliases and omits unconfigured Unpaid Leave", async () => {
    const rawTypes: LeaveType[] = [
      { id: "cl-1", organization_id: "org-1", code: "CL", name: "Casual Leave", is_paid: true, is_active: true },
      { id: "cl-2", organization_id: "org-2", code: "CL", name: "Casual Leave", is_paid: true, is_active: true },
      { id: "el-1", organization_id: "org-1", code: "EL", name: "Earned Leave", is_paid: true, is_active: true },
      { id: "pl-1", organization_id: "org-2", code: "PL", name: "Privilege Leave", is_paid: true, is_active: true },
      { id: "sl-1", organization_id: "org-1", code: "SL", name: "Sick Leave", is_paid: true, is_active: true },
      { id: "sl-2", organization_id: "org-2", code: "SL", name: "Sick Leave", is_paid: true, is_active: true },
      { id: "ul-1", organization_id: "org-1", code: "UNPAID", name: "Unpaid Leave", is_paid: false, is_active: true },
    ];

    const deduped = deduplicateLeaveTypes(rawTypes, { organizationId: "org-1" });
    expect(deduped.map((t) => `${t.name} (${t.code})`)).toEqual([
      "Casual Leave (CL)",
      "Earned Leave (EL)",
      "Sick Leave (SL)",
    ]);
    expect(deduped.find((t) => t.code === "EL")?.id).toBe("el-1");

    // Also normalizes Privilege Leave when it is the only EL row present
    const onlyPrivilege = deduplicateLeaveTypes([
      { id: "pl-only", organization_id: "org-1", code: "EL", name: "Privilege Leave", is_paid: true, is_active: true },
    ]);
    expect(onlyPrivilege.map((t) => `${t.name} (${t.code})`)).toEqual(["Earned Leave (EL)"]);

    mockUseLeaveTypes.mockReturnValue({ data: rawTypes } as any);
    mockUseLeaveBalances.mockReturnValue({ data: [], isLoading: false, refetch: mockRefetchBalances });
    mockUseLeaveRequests.mockReturnValue({ data: [], isLoading: false, refetch: mockRefetchRequests });
    mockUseLeavePolicies.mockReturnValue({ data: [] } as any);

    const { ApplyLeaveModal: RealApplyLeaveModal } = await vi.importActual<
      typeof import("@/features/leave/components/apply-leave-modal")
    >("@/features/leave/components/apply-leave-modal");

    render(<RealApplyLeaveModal open={true} onOpenChange={vi.fn()} />);

    const selectEl = screen.getByRole("combobox") as HTMLSelectElement;
    const optionTexts = Array.from(selectEl.options).map((o) => o.textContent);
    expect(optionTexts).toEqual([
      "Casual Leave (CL)",
      "Earned Leave (EL)",
      "Sick Leave (SL)",
    ]);
  });
});
