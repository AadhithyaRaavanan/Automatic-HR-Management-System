import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/leave",
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useAppSession: () => ({
    userId: "emp-1",
    organizationId: "org-1",
    userRole: "admin",
    userEmail: "admin@zenxea.com",
    isLoaded: true,
  }),
}));

const sampleLedgerEntries = [
  {
    id: "led-1",
    employeeId: "emp-1",
    leaveTypeCode: "CL",
    entryType: "monthly_accrual",
    delta: 1,
    balanceBefore: 2,
    balanceAfter: 3,
    reason: "December 2026 monthly credit",
    recordedAt: "2026-12-01T00:00:00.000Z",
  },
];

vi.mock("@/features/leave/hooks/use-leave", () => ({
  useLeaveBalances: () => ({ data: [], isLoading: false, isFetching: false, refetch: vi.fn() }),
  useLeaveRequests: () => ({ data: [], isLoading: false, isFetching: false, refetch: vi.fn() }),
  useLeaveLedger: () => ({
    data: sampleLedgerEntries,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useLeaveTypes: () => ({ data: [] }),
  useZenXeaPolicyConfig: () => ({ data: null, isFetching: false, refetch: vi.fn() }),
  useHrLeaveEmployees: () => ({ data: [{ id: "emp-1", full_name: "Riya Kumari", email: "riya@zenxea.com" }] }),
  useApproveLeave: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRejectLeave: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/features/leave/components/leave-balance-card", () => ({
  LeaveBalanceCard: () => <div data-testid="leave-balance-card" />,
}));
vi.mock("@/features/leave/components/leave-history-table", () => ({
  LeaveHistoryTable: () => <div data-testid="leave-history-table" />,
}));
vi.mock("@/features/leave/components/apply-leave-modal", () => ({
  ApplyLeaveModal: () => null,
}));
vi.mock("@/features/leave/components/hr-assign-leave-modal", () => ({
  HRAssignLeaveModal: () => null,
}));
vi.mock("@/features/leave/components/hr-adjust-balance-modal", () => ({
  HRAdjustBalanceModal: () => null,
}));
vi.mock("@/features/leave/components/company-day-off-modal", () => ({
  CompanyDayOffModal: () => null,
}));
vi.mock("@/features/leave/components/leave-policy-modal", () => ({
  LeavePolicyModal: () => null,
}));
vi.mock("@/features/attendance/components/late-arrival-panel", () => ({
  LateArrivalPanel: () => null,
}));

import LeavePage from "@/app/leave/page";
import HRLeavePage from "@/app/hr/leave/page";

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("Auditable Balance Ledger expand/collapse toggle", () => {
  afterEach(() => {
    cleanup();
  });

  it("defaults to collapsed and toggles expanded/collapsed on /leave while keeping header and refresh button visible", () => {
    renderWithQuery(<LeavePage />);

    expect(screen.getByText("Auditable Balance Ledger")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh auditable balance ledger" })).toBeInTheDocument();
    expect(screen.getByText("1 entry")).toBeInTheDocument();

    const expandBtn = screen.getByRole("button", { name: /expand/i });
    expect(expandBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("December 2026 monthly credit")).not.toBeInTheDocument();

    // Expand
    fireEvent.click(expandBtn);
    const collapseBtn = screen.getByRole("button", { name: /collapse/i });
    expect(collapseBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("December 2026 monthly credit")).toBeInTheDocument();

    // Collapse again
    fireEvent.click(collapseBtn);
    expect(screen.getByRole("button", { name: /expand/i })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("December 2026 monthly credit")).not.toBeInTheDocument();
    expect(screen.getByText("1 entry")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh auditable balance ledger" })).toBeInTheDocument();
  });

  it("defaults to collapsed and toggles expanded/collapsed on /hr/leave Ledger tab", () => {
    renderWithQuery(<HRLeavePage />);

    // Switch to the Auditable Balance Ledger tab
    fireEvent.click(screen.getByRole("button", { name: /balance ledger/i }));

    expect(screen.getByText("Immutable Organization Leave Ledger")).toBeInTheDocument();
    expect(screen.getByText("1 Entry")).toBeInTheDocument();

    const expandBtn = screen.getByRole("button", { name: /expand/i });
    expect(expandBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("December 2026 monthly credit")).not.toBeInTheDocument();

    // Expand
    fireEvent.click(expandBtn);
    const collapseBtn = screen.getByRole("button", { name: /collapse/i });
    expect(collapseBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("December 2026 monthly credit")).toBeInTheDocument();

    // Collapse again
    fireEvent.click(collapseBtn);
    expect(screen.getByRole("button", { name: /expand/i })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("December 2026 monthly credit")).not.toBeInTheDocument();
  });
});
