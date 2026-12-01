import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const mockRouterRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRouterRefresh, push: vi.fn() }),
  usePathname: () => "/ems/departments",
}));

const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: any[]) => mockToastSuccess(...args),
    error: (...args: any[]) => mockToastError(...args),
  },
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useAppSession: () => ({
    userId: "admin-1",
    organizationId: "org-1",
    userRole: "admin",
    fullName: "Admin User",
    timezone: "Asia/Kolkata",
    isLoaded: true,
  }),
}));

vi.mock("@/features/ems/components/ems-navigation-header", () => ({
  EmsNavigationHeader: () => <div data-testid="ems-nav-header" />,
}));

import EmsDepartmentsPage from "@/app/ems/departments/page";

describe("/ems/departments Manage Members & Unassign UI", () => {
  let departmentsState: Array<any>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    departmentsState = [
      {
        id: "dept-eng",
        name: "Engineering",
        code: "ENG",
        headId: "emp-1",
        headName: "Priya Sharma",
        headDesignation: "Engineering Lead",
        headEmail: "priya@zenxea.com",
        parentId: null,
        parentName: null,
        memberCount: 1,
        members: [
          {
            id: "emp-1",
            full_name: "Priya Sharma",
            email: "priya@zenxea.com",
            designation: "Engineering Lead",
            isHead: true,
          },
        ],
        rolesCount: 0,
      },
    ];

    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      const method = init?.method || "GET";

      if (url === "/api/admin/departments" && method === "GET") {
        return {
          ok: true,
          json: async () => ({
            departments: departmentsState,
            canDelete: true,
            callerRole: "admin",
          }),
        } as any;
      }

      if (url.startsWith("/api/admin/departments/members?") && method === "DELETE") {
        departmentsState = departmentsState.map((d) =>
          d.id === "dept-eng"
            ? {
                ...d,
                memberCount: 0,
                members: [],
                headId: null,
                headName: null,
                headDesignation: null,
                headEmail: null,
              }
            : d
        );
        return {
          ok: true,
          json: async () => ({
            success: true,
            message: "Priya Sharma removed from Engineering.",
            departmentId: "dept-eng",
            employeeId: "emp-1",
            memberCount: 0,
            members: [],
          }),
        } as any;
      }

      if (url.startsWith("/api/admin/departments?id=") && method === "DELETE") {
        const target = departmentsState.find((d) => d.id === "dept-eng");
        if (target && target.memberCount > 0) {
          return {
            ok: false,
            json: async () => ({
              error: `Cannot delete department '${target.name}': it still has ${target.memberCount} assigned member.`,
            }),
          } as any;
        }
        departmentsState = [];
        return {
          ok: true,
          json: async () => ({ success: true, deletedId: "dept-eng" }),
        } as any;
      }

      if (url.startsWith("/api/employees")) {
        return { ok: true, json: async () => ({ employees: [] }) } as any;
      }

      if (url === "/api/admin/job-titles") {
        return { ok: true, json: async () => ({ titles: [] }) } as any;
      }

      return { ok: true, json: async () => ({}) } as any;
    });

    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("allows removing an assigned member directly from /ems/departments, resets count to 0 members, and unblocks delete", async () => {
    render(<EmsDepartmentsPage />);

    await waitFor(() => {
      expect(screen.getByText("Engineering")).toBeTruthy();
      expect(screen.getByText(/1 member/i)).toBeTruthy();
    });

    // Open Department Members modal from card metric button
    fireEvent.click(screen.getByTitle("View or remove assigned department members"));

    await waitFor(() => {
      expect(screen.getByText("Department Members")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Remove Priya Sharma from Engineering" })
      ).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Remove Priya Sharma from Engineering" })
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/departments/members?departmentId=dept-eng&employeeId=emp-1",
        expect.objectContaining({ method: "DELETE" })
      );
      expect(screen.getByText("No members assigned to Engineering")).toBeTruthy();
      expect(screen.getByText("0 assigned members")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(() => {
      expect(screen.getByText(/0 members/i)).toBeTruthy();
      expect(screen.getByText("Vacant")).toBeTruthy();
    });

    // Deleting the department now succeeds cleanly
    fireEvent.click(screen.getByRole("button", { name: "Delete department Engineering" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Department" }));

    await waitFor(() => {
      expect(mockToastSuccess).toHaveBeenCalledWith("Department 'Engineering' deleted.");
    });
  });
});
