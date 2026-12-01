import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { NextRequest } from "next/server";

const {
  mockUseTasksData,
  mockUseTaskDetails,
  mockUseTaskMutations,
  mockRequireApprovedUser,
  mockAdminFrom,
} = vi.hoisted(() => ({
  mockUseTasksData: vi.fn(),
  mockUseTaskDetails: vi.fn(),
  mockUseTaskMutations: vi.fn(),
  mockRequireApprovedUser: vi.fn(),
  mockAdminFrom: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/tasks",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/features", () => ({
  FEATURES: { TASKS: true, KPI: false },
}));

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => false,
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useAppSession: () => ({
    userId: "user-admin",
    userRole: "admin",
    fullName: "Aadhithya",
    userEmail: "admin@example.com",
  }),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      then: vi.fn().mockImplementation((cb: any) => Promise.resolve(cb({ data: [] }))),
    })),
    rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
  }),
}));

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: (...args: any[]) => mockRequireApprovedUser(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  isSupabaseAdminConfigured: () => true,
  getAdminClient: () => ({
    from: (...args: any[]) => mockAdminFrom(...args),
  }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@radix-ui/react-dropdown-menu", () => ({
  Root: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Trigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Portal: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Content: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Item: ({ children, onSelect }: { children: React.ReactNode; onSelect?: () => void }) => (
    <button type="button" onClick={() => onSelect?.()}>
      {children}
    </button>
  ),
}));

vi.mock("@/features/tasks/hooks/use-tasks", async () => {
  const actual = await vi.importActual<typeof import("@/features/tasks/hooks/use-tasks")>(
    "@/features/tasks/hooks/use-tasks"
  );
  return {
    ...actual,
    useTasksData: (...args: any[]) => mockUseTasksData(...args),
    useTaskDetails: (...args: any[]) => mockUseTaskDetails(...args),
    useTaskMutations: (...args: any[]) => mockUseTaskMutations(...args),
  };
});

import TasksPage from "@/app/tasks/page";
import { GET as getProjectsRoute } from "@/app/api/tasks/projects/route";

function makeMutationStub() {
  return {
    mutate: vi.fn(),
    mutateAsync: vi.fn().mockResolvedValue({}),
    isPending: false,
  };
}

describe("/tasks single-open accordion boxes & production project section visibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseTaskDetails.mockReturnValue({ data: null, isLoading: false });
    mockUseTaskMutations.mockReturnValue({
      createProject: makeMutationStub(),
      deleteProject: makeMutationStub(),
      createTask: makeMutationStub(),
      updateTaskStatus: makeMutationStub(),
      updateTaskFields: makeMutationStub(),
      deleteTask: makeMutationStub(),
      reassignTask: makeMutationStub(),
      addComment: makeMutationStub(),
      logTime: makeMutationStub(),
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("auto-closes previously opened Kanban columns, project groups, and assignee groups when clicking another item", async () => {
    mockUseTasksData.mockReturnValue({
      isLoading: false,
      refetch: vi.fn(),
      data: {
        tasks: [
          {
            id: "t1",
            organization_id: "org-1",
            project_id: "proj-a",
            parent_task_id: null,
            title: "Alpha Task",
            description: null,
            creator_id: "user-admin",
            assignee_id: "user-admin",
            status: "todo",
            priority: "medium",
            due_date: "2026-12-05",
            estimated_minutes: null,
            started_at: null,
            completed_at: null,
            cancelled_at: null,
            created_at: "2026-12-01T08:00:00Z",
            updated_at: "2026-12-01T08:00:00Z",
          },
          {
            id: "t2",
            organization_id: "org-1",
            project_id: "proj-b",
            parent_task_id: null,
            title: "Beta Task",
            description: null,
            creator_id: "user-admin",
            assignee_id: "emp-2",
            status: "in_progress",
            priority: "high",
            due_date: "2026-12-06",
            estimated_minutes: null,
            started_at: null,
            completed_at: null,
            cancelled_at: null,
            created_at: "2026-12-01T08:01:00Z",
            updated_at: "2026-12-01T08:01:00Z",
          },
        ],
        projects: [
          { id: "proj-a", name: "Project Alpha", code: "ALP" },
          { id: "proj-b", name: "Project Beta", code: "BET" },
        ],
        employees: [
          { id: "user-admin", full_name: "Aadhithya", email: "admin@example.com", role: "admin" },
          { id: "emp-2", full_name: "Riya", email: "riya@example.com", role: "employee" },
        ],
        departments: [],
        taskTypes: [],
        recurrences: [],
      },
    });

    render(<TasksPage />);

    // 1. Board view: opening In Progress closes To Do
    fireEvent.click(screen.getByRole("button", { name: /Expand To Do column/i }));
    expect(screen.getByText("Alpha Task")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Expand In Progress column/i }));
    expect(screen.queryByText("Alpha Task")).toBeNull();
    expect(screen.getByText("Beta Task")).toBeTruthy();

    // 2. List view -> Group by Project: clicking Project Beta closes Project Alpha
    fireEvent.click(screen.getByRole("button", { name: /List view/i }));
    fireEvent.click(screen.getByRole("button", { name: /Group by Project/i }));

    const projARow = document.querySelector('tr[data-project-group-id="proj-a"]')!;
    const projBRow = document.querySelector('tr[data-project-group-id="proj-b"]')!;
    expect(projARow.getAttribute("aria-expanded")).toBe("true");
    expect(projBRow.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(projBRow);
    expect(projARow.getAttribute("aria-expanded")).toBe("false");
    expect(projBRow.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByText("Alpha Task")).toBeNull();
    expect(screen.getByText("Beta Task")).toBeTruthy();

    // 3. List view -> Group by Assignee: clicking second assignee closes first assignee
    fireEvent.click(screen.getByRole("button", { name: /Group by Assignee/i }));
    const emp1Row = document.querySelector('tr[data-assignee-group-id="user-admin"]')!;
    const emp2Row = document.querySelector('tr[data-assignee-group-id="emp-2"]')!;
    expect(emp1Row.getAttribute("aria-expanded")).toBe("true");
    expect(emp2Row.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(emp2Row);
    expect(emp1Row.getAttribute("aria-expanded")).toBe("false");
    expect(emp2Row.getAttribute("aria-expanded")).toBe("true");
  });

  it("renders a clean project empty-state section in List -> Group by Project even when 0 projects and 0 tasks exist", async () => {
    mockUseTasksData.mockReturnValue({
      isLoading: false,
      refetch: vi.fn(),
      data: {
        tasks: [],
        projects: [],
        employees: [],
        departments: [],
        taskTypes: [],
        recurrences: [],
      },
    });

    render(<TasksPage />);

    fireEvent.click(screen.getByRole("button", { name: /List view/i }));
    fireEvent.click(screen.getByRole("button", { name: /Group by Project/i }));

    expect(await screen.findByTestId("empty-projects-section")).toBeTruthy();
    expect(screen.getByText("No projects yet")).toBeTruthy();
    expect(screen.queryByText("No tasks yet")).toBeNull();
  });

  it("GET /api/tasks/projects handles missing optional columns in schema cache gracefully", async () => {
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "user-admin", app_metadata: {}, user_metadata: {} },
      role: "admin",
      userId: "user-admin",
      supabase: {},
    });

    let projectQueryCount = 0;
    mockAdminFrom.mockImplementation((table: string) => {
      const chain: any = {
        _selectCols: "",
        select: (cols: string) => {
          chain._selectCols = cols;
          return chain;
        },
        eq: () => chain,
        order: () => chain,
        maybeSingle: async () => {
          if (table === "organization_members") {
            return { data: { organization_id: "org-prod-1" }, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve: any, reject?: any) => {
          if (table === "projects") {
            projectQueryCount += 1;
            if (chain._selectCols.includes("department_id")) {
              return Promise.resolve({
                data: null,
                error: {
                  code: "PGRST204",
                  message: "Could not find the 'department_id' column of 'projects' in the schema cache",
                },
              }).then(resolve, reject);
            }
            return Promise.resolve({
              data: [
                {
                  id: "proj-prod-1",
                  organization_id: "org-prod-1",
                  name: "Production Roadmap",
                  code: "PROD",
                  status: "active",
                  created_at: "2026-12-01T00:00:00Z",
                },
              ],
              error: null,
            }).then(resolve, reject);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };
      return chain;
    });

    const req = new NextRequest("https://pulse.zenxea.com/api/tasks/projects");
    const res = await getProjectsRoute(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(projectQueryCount).toBe(2);
    expect(json.projects).toHaveLength(1);
    expect(json.projects[0]).toMatchObject({
      id: "proj-prod-1",
      name: "Production Roadmap",
      code: "PROD",
    });
  });
});
