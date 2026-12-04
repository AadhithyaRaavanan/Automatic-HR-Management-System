import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const { mockGetSession, mockFrom, mockIsDemo } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockFrom: vi.fn(),
  mockIsDemo: vi.fn(() => false),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: mockGetSession },
    from: mockFrom,
    rpc: vi.fn(),
  }),
}));

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => mockIsDemo(),
}));

vi.mock("@/components/shell/app-shell", () => ({
  useAppSession: () => ({
    userId: "admin-1",
    organizationId: "org-zenxea",
    userRole: "admin",
    isLoaded: true,
  }),
}));

import { fetchHrOrganizationEmployees } from "@/features/leave/hooks/use-leave";
import { HRAdjustBalanceModal } from "@/features/leave/components/hr-adjust-balance-modal";
import { HRAssignLeaveModal } from "@/features/leave/components/hr-assign-leave-modal";

function renderWithQueryClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("HR Leave Modals Employee Loading (/hr/leave)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsDemo.mockReturnValue(false);
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: "tok-admin-1", user: { id: "admin-1" } } },
    });
    mockFrom.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockResolvedValue({ data: [], error: null }),
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("loads org-scoped active employees via /api/employees with auth and organization headers", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        employees: [
          { id: "admin-1", full_name: "Admin User", email: "admin@zenxea.com", status: "active" },
          { id: "emp-b", full_name: "Bhavana Rao", email: "bhavana@zenxea.com", status: "active" },
          { id: "emp-a", full_name: "Aarav Kumar", email: "aarav@zenxea.com", status: null },
          { id: "emp-off", full_name: "Former Staff", email: "former@zenxea.com", status: "inactive" },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const list = await fetchHrOrganizationEmployees({
      supabase: { auth: { getSession: mockGetSession }, from: mockFrom } as any,
      organizationId: "org-zenxea",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/employees",
      expect.objectContaining({
        cache: "no-store",
        headers: expect.objectContaining({
          "x-organization-id": "org-zenxea",
          Authorization: "Bearer tok-admin-1",
        }),
      })
    );
    expect(list.map((e) => e.id)).toEqual(["emp-a", "admin-1", "emp-b"]);
  });

  it("populates HRAdjustBalanceModal dropdown, excludes self as default selection, and surfaces error feedback instead of blank select", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        employees: [
          { id: "admin-1", full_name: "Admin User", email: "admin@zenxea.com", status: "active" },
          { id: "emp-1", full_name: "Priya Sharma", email: "priya@zenxea.com", status: "active" },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQueryClient(
      <HRAdjustBalanceModal open={true} onOpenChange={() => {}} />
    );

    await waitFor(() => {
      expect(screen.getByText(/Priya Sharma \(priya@zenxea\.com\)/)).toBeInTheDocument();
    });
    const select = screen.getAllByRole("combobox")[0] as HTMLSelectElement;
    expect(select.value).toBe("emp-1");

    cleanup();

    // Verify failure state shows Retry + error text cleanly (never blank select or fake demo users)
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        json: async () => ({ error: "Forbidden: Active organization context is required." }),
      })
    );
    renderWithQueryClient(<HRAdjustBalanceModal open={true} onOpenChange={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText(/Active organization context is required/i)).toBeInTheDocument();
    });
    expect(screen.getByText("Retry")).toBeInTheDocument();
  });

  it("shows clear empty-state message in HRAssignLeaveModal when org has no active employees", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ employees: [] }),
      })
    );

    renderWithQueryClient(<HRAssignLeaveModal open={true} onOpenChange={() => {}} />);

    await waitFor(() => {
      expect(
        screen.getByText(/No active employees found in this organization/i)
      ).toBeInTheDocument();
    });
  });
});
