import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextRequest, NextResponse } from "next/server";

const {
  mockVerifyAdminRouteCaller,
  mockGetSupabaseAdminConfigError,
  mockAdminFrom,
  mockSupabaseRpc,
  mockGetSession,
  mockRevalidatePath,
  mockToastSuccess,
  mockToastError,
} = vi.hoisted(() => ({
  mockVerifyAdminRouteCaller: vi.fn(),
  mockGetSupabaseAdminConfigError: vi.fn(),
  mockAdminFrom: vi.fn(),
  mockSupabaseRpc: vi.fn(),
  mockGetSession: vi.fn(),
  mockRevalidatePath: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("next/cache", () => ({
  revalidatePath: (...args: any[]) => mockRevalidatePath(...args),
}));

vi.mock("@/features/auth/admin-guard", () => ({
  verifyAdminRouteCaller: (...args: any[]) => mockVerifyAdminRouteCaller(...args),
}));

vi.mock("@/lib/supabase/admin-config", () => ({
  getSupabaseAdminConfigError: () => mockGetSupabaseAdminConfigError(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({
    from: (...args: any[]) => mockAdminFrom(...args),
  }),
  supabaseAdmin: {
    from: (...args: any[]) => mockAdminFrom(...args),
  },
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    rpc: (...args: any[]) => mockSupabaseRpc(...args),
    auth: {
      getSession: (...args: any[]) => mockGetSession(...args),
      getUser: async () => ({ data: { user: { id: "admin-1" } } }),
    },
  }),
}));

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => false,
}));

vi.mock("sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
    info: vi.fn(),
  },
}));

import { DELETE } from "@/app/api/tasks/projects/[id]/route";
import { useTaskMutations } from "@/features/tasks/hooks/use-tasks";

function buildMockProjectDb(options?: {
  memberOrgId?: string;
  memberRole?: string;
  projectOrgId?: string;
  projectCreatorId?: string;
}) {
  const memberOrgId = options?.memberOrgId ?? "org-1";
  const memberRole = options?.memberRole ?? "admin";
  const projectOrgId = options?.projectOrgId ?? "org-1";
  const projectCreatorId = options?.projectCreatorId ?? "admin-1";

  const deletedTables: string[] = [];
  const updatedTables: string[] = [];
  const auditInserts: any[] = [];
  let projectExists = true;

  mockAdminFrom.mockImplementation((table: string) => {
    const chain: any = {
      _mode: "select",
      _filters: {} as Record<string, any>,
      _inFilters: {} as Record<string, any>,
      select: () => chain,
      limit: () => chain,
      update: () => {
        chain._mode = "update";
        return chain;
      },
      delete: () => {
        chain._mode = "delete";
        return chain;
      },
      insert: (payload: any) => {
        if (table === "audit_logs") auditInserts.push(payload);
        return Promise.resolve({ data: payload, error: null });
      },
      eq: (col: string, val: any) => {
        chain._filters[col] = val;
        return chain;
      },
      in: (col: string, vals: any[]) => {
        chain._inFilters[col] = vals;
        return chain;
      },
      maybeSingle: async () => {
        if (table === "organization_members") {
          return {
            data: { organization_id: memberOrgId, role: memberRole, status: "active" },
            error: null,
          };
        }
        if (table === "employees") {
          return {
            data: { organization_id: memberOrgId },
            error: null,
          };
        }
        if (table === "projects") {
          const matchesOrg = chain._filters.organization_id === projectOrgId;
          if (!projectExists || !matchesOrg || chain._filters.id !== "proj-1") {
            return { data: null, error: null };
          }
          return {
            data: {
              id: "proj-1",
              organization_id: projectOrgId,
              name: "Q4 Launch",
              created_by: projectCreatorId,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      then: (resolve: any, reject?: any) => {
        if (chain._mode === "select" && table === "organization_members") {
          return Promise.resolve({
            data: [{ organization_id: memberOrgId, role: memberRole, status: "active" }],
            error: null,
          }).then(resolve, reject);
        }
        if (chain._mode === "select" && table === "tasks") {
          return Promise.resolve({
            data: [{ id: "task-a" }, { id: "task-b" }],
            error: null,
          }).then(resolve, reject);
        }
        if (chain._mode === "update") {
          updatedTables.push(table);
          return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        }
        if (chain._mode === "delete") {
          deletedTables.push(table);
          if (table === "projects") {
            projectExists = false;
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          }
          if (table === "tasks") {
            return Promise.resolve({
              data: [{ id: "task-a" }, { id: "task-b" }],
              error: null,
            }).then(resolve, reject);
          }
        }
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      },
    };
    return chain;
  });

  return { deletedTables, updatedTables, auditInserts };
}

describe("Project deletion fallback on /tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSupabaseAdminConfigError.mockReturnValue(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("DELETE /api/tasks/projects/[id] cleans task/recurrence dependents, deletes project and tasks, and revalidates", async () => {
    mockVerifyAdminRouteCaller.mockResolvedValue({
      context: {
        userId: "admin-1",
        organizationId: "org-1",
        role: "admin",
        aal: "aal2",
      },
      supabase: {
        rpc: vi.fn().mockResolvedValue({
          data: null,
          error: {
            code: "PGRST202",
            message: "Could not find the function public.delete_project(p_project_id) in the schema cache",
          },
        }),
      },
    });

    const { deletedTables, updatedTables, auditInserts } = buildMockProjectDb();

    const req = new NextRequest("http://localhost:3000/api/tasks/projects/proj-1", {
      method: "DELETE",
    });
    const res = await DELETE(req, { params: Promise.resolve({ id: "proj-1" }) });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({
      success: true,
      deleted_project_id: "proj-1",
      deleted_tasks_count: 2,
    });
    expect(updatedTables).toContain("task_recurrences");
    expect(updatedTables).toContain("tasks");
    expect(deletedTables).toEqual(
      expect.arrayContaining(["task_comments", "task_time_logs", "task_events", "tasks", "projects"])
    );
    expect(auditInserts).toHaveLength(1);
    expect(auditInserts[0].action).toBe("PROJECT_DELETED");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/tasks");
  });

  it("DELETE /api/tasks/projects/[id] rejects regular non-creator employee with 403", async () => {
    mockVerifyAdminRouteCaller.mockResolvedValue({
      response: NextResponse.json(
        { error: "Forbidden: You do not have permission to delete this project." },
        { status: 403 }
      ),
    });

    buildMockProjectDb({
      memberRole: "employee",
      projectCreatorId: "admin-1",
    });

    const req = new NextRequest("http://localhost:3000/api/tasks/projects/proj-1", {
      method: "DELETE",
    });
    const res = await DELETE(req, { params: Promise.resolve({ id: "proj-1" }) });

    expect(res.status).toBe(403);
  });

  it("useTaskMutations().deleteProject falls back to DELETE /api/tasks/projects/[id] on PGRST202 schema cache error and clears project & tasks cache", async () => {
    mockSupabaseRpc.mockResolvedValue({
      data: null,
      error: {
        code: "PGRST202",
        message: "Could not find the function public.delete_project(p_project_id) in the schema cache",
      },
    });
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: "token-proj-123" } },
    });

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        deleted_project_id: "proj-1",
        deleted_tasks_count: 1,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData(["tasks-workspace"], {
      projects: [
        { id: "proj-1", name: "Q4 Launch" },
        { id: "proj-2", name: "Keep Me" },
      ],
      tasks: [
        { id: "t-1", project_id: "proj-1", title: "Inside deleted project" },
        { id: "t-2", project_id: "proj-2", title: "Keep task" },
      ],
    });

    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);

    const { result } = renderHook(() => useTaskMutations("admin", "admin-1", true), {
      wrapper,
    });

    await act(async () => {
      await result.current.deleteProject.mutateAsync("proj-1");
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/tasks/projects/proj-1",
        expect.objectContaining({
          method: "DELETE",
          cache: "no-store",
          headers: expect.objectContaining({
            Authorization: "Bearer token-proj-123",
          }),
        })
      );
      expect(mockToastSuccess).toHaveBeenCalledWith(
        "Project and 1 task permanently deleted"
      );
      expect(mockToastError).not.toHaveBeenCalled();
    });

    const workspaceAfter = queryClient.getQueryData<any>(["tasks-workspace"]);
    expect(workspaceAfter.projects.map((p: any) => p.id)).toEqual(["proj-2"]);
    expect(workspaceAfter.tasks.map((t: any) => t.id)).toEqual(["t-2"]);
  });
});
