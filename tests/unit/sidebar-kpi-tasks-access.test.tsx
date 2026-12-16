import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

const mockSession = vi.hoisted(() => ({
  userId: "user-1",
  userEmail: "user@zenxea.com",
  userRole: "employee" as "employee" | "team_lead" | "manager" | "hr" | "admin",
  organizationId: "org-1",
  isLoaded: true,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: null } }) },
  }),
}));

vi.mock("@/components/shell/sidebar-context", () => ({
  useSidebar: () => ({ isCollapsed: false, toggleSidebar: vi.fn() }),
}));

vi.mock("@/components/shell/app-shell", () => ({
  useAppSession: () => mockSession,
  getSafeQueryClientContext: () => React.createContext(null),
}));

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => false,
}));

import { CurvedSidebar } from "@/components/shell/curved-sidebar";
import { isKpiEnabledForUser, isTasksEnabledForUser } from "@/lib/features";

describe("Sidebar KPI and Tasks visibility for employee and admin", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    const memoryStorage = {
      getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
      setItem: (key: string, value: string) => store.set(key, String(value)),
      removeItem: (key: string) => store.delete(key),
      clear: () => store.clear(),
      key: (idx: number) => Array.from(store.keys())[idx] ?? null,
      get length() {
        return store.size;
      },
    };
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: memoryStorage,
    });
    mockSession.userRole = "employee";
    mockSession.userEmail = "employee@zenxea.com";
  });

  afterEach(() => {
    cleanup();
  });

  it("shows both Tasks and KPI for employee, team_lead, manager, and hr roles", () => {
    for (const role of ["employee", "team_lead", "manager", "hr"] as const) {
      mockSession.userRole = role;
      render(<CurvedSidebar userRole={role} />);

      expect(screen.getByRole("link", { name: "Tasks" })).toHaveAttribute("href", "/tasks");
      expect(screen.getByRole("link", { name: "KPI" })).toHaveAttribute("href", "/kpi");
      expect(isKpiEnabledForUser("user@zenxea.com")).toBe(true);
      expect(isTasksEnabledForUser("user@zenxea.com")).toBe(true);
      cleanup();
    }
  });

  it("shows both Tasks and KPI for admin role", () => {
    mockSession.userRole = "admin";
    render(<CurvedSidebar userRole="admin" />);

    expect(screen.getByRole("link", { name: "Tasks" })).toHaveAttribute("href", "/tasks");
    expect(screen.getByRole("link", { name: "KPI" })).toHaveAttribute("href", "/kpi");
    expect(isKpiEnabledForUser("admin@zenxea.com")).toBe(true);
    expect(isTasksEnabledForUser("admin@zenxea.com")).toBe(true);
  });
});
