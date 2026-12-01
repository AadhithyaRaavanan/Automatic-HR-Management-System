import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const mockRouterRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRouterRefresh }),
  useSearchParams: () => new URLSearchParams(),
}));

const mockInvalidateQueries = vi.fn().mockResolvedValue(undefined);
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries }),
}));

const mockToastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    error: (...args: any[]) => mockToastError(...args),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useAppSession: () => ({
    userId: "user-1",
    fullName: "Aadhithya Raavanan",
    timezone: "Asia/Kolkata",
    userRole: "admin",
  }),
}));

const mockRefetchRegs = vi.fn().mockResolvedValue({ data: [], isError: false });
const mockRefetchLeaves = vi.fn().mockResolvedValue({ data: [], isError: false });
let currentRegs: any[] = [];
let currentLeaves: any[] = [];

vi.mock("@/features/requests/hooks/use-regularizations", () => ({
  useRegularizations: () => ({
    data: currentRegs,
    isLoading: false,
    refetch: mockRefetchRegs,
  }),
  useSubmitRegularization: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useApproveRegularization: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useRejectRegularization: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

vi.mock("@/features/leave/hooks/use-leave", () => ({
  useLeaveRequests: () => ({
    data: currentLeaves,
    isLoading: false,
    refetch: mockRefetchLeaves,
  }),
  useApproveLeave: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useRejectLeave: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

vi.mock("@/features/requests/components/request-card", () => ({
  RequestCard: ({ request }: { request: any }) => (
    <div data-testid="request-card">{request.reason}</div>
  ),
}));

vi.mock("@/features/requests/components/request-modal", () => ({
  RequestModal: () => null,
}));

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => false,
}));

const mockOrderDelegations = vi.fn().mockResolvedValue({ data: [], error: null });
const mockOrderEmployees = vi.fn().mockResolvedValue({ data: [], error: null });

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { user: { id: "user-1" } } },
      }),
    },
    from: (table: string) => {
      if (table === "approval_delegations") {
        return {
          select: vi.fn().mockReturnValue({
            order: mockOrderDelegations,
          }),
        };
      }
      if (table === "employees") {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              order: mockOrderEmployees,
            }),
          }),
        };
      }
      return {
        select: vi.fn().mockReturnThis(),
        order: vi.fn().mockResolvedValue({ data: [], error: null }),
      };
    },
  }),
}));

import RequestsPage from "@/app/requests/page";

describe("/requests refresh button", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentRegs = [];
    currentLeaves = [];
    mockOrderDelegations.mockResolvedValue({ data: [], error: null });
    mockOrderEmployees.mockResolvedValue({ data: [], error: null });
    mockRefetchRegs.mockResolvedValue({ data: [], isError: false });
    mockRefetchLeaves.mockResolvedValue({ data: [], isError: false });
  });

  afterEach(() => {
    cleanup();
  });

  it("refreshes correction requests, leave requests, delegations, and router with spin and disabled state", async () => {
    let resolveRegs!: (val: any) => void;
    const pendingRegs = new Promise((res) => {
      resolveRegs = res;
    });

    render(<RequestsPage />);

    // Wait for initial mount delegation fetch to settle
    await waitFor(() => {
      expect(mockOrderDelegations).toHaveBeenCalledTimes(1);
    });

    vi.clearAllMocks();
    mockRefetchRegs.mockReturnValueOnce(pendingRegs);
    mockRefetchLeaves.mockResolvedValueOnce({ data: [], isError: false });
    mockOrderDelegations.mockResolvedValueOnce({
      data: [
        {
          id: "del-1",
          delegator_id: "user-1",
          delegate_id: "user-2",
          starts_on: "2020-01-01",
          ends_on: "2099-12-31",
          reason: "Coverage",
          is_active: true,
          revoked_at: null,
          delegator: { full_name: "Manager One" },
          delegate: { full_name: "Delegate One" },
        },
      ],
      error: null,
    });
    mockOrderEmployees.mockResolvedValueOnce({ data: [], error: null });

    const refreshBtn = screen.getByRole("button", { name: /refresh requests/i });
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect((refreshBtn as HTMLButtonElement).disabled).toBe(true);
      expect(refreshBtn.getAttribute("aria-busy")).toBe("true");
    });

    const iconSvg = refreshBtn.querySelector("svg");
    expect(iconSvg?.getAttribute("class") || "").toContain("animate-spin");

    // Double click while pending should be ignored
    fireEvent.click(refreshBtn);
    expect(mockRefetchRegs).toHaveBeenCalledTimes(1);

    resolveRegs({ data: [], isError: false });

    await waitFor(() => {
      expect((refreshBtn as HTMLButtonElement).disabled).toBe(false);
    });

    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["regularizations"] });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["leave-requests"] });
    expect(mockRefetchRegs).toHaveBeenCalledWith({ throwOnError: true });
    expect(mockRefetchLeaves).toHaveBeenCalledWith({ throwOnError: true });
    expect(mockOrderDelegations).toHaveBeenCalledTimes(1);
    expect(mockRouterRefresh).toHaveBeenCalledTimes(1);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it("shows error toast and resets loading state if a refresh fetch fails", async () => {
    render(<RequestsPage />);

    await waitFor(() => {
      expect(mockOrderDelegations).toHaveBeenCalledTimes(1);
    });

    vi.clearAllMocks();
    mockRefetchRegs.mockRejectedValueOnce(new Error("Network offline"));

    const refreshBtn = screen.getByRole("button", { name: /refresh requests/i });
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith("Network offline");
      expect((refreshBtn as HTMLButtonElement).disabled).toBe(false);
    });
  });
});
