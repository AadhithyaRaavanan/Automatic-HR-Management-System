import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "emp-target" }),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/employees/emp-target",
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="app-shell-main" className="flex-1 w-full max-w-full flex flex-col min-w-0 overflow-x-hidden">
      {children}
    </div>
  ),
  useAppSession: () => ({
    userId: "admin-1",
    organizationId: "org-1",
    userRole: "admin",
    fullName: "Admin User",
    timezone: "Asia/Kolkata",
    isLoaded: true,
  }),
}));

import EmployeeProfilePage from "@/app/employees/[id]/page";

describe("/employees/[id] responsive overflow containment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          employee: {
            id: "emp-target",
            full_name: "Aadhithya Raavanan",
            email: "aadhithya.very.long.email.address@zenxea.com",
            phone: "+91 9876543210",
            employee_number: "ZX-0042",
            employment_category: "full_time",
            work_mode: "hybrid",
            joined_on: "2026-01-15",
            timezone: "Asia/Kolkata",
            work_target_minutes: 480,
            status: "active",
            departments: { name: "Engineering & Architecture" },
            job_titles: { title_name: "Principal Software Engineer" },
            manager: { full_name: "Riya Sharma" },
          },
          onboarding: {
            pan_number: "ABCDE1234F",
            bank_name: "HDFC Bank Limited",
            bank_account_number: "123456789012",
            bank_ifsc: "HDFC0001234",
            status: "approved",
          },
          documents: [],
          careerHistory: [],
          recentAttendance: [],
          permissions: [],
          departments: [],
          jobTitles: [],
          managers: [],
        }),
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders Edit Parameters, Delete Employee, scrollable tabs, and 3 dossier cards inside min-w-0 / overflow-x-hidden bounds", async () => {
    render(<EmployeeProfilePage />);

    await waitFor(() => {
      expect(screen.getByText("Aadhithya Raavanan")).toBeTruthy();
    });

    const editBtn = screen.getByRole("button", { name: /Edit Parameters/i });
    const deleteBtn = screen.getByRole("button", { name: /Delete Employee/i });
    expect(editBtn.className).toContain("shrink-0");
    expect(editBtn.className).toContain("whitespace-nowrap");
    expect(deleteBtn.className).toContain("shrink-0");
    expect(deleteBtn.className).toContain("whitespace-nowrap");

    const overviewTab = screen.getByRole("button", { name: "360° Overview" });
    expect(overviewTab.className).toContain("shrink-0");
    expect(overviewTab.parentElement?.className).toContain("overflow-x-auto");
    expect(overviewTab.parentElement?.className).toContain("min-w-0");

    const employmentCardTitle = screen.getByText("Employment Overview");
    const hierarchyCardTitle = screen.getByText("Reporting Hierarchy");
    const identityCardTitle = screen.getByText("Identity & Banking");
    expect(employmentCardTitle).toBeTruthy();
    expect(hierarchyCardTitle).toBeTruthy();
    expect(identityCardTitle).toBeTruthy();

    const gridEl = employmentCardTitle.closest("section")?.parentElement;
    expect(gridEl?.className).toContain("grid-cols-1");
    expect(gridEl?.className).toContain("md:grid-cols-2");
    expect(gridEl?.className).toContain("2xl:grid-cols-3");
    expect(gridEl?.className).not.toContain("lg:grid-cols-12");
    expect(gridEl?.className).toContain("min-w-0");
    expect(employmentCardTitle.closest("section")?.className).toContain("min-w-0");
  });
});
