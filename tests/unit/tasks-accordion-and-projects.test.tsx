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
  isTasksEnabledForUser: () => true,
  isKpiEnabledForUser: () => false,
  isMfaBypassedForTestUser: () => false,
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
import {
  GET as getProjectsRoute,
  POST as postProjectsRoute,
} from "@/app/api/tasks/projects/route";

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

    // 1. Board view: clicking To Do status card opens To Do page; switching to In Progress hides Alpha Task and shows Beta Task
    const toDoCard = screen
      .getAllByRole("button", { name: /To Do/i })
      .find((el) => el.hasAttribute("data-kanban-column"));
    expect(toDoCard).toBeTruthy();
    fireEvent.click(toDoCard!);
    expect(screen.getByText("Alpha Task")).toBeTruthy();

    const inProgressPill = screen
      .getAllByRole("button", { name: /In Progress/i })
      .find((el) => el.closest('[data-tour="tasks-board"]'));
    expect(inProgressPill).toBeTruthy();
    fireEvent.click(inProgressPill!);
    expect(screen.queryByText("Alpha Task")).toBeNull();
    expect(screen.getByText("Beta Task")).toBeTruthy();
    const allStatusesBtn = screen
      .getAllByRole("button", { name: /All Statuses/i })
      .find((el) => el.closest('[data-tour="tasks-board"]'));
    expect(allStatusesBtn).toBeTruthy();
    fireEvent.click(allStatusesBtn!);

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
      user: { id: "user-admin", aal: "aal2", app_metadata: {}, user_metadata: {} },
      role: "admin",
      userId: "user-admin",
      organizationId: "org-prod-1",
      supabase: {
        auth: {
          getUser: vi.fn(async () => ({
            data: { user: { id: "user-admin", aal: "aal2", app_metadata: {}, user_metadata: {} } },
            error: null,
          })),
        },
      },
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
        limit: () => chain,
        order: () => chain,
        maybeSingle: async () => {
          if (table === "organization_members") {
            return { data: { organization_id: "org-prod-1" }, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve: any, reject?: any) => {
          if (table === "organization_members") {
            return Promise.resolve({
              data: [{ organization_id: "org-prod-1", role: "admin" }],
              error: null,
            }).then(resolve, reject);
          }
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

  it("keeps all projects visible across >25 tasks, opens non-empty project group first, and offers View Projects from 0-task Board", async () => {
    const manyTasks = [
      ...Array.from({ length: 26 }, (_, idx) => ({
        id: `t-alpha-${idx}`,
        organization_id: "org-1",
        project_id: "proj-alpha",
        parent_task_id: null,
        title: `Alpha ${idx}`,
        description: null,
        creator_id: "user-admin",
        assignee_id: "user-admin",
        status: "todo",
        priority: "medium",
        due_date: null,
        estimated_minutes: null,
        started_at: null,
        completed_at: null,
        cancelled_at: null,
        created_at: "2026-12-01T08:00:00Z",
        updated_at: "2026-12-01T08:00:00Z",
      })),
      {
        id: "t-late-project",
        organization_id: "org-1",
        project_id: "proj-late",
        parent_task_id: null,
        title: "Late Page Project Task",
        description: null,
        creator_id: "user-admin",
        assignee_id: "user-admin",
        status: "todo",
        priority: "high",
        due_date: null,
        estimated_minutes: null,
        started_at: null,
        completed_at: null,
        cancelled_at: null,
        created_at: "2026-11-01T08:00:00Z",
        updated_at: "2026-11-01T08:00:00Z",
      },
    ];

    mockUseTasksData.mockReturnValue({
      isLoading: false,
      refetch: vi.fn(),
      data: {
        tasks: manyTasks,
        projects: [
          { id: "proj-empty", name: "https issue", code: "HTTPS" },
          { id: "proj-alpha", name: "Alpha", code: "ALP" },
          { id: "proj-late", name: "Late Page", code: "LATE" },
        ],
        employees: [{ id: "user-admin", full_name: "Aadhithya", email: "admin@example.com", role: "admin" }],
        departments: [],
        taskTypes: [],
        recurrences: [],
      },
    });

    const view = render(<TasksPage />);

    fireEvent.click(screen.getByRole("button", { name: /List view/i }));
    fireEvent.click(screen.getByRole("button", { name: /Group by Project/i }));

    // Late Page project (whose task fell beyond page 1's 25-row slice) is still rendered cleanly
    const lateRow = document.querySelector('tr[data-project-group-id="proj-late"]');
    const alphaRow = document.querySelector('tr[data-project-group-id="proj-alpha"]');
    const emptyRow = document.querySelector('tr[data-project-group-id="proj-empty"]');
    expect(lateRow).not.toBeNull();
    expect(alphaRow).not.toBeNull();
    expect(emptyRow).not.toBeNull();
    // Non-empty proj-alpha expands automatically instead of 0-task proj-empty
    expect(alphaRow?.getAttribute("aria-expanded")).toBe("true");
    expect(emptyRow?.getAttribute("aria-expanded")).toBe("false");

    cleanup();

    // 0-task Board with existing projects offers quick "View Projects (1)" button
    mockUseTasksData.mockReturnValue({
      isLoading: false,
      refetch: vi.fn(),
      data: {
        tasks: [],
        projects: [{ id: "proj-only", name: "Production Init", code: "INIT" }],
        employees: [],
        departments: [],
        taskTypes: [],
        recurrences: [],
      },
    });

    render(<TasksPage />);
    const viewProjectsBtn = screen.getByRole("button", { name: /View Projects \(1\)/i });
    fireEvent.click(viewProjectsBtn);
    await waitFor(() => {
      const projRow = document.querySelector('tr[data-project-group-id="proj-only"]');
      expect(projRow).not.toBeNull();
      expect(projRow?.textContent).toContain("INIT · Production Init");
    });
  });

  it("POST /api/tasks/projects strips missing optional columns on schema-cache error and creates project", async () => {
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "user-admin", aal: "aal2", app_metadata: {}, user_metadata: {} },
      role: "admin",
      userId: "user-admin",
      organizationId: "org-prod-1",
      supabase: {
        auth: {
          getUser: vi.fn(async () => ({
            data: { user: { id: "user-admin", aal: "aal2", app_metadata: {}, user_metadata: {} } },
            error: null,
          })),
        },
      },
    });

    mockAdminFrom.mockImplementation((table: string) => {
      let insertedPayload: any = null;
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        limit: () => chain,
        insert: (payload: any) => {
          insertedPayload = { ...payload };
          return chain;
        },
        single: async () => {
          if (table === "projects" && "description" in insertedPayload) {
            return {
              data: null,
              error: {
                code: "PGRST204",
                message: "Could not find the 'description' column of 'projects' in the schema cache",
              },
            };
          }
          return {
            data: {
              id: "proj-created-fallback",
              organization_id: "org-prod-1",
              name: insertedPayload.name,
              code: insertedPayload.code,
              created_at: "2026-12-02T00:00:00Z",
            },
            error: null,
          };
        },
        then: (resolve: any) => {
          if (table === "organization_members") {
            return resolve({ data: [{ organization_id: "org-prod-1", role: "admin" }], error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    });

    const req = new NextRequest("https://pulse.zenxea.com/api/tasks/projects", {
      method: "POST",
      body: JSON.stringify({
        name: "Prod Fallback Project",
        code: "PFP",
        description: "Optional description",
      }),
    });
    const res = await postProjectsRoute(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toMatchObject({
      success: true,
      projectId: "proj-created-fallback",
    });
    expect(json.project.name).toBe("Prod Fallback Project");
  });
});
