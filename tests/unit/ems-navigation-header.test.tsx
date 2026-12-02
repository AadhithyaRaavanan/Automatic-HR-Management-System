import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/ems/employees",
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="app-shell-main" className="flex-1 min-w-0 max-w-full overflow-x-clip">
      {children}
    </div>
  ),
  useAppSession: () => ({
    userRole: "admin",
    userId: "admin-1",
    isLoaded: true,
  }),
}));

vi.mock("@/components/employees/delete-employee-modal", () => ({
  DeleteEmployeeModal: () => null,
}));

vi.mock("@/components/ui/modal", () => ({
  Modal: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

import {
  EmsNavigationHeader,
  emsNavItems,
} from "@/features/ems/components/ems-navigation-header";
import EmsEmployeesPage from "@/app/ems/employees/page";
import HrOnboardingPage from "@/app/hr/onboarding/page";
import EmsInternshipsPage from "@/app/ems/internships/page";

describe("EMS & HR Onboarding horizontal overflow prevention", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (String(url).includes("/api/hr/onboarding/candidates")) {
        return {
          ok: true,
          json: async () => ({
            summary: {
              total: 1,
              pending: 1,
              under_review: 0,
              correction_required: 0,
              approved: 0,
              completed: 0,
            },
            candidates: [
              {
                id: "cand-1",
                user_id: "user-1",
                full_name: "K Keerthana",
                email: "keerthana@zenxea.com",
                employee_id: "ZX-INT-001",
                department: "Human Resources",
                designation: "Intern",
                onboarding_status: "PENDING",
                highest_qualification: "B.Tech",
                has_experience: false,
                submission_date: "2026-12-01",
                completion_percentage: 50,
                drive_folder_url: null,
                storage_folder: null,
                documents: [],
                approved_docs_count: 0,
                total_docs_count: 2,
                personal_details: {},
                employment_details: { has_experience: false },
                bank_details: {},
              },
            ],
          }),
        };
      }

      if (String(url).includes("/api/ems/internships")) {
        return {
          ok: true,
          json: async () => ({
            internships: [],
            departments: [
              { id: "d1", name: "Human Resources" },
              { id: "d2", name: "Engineering" },
            ],
          }),
        };
      }

      return {
        ok: true,
        json: async () => ({
          employees: [
            {
              id: "emp-1",
              full_name: "Aadhithya Raavanan",
              email: "aadhithya.very.long.email@zenxea.com",
              employee_number: "ZX-EMP-001",
              employment_category: "full_time",
              role: "admin",
              status: "active",
              job_titles: { title_name: "Principal Systems Architect" },
              departments: { id: "dept-1", name: "Engineering" },
            },
          ],
        }),
      };
    }) as any;
  });

  afterEach(() => {
    cleanup();
  });

  it("wraps sub-navigation tabs cleanly within bounded width so Onboarding reviews stays in-bounds", () => {
    render(<EmsNavigationHeader />);

    const nav = screen.getByRole("navigation", { name: "EMS sections" });
    expect(nav.className).toContain("flex-wrap");
    expect(nav.className).toContain("min-w-0");
    expect(nav.className).toContain("w-full");
    expect(nav.className).toContain("max-w-full");
    expect(nav.className).not.toContain("overflow-x-auto");
    expect(nav.className).not.toContain("no-scrollbar");

    for (const item of emsNavItems) {
      const link = screen.getByRole("link", { name: item.label });
      expect(link).toBeInTheDocument();
      expect(link).toHaveAttribute("href", item.href);
    }
  });

  it("constrains toolbar filter row, New Employee CTA, and employees table container on /ems/employees", async () => {
    render(<EmsEmployeesPage />);

    await waitFor(() => {
      expect(screen.getByText("Aadhithya Raavanan")).toBeInTheDocument();
    });

    const newEmployeeLink = screen.getByRole("link", { name: /New Employee/i });
    const toolbar = newEmployeeLink.parentElement!;
    expect(toolbar.className).toContain("min-w-0");
    expect(toolbar.className).toContain("max-w-full");

    const filterGroup = screen.getByLabelText("Filter by department").parentElement!;
    expect(filterGroup.className).toContain("flex-wrap");
    expect(filterGroup.className).toContain("min-w-0");

    const table = screen.getByRole("table");
    const scrollWrapper = table.parentElement!;
    expect(scrollWrapper.className).toContain("overflow-x-auto");
    expect(scrollWrapper.className).toContain("min-w-0");
    expect(scrollWrapper.className).toContain("w-full");

    const cardWrapper = scrollWrapper.parentElement!;
    expect(cardWrapper.className).toContain("min-w-0");
    expect(cardWrapper.className).toContain("max-w-full");
    expect(cardWrapper.className).toContain("overflow-hidden");
  });

  it("constrains filters, stat cards, and candidates table wrapper on /hr/onboarding", async () => {
    render(<HrOnboardingPage />);

    await waitFor(() => {
      expect(screen.getByText("K Keerthana")).toBeInTheDocument();
    });

    const filterBar = screen.getByPlaceholderText(/Search by candidate name/i).closest("section")!;
    expect(filterBar.className).toContain("min-w-0");
    expect(filterBar.className).toContain("w-full");

    const table = screen.getByRole("table");
    const scrollWrapper = table.parentElement!;
    expect(scrollWrapper.className).toContain("overflow-x-auto");
    expect(scrollWrapper.className).toContain("min-w-0");
    expect(scrollWrapper.className).toContain("w-full");

    const cardWrapper = scrollWrapper.parentElement!;
    expect(cardWrapper.className).toContain("min-w-0");
    expect(cardWrapper.className).toContain("max-w-full");
  });

  it("constrains KPI grid and filter toolbar on /ems/internships", async () => {
    render(<EmsInternshipsPage />);

    await waitFor(() => {
      expect(screen.getByText("No Active Internships")).toBeInTheDocument();
    });

    const deptSelect = screen.getByLabelText("Filter by department");
    const filterGroup = deptSelect.parentElement!;
    expect(filterGroup.className).toContain("flex-wrap");
    expect(filterGroup.className).toContain("min-w-0");
  });
});
