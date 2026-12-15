import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/ems/organization",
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
    organizationName: "ZenXea",
    userRole: "admin",
    isLoaded: true,
  }),
}));

vi.mock("@/features/ems/components/ems-navigation-header", () => ({
  EmsNavigationHeader: () => <div data-testid="ems-nav-header" />,
}));

import EmsOrganizationTreePage from "@/app/ems/organization/page";
import { buildOrganizationTreeData } from "@/features/ems/organization-tree";

const mockDepartments = [
  { id: "dept-dm", name: "Digital Marketing", code: "DM", parent_department_id: null, head: null },
  { id: "dept-mgmt", name: "Managment", code: "MGMT", parent_department_id: null, head: null },
  { id: "dept-tech", name: "Technology", code: "TECH", parent_department_id: null, head: null },
];

const mockEmployees = [
  {
    id: "emp-1",
    full_name: "Riya Kumari",
    email: "riya@zenxea.com",
    status: "active",
    role: "employee",
    department_id: "dept-tech",
    job_titles: { id: "jt-1", title_name: "Tech Intern" },
  },
  {
    id: "emp-2",
    full_name: "Mahesh waran",
    email: "mahesh@zenxea.com",
    status: "active",
    role: "employee",
    department_id: "dept-dm",
    job_titles: { id: "jt-2", title_name: "SEO Executive" },
  },
  {
    id: "emp-3",
    full_name: "Sanjay Kumar",
    email: "sanjay@zenxea.com",
    status: "active",
    role: "employee",
    department_id: null,
    department: "DM", // fallback by department code
    job_titles: { id: "jt-3", title_name: "Performance Marketer" },
  },
  {
    id: "emp-4",
    full_name: "James Aathithyan",
    email: "james@zenxea.com",
    status: "active",
    role: "manager",
    department_id: "dept-mgmt",
    job_titles: { id: "jt-4", title_name: "Operations Lead" },
  },
  {
    id: "emp-5",
    full_name: "Shriharini",
    email: "shriharini@zenxea.com",
    status: "active",
    role: "hr",
    department_id: "dept-mgmt",
    job_titles: { id: "jt-5", title_name: "HR Specialist" },
  },
  {
    id: "emp-6",
    full_name: "Akash Kumar",
    email: "akash@zenxea.com",
    status: "active",
    role: "employee",
    department_id: null,
    departments: { id: null, name: "Managment", code: "MGMT" }, // fallback by name/code
    job_titles: { id: "jt-6", title_name: "Coordinator" },
  },
  // 3 unassigned employees (making 9 total vs 6 in departments)
  { id: "emp-7", full_name: "Aadhithya Raavanan", email: "aadhithya@zenxea.com", status: "active", role: "admin", department_id: null },
  { id: "emp-8", full_name: "Unassigned Intern", email: "intern@zenxea.com", status: "active", role: "employee", department_id: null },
  { id: "emp-9", full_name: "KPI Tasks Test Employee", email: "kpi@zenxea.com", status: "active", role: "employee", department_id: null },
];

describe("EMS Organization Tree (/ems/organization)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/admin/departments")) {
          return { ok: true, json: async () => ({ departments: mockDepartments }) } as Response;
        }
        if (url.includes("/api/ems/teams")) {
          return { ok: true, json: async () => ({ teams: [] }) } as Response;
        }
        if (url.includes("/api/employees")) {
          return { ok: true, json: async () => ({ employees: mockEmployees }) } as Response;
        }
        return { ok: true, json: async () => ({}) } as Response;
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("groups staff by department_id or name/code and surfaces unassigned employees without dropping headcount", () => {
    const tree = buildOrganizationTreeData(mockDepartments, [], mockEmployees);
    expect(tree.employeesByDept["dept-dm"]).toHaveLength(2);
    expect(tree.employeesByDept["dept-mgmt"]).toHaveLength(3);
    expect(tree.employeesByDept["dept-tech"]).toHaveLength(1);
    expect(tree.unassignedEmployees).toHaveLength(3);
  });

  it("renders department staff members, toggles department expansion cleanly, and shows unassigned staff", async () => {
    render(<EmsOrganizationTreePage />);

    await waitFor(() => {
      expect(screen.getByText("9 employees")).toBeInTheDocument();
    });

    // Staff members are rendered inside their departments with role/designation and status
    expect(screen.getByText("Riya Kumari")).toBeInTheDocument();
    expect(screen.getByText("Tech Intern · employee")).toBeInTheDocument();
    expect(screen.getByText("Mahesh waran")).toBeInTheDocument();
    expect(screen.getByText("Sanjay Kumar")).toBeInTheDocument();
    expect(screen.getByText("James Aathithyan")).toBeInTheDocument();

    // Unassigned / Other Staff section reconciles the remaining 3 employees
    expect(screen.getByText("Unassigned / Other Staff")).toBeInTheDocument();
    expect(screen.getByText("Aadhithya Raavanan")).toBeInTheDocument();

    // Clicking the Technology department row collapses and re-expands its staff list
    const techButton = screen.getByRole("button", { name: /Technology/i });
    expect(techButton).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(techButton);
    expect(techButton).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Riya Kumari")).not.toBeInTheDocument();

    fireEvent.click(techButton);
    expect(techButton).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Riya Kumari")).toBeInTheDocument();
  });
});
