import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const {
  mockUseTasksData,
  mockUseTaskDetails,
  mockUseTaskMutations,
  mockMutateCreateProject,
  mockToastSuccess,
  mockToastError,
} = vi.hoisted(() => ({
  mockUseTasksData: vi.fn(),
  mockUseTaskDetails: vi.fn(),
  mockUseTaskMutations: vi.fn(),
  mockMutateCreateProject: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/tasks",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/features", () => ({
  FEATURES: { TASKS: true },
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
    userName: "Aadhithya",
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

vi.mock("sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
  },
}));

vi.mock("@radix-ui/react-dropdown-menu", () => ({
  Root: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Trigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Portal: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Content: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Item: ({
    children,
    onSelect,
  }: {
    children: React.ReactNode;
    onSelect?: () => void;
  }) => (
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

function makeMutationStub(mutateAsyncImpl = vi.fn().mockResolvedValue({})) {
  return {
    mutate: vi.fn(),
    mutateAsync: mutateAsyncImpl,
    isPending: false,
  };
}

describe("/tasks + New project immediate visibility", () => {
  let scrollIntoViewSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    scrollIntoViewSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoViewSpy,
    });

    mockUseTaskDetails.mockReturnValue({ data: null, isLoading: false });
    mockUseTaskMutations.mockReturnValue({
      createProject: {
        mutate: vi.fn(),
        mutateAsync: mockMutateCreateProject,
        isPending: false,
      },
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

  it("switches from Board to List -> Group by Project, highlights & scrolls the new 0-task project even with >20 existing tasks, and exposes it in Filters", async () => {
    const existingTasks = Array.from({ length: 22 }, (_, i) => ({
      id: `task-${i + 1}`,
      organization_id: "org-1",
      project_id: "proj-existing",
      parent_task_id: null,
      title: `Existing task ${i + 1}`,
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
      created_at: `2026-11-28T08:${String(i).padStart(2, "0")}:00.000Z`,
      updated_at: `2026-11-28T08:${String(i).padStart(2, "0")}:00.000Z`,
    }));

    const state = {
      tasks: existingTasks,
      projects: [
        {
          id: "proj-existing",
          organization_id: "org-1",
          department_id: null,
          name: "Existing Work",
          code: "EXW",
          description: null,
          status: "active",
          created_by: "user-admin",
          created_at: "2026-11-20T00:00:00.000Z",
        },
      ],
      employees: [
        {
          id: "user-admin",
          full_name: "Aadhithya",
          email: "admin@example.com",
          manager_id: null,
          status: "active",
          role: "admin",
        },
      ],
      departments: [],
      taskTypes: [],
      recurrences: [],
    };

    mockUseTasksData.mockImplementation(() => ({
      isLoading: false,
      data: { ...state },
      refetch: vi.fn(),
    }));

    const createdProject = {
      id: "proj-q4-launch",
      organization_id: "org-1",
      department_id: null,
      name: "Q4 Launch",
      code: "Q4L",
      description: null,
      status: "active",
      created_by: "user-admin",
      created_at: "2026-12-01T10:00:00.000Z",
    };

    mockMutateCreateProject.mockImplementation(async () => {
      state.projects = [createdProject, ...state.projects];
      return {
        success: true,
        project: createdProject,
        projectId: createdProject.id,
      };
    });

    const view = render(<TasksPage />);

    // Starts in Board view; Group by Project toolbar does not exist yet
    expect(screen.queryByRole("button", { name: /Group by Project/i })).toBeNull();

    // Open "+ New project" modal
    fireEvent.click(screen.getByRole("button", { name: /New project/i }));

    fireEvent.change(screen.getByPlaceholderText(/Q4 Payroll Modernization/i), {
      target: { value: "Q4 Launch" },
    });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\., PAY/i), {
      target: { value: "Q4L" },
    });

    fireEvent.click(screen.getByRole("button", { name: /^Create Project$/i }));

    await waitFor(() => {
      expect(mockMutateCreateProject).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Q4 Launch", code: "Q4L" })
      );
    });

    // Trigger re-render with updated query cache state (simulating React Query setQueryData notification)
    view.rerender(<TasksPage />);

    // Automatically switched to List view with Group by Project active
    const groupByProjectBtn = await screen.findByRole("button", {
      name: /Group by Project/i,
    });
    expect(groupByProjectBtn.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen.getByRole("button", { name: /Group by Assignee/i }).getAttribute("aria-pressed")
    ).toBe("false");

    // Newly created 0-task project row is visible, highlighted, scrolled into view, and has "+ Add task"
    const groupRow = document.querySelector(
      `tr[data-project-group-id="${createdProject.id}"]`
    );
    expect(groupRow).not.toBeNull();
    expect(groupRow?.getAttribute("data-highlighted")).toBe("true");
    expect(scrollIntoViewSpy).toHaveBeenCalled();

    expect(
      screen.getByRole("button", { name: "Add task to Q4L · Q4 Launch" })
    ).toBeTruthy();

    // Appears in the Filters project dropdown (even with 0 tasks)
    const filterOption = screen.getByRole("button", { name: "Q4L · Q4 Launch" });
    expect(filterOption).toBeTruthy();
  });

  it("shows newly created 0-task project immediately even when the workspace has 0 tasks total", async () => {
    const state = {
      tasks: [] as any[],
      projects: [] as any[],
      employees: [],
      departments: [],
      taskTypes: [],
      recurrences: [],
    };

    mockUseTasksData.mockImplementation(() => ({
      isLoading: false,
      data: { ...state },
      refetch: vi.fn(),
    }));

    const createdProject = {
      id: "proj-zero",
      organization_id: "org-1",
      department_id: null,
      name: "Zero Task Project",
      code: "ZTP",
      description: null,
      status: "active",
      created_by: "user-admin",
      created_at: "2026-12-01T10:00:00.000Z",
    };

    mockMutateCreateProject.mockImplementation(async () => {
      state.projects = [createdProject];
      return {
        success: true,
        project: createdProject,
        projectId: createdProject.id,
      };
    });

    const view = render(<TasksPage />);

    expect(screen.getByText("No tasks yet")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /New project/i }));
    fireEvent.change(screen.getByPlaceholderText(/Q4 Payroll Modernization/i), {
      target: { value: "Zero Task Project" },
    });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\., PAY/i), {
      target: { value: "ZTP" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Create Project$/i }));

    await waitFor(() => {
      expect(mockMutateCreateProject).toHaveBeenCalled();
    });

    view.rerender(<TasksPage />);

    expect(screen.queryByText("No tasks yet")).toBeNull();
    const groupRow = await waitFor(() => {
      const row = document.querySelector(`tr[data-project-group-id="${createdProject.id}"]`);
      expect(row).not.toBeNull();
      return row;
    });
    expect(groupRow?.getAttribute("data-highlighted")).toBe("true");
    expect(screen.getByText("No tasks in this project yet.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add task to ZTP · Zero Task Project" })
    ).toBeTruthy();
  });
});
