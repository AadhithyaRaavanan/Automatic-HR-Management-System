import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextRequest, NextResponse } from "next/server";

const {
  mockVerifyAdminRouteCaller,
  mockAdminFrom,
  mockSupabaseRpc,
  mockGetSession,
  mockToastSuccess,
  mockToastError,
} = vi.hoisted(() => ({
  mockVerifyAdminRouteCaller: vi.fn(),
  mockAdminFrom: vi.fn(),
  mockSupabaseRpc: vi.fn(),
  mockGetSession: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("@/features/auth/admin-guard", () => ({
  verifyAdminRouteCaller: (...args: any[]) => mockVerifyAdminRouteCaller(...args),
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

import { DELETE } from "@/app/api/tasks/[id]/route";
import { useTaskMutations } from "@/features/tasks/hooks/use-tasks";

function buildMockDb(options?: {
  memberOrgId?: string;
  memberRole?: string;
  taskOrgId?: string;
}) {
  const memberOrgId = options?.memberOrgId ?? "org-real-999";
  const memberRole = options?.memberRole ?? "admin";
  const taskOrgId = options?.taskOrgId ?? "org-real-999";

  const deletedTables: string[] = [];
  const updatedTables: string[] = [];
  const auditInserts: any[] = [];
  let taskExists = true;

  mockAdminFrom.mockImplementation((table: string) => {
    const chain: any = {
      _mode: "select",
      _filters: {} as Record<string, any>,
      select: () => chain,
      update: () => {
        chain._mode = "update";
        return chain;
      },
      delete: () => {
        chain._mode = "delete";
        return chain;
      },
      insert: (payload: any) => {
        if (table === "audit_logs") {
          auditInserts.push(payload);
        }
        return Promise.resolve({ data: payload, error: null });
      },
      eq: (col: string, val: any) => {
        chain._filters[col] = val;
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
        if (table === "tasks") {
          const matchesOrg = chain._filters.organization_id === taskOrgId;
          if (!taskExists || !matchesOrg || chain._filters.id !== "task-123") {
            return { data: null, error: null };
          }
          return {
            data: {
              id: "task-123",
              organization_id: taskOrgId,
              title: "Admin deletable task",
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      then: (resolve: any, reject?: any) => {
        if (chain._mode === "update") {
          updatedTables.push(table);
        } else if (chain._mode === "delete") {
          deletedTables.push(table);
          if (table === "tasks") {
            taskExists = false;
          }
        }
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      },
    };
    return chain;
  });

  return { deletedTables, updatedTables, auditInserts };
}

describe("Admin task deletion fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("DELETE /api/tasks/[id] resolves Admin org_id via organization_members, cleans dependents, and deletes the task", async () => {
    mockVerifyAdminRouteCaller.mockResolvedValue({
      context: {
        userId: "admin-1",
        organizationId: "org-real-999",
        role: "admin",
        aal: "aal2",
      },
      supabase: {
        rpc: vi.fn().mockResolvedValue({
          data: null,
          error: {
            code: "PGRST202",
            message: "Could not find the function public.delete_task(p_task_id) in the schema cache",
          },
        }),
      },
    });

    const db = buildMockDb({ memberOrgId: "org-real-999", memberRole: "admin", taskOrgId: "org-real-999" });

    const req = new NextRequest("http://localhost:3000/api/tasks/task-123", {
      method: "DELETE",
    });
    const res = await DELETE(req, { params: Promise.resolve({ id: "task-123" }) });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({ success: true, deleted_task_id: "task-123" });
    expect(db.updatedTables).toEqual(expect.arrayContaining(["tasks", "task_recurrences"]));
    expect(db.deletedTables).toEqual(
      expect.arrayContaining(["task_comments", "task_time_logs", "task_events", "tasks"])
    );
    expect(db.auditInserts).toHaveLength(1);
    expect(db.auditInserts[0]).toMatchObject({
      organization_id: "org-real-999",
      actor_id: "admin-1",
      action: "TASK_DELETED",
      record_id: "task-123",
    });
  });

  it("DELETE /api/tasks/[id] rejects non-admin callers with 403", async () => {
    mockVerifyAdminRouteCaller.mockResolvedValue({
      response: NextResponse.json(
        { error: "Forbidden: Only administrators can delete tasks." },
        { status: 403 }
      ),
    });

    buildMockDb({ memberOrgId: "org-real-999", memberRole: "employee", taskOrgId: "org-real-999" });

    const req = new NextRequest("http://localhost:3000/api/tasks/task-123", {
      method: "DELETE",
    });
    const res = await DELETE(req, { params: Promise.resolve({ id: "task-123" }) });
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error).toContain("Only administrators can delete tasks");
  });

  it("useTaskMutations().deleteTask falls back to DELETE /api/tasks/[id] on PGRST202 schema cache error and updates cache", async () => {
    mockSupabaseRpc.mockResolvedValue({
      data: null,
      error: {
        code: "PGRST202",
        message:
          "Could not find the function public.delete_task(p_task_id) in the schema cache",
      },
    });
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: "admin-jwt-123" } },
    });

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true, deleted_task_id: "task-123" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(["tasks-workspace"], {
      tasks: [
        { id: "task-123", title: "Remove me" },
        { id: "task-456", title: "Keep me" },
      ],
      projects: [],
    });

    const wrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client: queryClient }, children);

    const { result } = renderHook(() => useTaskMutations("admin", "admin-1"), {
      wrapper,
    });

    await act(async () => {
      const res = await result.current.deleteTask.mutateAsync({ taskId: "task-123" });
      expect(res).toEqual({ success: true, deleted_task_id: "task-123" });
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/tasks/task-123",
      expect.objectContaining({
        method: "DELETE",
        cache: "no-store",
        headers: expect.objectContaining({
          Authorization: "Bearer admin-jwt-123",
        }),
      })
    );

    const cached: any = queryClient.getQueryData(["tasks-workspace"]);
    expect(cached.tasks).toEqual([{ id: "task-456", title: "Keep me" }]);
    await waitFor(() => {
      expect(mockToastSuccess).toHaveBeenCalledWith("Task permanently deleted");
    });
    expect(mockToastError).not.toHaveBeenCalled();
  });
});
