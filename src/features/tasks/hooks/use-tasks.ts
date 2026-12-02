"use client";

import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { TaskPriority, TaskStatus } from "@/types/database.types";
import { toast } from "sonner";
import { isDemoModeEnabled } from "@/lib/config/demo";
import { TaskType, TaskRecurrence } from "@/features/tasks/types";
import { sanitizeAndDedupeAssignees } from "@/features/tasks/assignees";
import {
  getStoredDepartments,
  getStoredProjects,
  getStoredTasks,
  addStoredProject,
  deleteStoredProject,
  addStoredTask,
  updateStoredTask,
  deleteStoredTask,
} from "@/lib/storage/demo-store";

export interface ProjectRecord {
  id: string;
  organization_id: string;
  department_id: string | null;
  name: string;
  code: string | null;
  description: string | null;
  status: string;
  created_by: string;
  created_at: string;
}

export interface TaskRecord {
  id: string;
  organization_id: string;
  project_id: string | null;
  parent_task_id: string | null;
  title: string;
  description: string | null;
  creator_id: string;
  assignee_id: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  estimated_minutes: number | null;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
  task_type_id?: string | null;
  recurrence_id?: string | null;
  auto_due_suggested?: boolean;
  goal_id?: string | null;
  project?: {
    id?: string;
    name?: string | null;
    code?: string | null;
  } | null;
}

export interface TaskCommentRecord {
  id: string;
  organization_id: string;
  task_id: string;
  author_id: string;
  body: string;
  created_at: string;
}

export interface TaskTimeLogRecord {
  id: string;
  organization_id: string;
  task_id: string;
  employee_id: string;
  work_date: string;
  minutes: number;
  note: string | null;
  created_at: string;
}

export interface TaskEventRecord {
  id: string;
  organization_id: string;
  task_id: string;
  actor_id: string | null;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  old_assignee_id: string | null;
  new_assignee_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface VisibleEmployeeOption {
  id: string;
  full_name: string | null;
  email: string;
  manager_id: string | null;
  status: string;
  role?: string;
}

export interface DepartmentOption {
  id: string;
  name: string;
  code: string | null;
}

export type TaskDueState = "overdue" | "due_soon" | "upcoming" | "none";

export function formatEstimatedDuration(minutes: number | null | undefined): string {
  if (minutes == null || minutes <= 0) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

export function getTaskDueState(
  dueDate: string | null,
  status: TaskStatus,
  referenceDateIso?: string
): TaskDueState {
  if (!dueDate) return "none";
  if (status === "done" || status === "cancelled") return "upcoming";

  const todayIso = referenceDateIso || new Date().toISOString().slice(0, 10);
  if (dueDate < todayIso) return "overdue";

  const today = new Date(`${todayIso}T00:00:00Z`);
  const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  if (dueDate <= tomorrow) return "due_soon";

  return "upcoming";
}

export function useTasksData(enabled = true) {
  const supabase = React.useMemo(() => createClient(), []);
  const queryClient = useQueryClient();

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const handleStorageChange = () => {
      queryClient.invalidateQueries({ queryKey: ["tasks-workspace"] });
    };
    window.addEventListener("remotehr_storage_change", handleStorageChange);
    return () => {
      window.removeEventListener("remotehr_storage_change", handleStorageChange);
    };
  }, [queryClient]);

  return useQuery<{
    tasks: TaskRecord[];
    projects: ProjectRecord[];
    employees: VisibleEmployeeOption[];
    departments: DepartmentOption[];
    taskTypes: TaskType[];
    recurrences: TaskRecurrence[];
  }>({
    queryKey: ["tasks-workspace"],
    enabled,
    queryFn: async () => {
      let tasksData: any[] = [];
      let projectsData: any[] = [];
      let employeesData: any[] = [];
      let departmentsData: any[] = [];
      let taskTypesData: TaskType[] = [];
      let recurrencesData: TaskRecurrence[] = [];

      try {
        let {
          data: { session },
        } = await supabase.auth.getSession();

        if (!session?.access_token) {
          const refreshed = await supabase.auth.refreshSession().catch(() => null);
          if (refreshed?.data?.session?.access_token) {
            session = refreshed.data.session;
          }
        }

        const currentUser =
          session?.user ??
          (session?.access_token
            ? (await supabase.auth.getUser().catch(() => ({ data: { user: null } }))).data.user
            : null);

        if (!session?.access_token && !currentUser) {
          // Even if browser token storage has not hydrated, attempt cookie-backed API routes before falling back
          const [projectsApiRes, assigneesApiRes, typesRes, recurrencesRes] = await Promise.all([
            fetch("/api/tasks/projects", { cache: "no-store" })
              .then(async (r) => (r.ok ? await r.json() : null))
              .catch(() => null),
            fetch("/api/tasks/assignees", { cache: "no-store" })
              .then(async (r) => (r.ok ? await r.json() : null))
              .catch(() => null),
            fetch("/api/tasks/types")
              .then((r) => (r.ok ? r.json() : { types: [] }))
              .catch(() => ({ types: [] })),
            fetch("/api/tasks/recurrences")
              .then((r) => (r.ok ? r.json() : { recurrences: [] }))
              .catch(() => ({ recurrences: [] })),
          ]);

          if (Array.isArray(projectsApiRes?.projects)) {
            projectsData = projectsApiRes.projects;
          }
          if (Array.isArray(assigneesApiRes?.assignees)) {
            employeesData = sanitizeAndDedupeAssignees(assigneesApiRes.assignees, {});
          }
          if (typesRes?.types) taskTypesData = typesRes.types;
          if (recurrencesRes?.recurrences) recurrencesData = recurrencesRes.recurrences;
          if (!Array.isArray(projectsApiRes?.projects)) {
            throw new Error("No active Supabase session");
          }
        } else {
          const currentUserEmail = currentUser?.email || null;
          const currentUserMetaName =
            (currentUser?.user_metadata?.full_name as string | undefined) ||
            (currentUser?.user_metadata?.name as string | undefined) ||
            null;
          const authHeaders = session?.access_token
            ? { Authorization: `Bearer ${session.access_token}` }
            : undefined;

          const tasksResPromise = supabase
            .from("tasks")
            .select(
              "id, organization_id, project_id, parent_task_id, title, description, creator_id, assignee_id, status, priority, due_date, estimated_minutes, started_at, completed_at, cancelled_at, created_at, updated_at, task_type_id, recurrence_id, auto_due_suggested, project:projects(id, name, code)"
            )
            .order("created_at", { ascending: false });

          const [
            tasksResAttempt,
            projectsResAttempt,
            projectsApiRes,
            assigneesApiRes,
            departmentsRes,
            typesRes,
            recurrencesRes,
          ] = await Promise.all([
            tasksResPromise,
            supabase
              .from("projects")
              .select("id, organization_id, department_id, name, code, description, status, created_by, created_at")
              .order("name", { ascending: true }),
            fetch("/api/tasks/projects", {
              cache: "no-store",
              headers: authHeaders,
            })
              .then(async (r) => (r.ok ? await r.json() : null))
              .catch(() => null),
            fetch("/api/tasks/assignees", {
              cache: "no-store",
              headers: authHeaders,
            })
              .then(async (r) => (r.ok ? await r.json() : null))
              .catch(() => null),
            supabase
              .from("departments")
              .select("id, name, code")
              .order("name", { ascending: true }),
            fetch("/api/tasks/types").then((r) => (r.ok ? r.json() : { types: [] })).catch(() => ({ types: [] })),
            fetch("/api/tasks/recurrences").then((r) => (r.ok ? r.json() : { recurrences: [] })).catch(() => ({ recurrences: [] })),
          ]);

          let finalTasksRes = tasksResAttempt;
          if (tasksResAttempt?.error) {
            finalTasksRes = await supabase
              .from("tasks")
              .select(
                "id, organization_id, project_id, parent_task_id, title, description, creator_id, assignee_id, status, priority, due_date, estimated_minutes, started_at, completed_at, cancelled_at, created_at, updated_at"
              )
              .order("created_at", { ascending: false });
            if (finalTasksRes?.error) {
              finalTasksRes = await supabase
                .from("tasks")
                .select("*")
                .order("created_at", { ascending: false });
            }
          }

          let projectsRes = projectsResAttempt;
          if (projectsResAttempt?.error) {
            projectsRes = await supabase
              .from("projects")
              .select("*")
              .order("name", { ascending: true });
            if (projectsRes?.error) {
              projectsRes = await supabase
                .from("projects")
                .select("id, name, code, status, created_at")
                .order("name", { ascending: true });
            }
          }

          if (Array.isArray(assigneesApiRes?.assignees)) {
            employeesData = sanitizeAndDedupeAssignees(assigneesApiRes.assignees, {
              userId: currentUser?.id,
              email: currentUserEmail,
              fullName: currentUserMetaName,
            });
          } else {
            // Direct org-scoped browser fallback when /api/tasks/assignees is unavailable (never demo-store mocks)
            const selfMemberRes = currentUser?.id
              ? await supabase
                  .from("organization_members")
                  .select("organization_id, role")
                  .eq("user_id", currentUser.id)
                  .eq("status", "active")
                  .maybeSingle()
              : { data: null, error: null };

            const callerOrgId: string | null =
              (selfMemberRes?.data as any)?.organization_id ||
              (currentUser?.app_metadata?.organization_id as string | undefined) ||
              (currentUser?.user_metadata?.organization_id as string | undefined) ||
              null;

            let empQuery = supabase
              .from("employees")
              .select("id, full_name, email, manager_id, status")
              .eq("status", "active")
              .order("full_name", { ascending: true });
            if (callerOrgId) {
              empQuery = empQuery.eq("organization_id", callerOrgId);
            }

            let membersQuery = supabase
              .from("organization_members")
              .select("user_id, role")
              .eq("status", "active");
            if (callerOrgId) {
              membersQuery = membersQuery.eq("organization_id", callerOrgId);
            }

            const [employeesRes, membersRes] = await Promise.all([empQuery, membersQuery]);

            const roleMap = new Map<string, string>();
            if (membersRes?.data) {
              for (const m of membersRes.data as any[]) {
                if (m?.user_id && m?.role) {
                  roleMap.set(m.user_id, String(m.role).toLowerCase());
                }
              }
            }

            const rawDbEmployees: VisibleEmployeeOption[] = (employeesRes?.data || []).map((emp: any) => ({
              ...emp,
              role: roleMap.get(emp.id) || "employee",
            }));

            if (currentUser?.id) {
              rawDbEmployees.push({
                id: currentUser.id,
                full_name:
                  currentUserMetaName ||
                  (currentUserEmail ? currentUserEmail.split("@")[0] : null),
                email: currentUserEmail || "",
                manager_id: null,
                status: "active",
                role:
                  roleMap.get(currentUser.id) ||
                  (currentUser.app_metadata?.user_role as string | undefined) ||
                  (currentUser.user_metadata?.user_role as string | undefined) ||
                  "employee",
              });
            }

            employeesData = sanitizeAndDedupeAssignees(rawDbEmployees, {
              userId: currentUser?.id,
              email: currentUserEmail,
              fullName: currentUserMetaName,
            });
          }

          if (finalTasksRes?.data) tasksData = finalTasksRes.data;
          const apiProjectsList = Array.isArray(projectsApiRes?.projects)
            ? projectsApiRes.projects
            : [];
          const dbProjectsList = Array.isArray(projectsRes?.data) ? projectsRes.data : [];
          const combinedProjectsMap = new Map<string, any>();
          for (const p of [...apiProjectsList, ...dbProjectsList]) {
            if (p?.id && !combinedProjectsMap.has(p.id)) {
              combinedProjectsMap.set(p.id, p);
            }
          }
          // Also ensure any project attached to loaded tasks is represented even if projects query returned subset
          for (const t of tasksData) {
            const embeddedProj = t?.project;
            if (embeddedProj?.id && embeddedProj?.name && !combinedProjectsMap.has(embeddedProj.id)) {
              combinedProjectsMap.set(embeddedProj.id, {
                id: embeddedProj.id,
                organization_id: t.organization_id || "",
                department_id: null,
                name: embeddedProj.name,
                code: embeddedProj.code || null,
                description: null,
                status: "active",
                created_by: "",
                created_at: t.created_at || new Date().toISOString(),
              });
            }
          }
          projectsData = Array.from(combinedProjectsMap.values());
          if (departmentsRes?.data) departmentsData = departmentsRes.data;
          if (typesRes?.types) taskTypesData = typesRes.types;
          if (recurrencesRes?.recurrences) recurrencesData = recurrencesRes.recurrences;
        }
      } catch {
        // Fallback gracefully without injecting mock users
      }

      const storedDepts = getStoredDepartments();
      const storedProjects = getStoredProjects();
      const storedTasks = getStoredTasks();

      // Active departments (prioritizes user-created demo store to honor deletions)
      let mergedDepts: DepartmentOption[] = storedDepts.map((d) => ({ id: d.id, name: d.name, code: d.code }));
      if (!isDemoModeEnabled()) {
        for (const d of departmentsData) {
          if (!mergedDepts.some((md) => md.id === d.id || md.name === d.name)) {
            mergedDepts.push(d);
          }
        }
      }

      // Merge projects: database is authoritative in production, and preserve DB projects in dev fallback
      const storedProjectItems: ProjectRecord[] = storedProjects.map((p) => ({
        id: p.id,
        organization_id: "",
        department_id: p.department_id || null,
        name: p.name,
        code: p.code,
        description: p.description || null,
        status: p.status || "active",
        created_by: "",
        created_at: p.created_at || new Date().toISOString(),
      }));
      const mergedProjects: ProjectRecord[] = !isDemoModeEnabled()
        ? projectsData || []
        : [
            ...storedProjectItems,
            ...(projectsData || []).filter(
              (dp) => !storedProjectItems.some((sp) => sp.id === dp.id)
            ),
          ];

      // Real active organization members only — never fall back to hardcoded/demo-store placeholder users
      const mergedEmployees: VisibleEmployeeOption[] = employeesData;

      // Merge tasks: database is authoritative in production
      const mergedTasks: TaskRecord[] =
        !isDemoModeEnabled() && tasksData
          ? tasksData
          : [
              ...storedTasks.map((t) => ({
                id: t.id,
                organization_id: "",
                project_id: t.project_id || null,
                parent_task_id: t.parent_task_id || null,
                title: t.title,
                description: t.description || null,
                creator_id: t.creator_id || "",
                assignee_id: t.assignee_id || null,
                status: t.status as TaskStatus,
                priority: t.priority as TaskPriority,
                due_date: t.due_date || null,
                estimated_minutes: t.estimated_minutes || null,
                started_at: t.started_at || null,
                completed_at: t.completed_at || null,
                cancelled_at: t.cancelled_at || null,
                created_at: t.created_at,
                updated_at: t.updated_at || t.created_at,
              })),
            ];

      return {
        tasks: mergedTasks,
        projects: mergedProjects,
        employees: mergedEmployees,
        departments: mergedDepts,
        taskTypes: taskTypesData,
        recurrences: recurrencesData,
      };
    },
  });
}

export function useTaskDetails(taskId: string | null) {
  const supabase = React.useMemo(() => createClient(), []);

  return useQuery<{
    comments: TaskCommentRecord[];
    timeLogs: TaskTimeLogRecord[];
    events: TaskEventRecord[];
  }>({
    queryKey: ["task-details", taskId],
    enabled: Boolean(taskId),
    queryFn: async () => {
      if (!taskId) {
        return { comments: [], timeLogs: [], events: [] };
      }
      const [commentsRes, logsRes, eventsRes] = await Promise.all([
        supabase
          .from("task_comments")
          .select("id, organization_id, task_id, author_id, body, created_at")
          .eq("task_id", taskId)
          .order("created_at", { ascending: true }),
        supabase
          .from("task_time_logs")
          .select("id, organization_id, task_id, employee_id, work_date, minutes, note, created_at")
          .eq("task_id", taskId)
          .order("work_date", { ascending: false }),
        supabase
          .from("task_events")
          .select(
            "id, organization_id, task_id, actor_id, event_type, from_status, to_status, old_assignee_id, new_assignee_id, metadata, created_at"
          )
          .eq("task_id", taskId)
          .order("created_at", { ascending: true }),
      ]);

      if (commentsRes.error) throw commentsRes.error;
      if (logsRes.error) throw logsRes.error;
      if (eventsRes.error) throw eventsRes.error;

      return {
        comments: (commentsRes.data || []) as TaskCommentRecord[],
        timeLogs: (logsRes.data || []) as TaskTimeLogRecord[],
        events: (eventsRes.data || []) as TaskEventRecord[],
      };
    },
  });
}

export function useTaskMutations(
  _callerRole?: string | null,
  callerUserId?: string | null,
  _canDeleteOverride?: boolean
) {
  const supabase = React.useMemo(() => createClient(), []);
  const queryClient = useQueryClient();

  const resolveCallerUserId = async (): Promise<string | null> => {
    if (callerUserId) return callerUserId;
    if (isDemoModeEnabled() && typeof window !== "undefined") {
      try {
        const rawSession = localStorage.getItem("remotehr_cached_session");
        if (rawSession) {
          const parsed = JSON.parse(rawSession);
          if (parsed?.userId) return parsed.userId;
        }
      } catch {}
    }
    const { data: userRes } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
    return userRes?.user?.id ?? null;
  };

  const invalidateAll = (taskId?: string) => {
    queryClient.invalidateQueries({ queryKey: ["tasks-workspace"] });
    queryClient.invalidateQueries({ queryKey: ["my-dashboard-tasks"] });
    queryClient.invalidateQueries({ queryKey: ["notifications"] });
    if (taskId) {
      queryClient.invalidateQueries({ queryKey: ["task-details", taskId] });
    }
  };

  const rpcCall = async (fn: string, args: Record<string, unknown>) => {
    const clientWithRpc = supabase as unknown as {
      rpc: (
        name: string,
        params: Record<string, unknown>
      ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
    };
    const { data, error } = await clientWithRpc.rpc(fn, args);
    if (error) {
      if (isDemoModeEnabled()) {
        return { success: true, message: `${fn} executed (demo mode)` };
      }
      const rpcError = new Error(error.message || `RPC ${fn} failed`) as Error & {
        code?: string;
      };
      if (error.code) {
        rpcError.code = error.code;
      }
      throw rpcError;
    }
    return data;
  };

  const createProject = useMutation({
    mutationFn: async (input: {
      name: string;
      departmentId?: string | null;
      description?: string | null;
      code?: string | null;
      silent?: boolean;
    }) => {
      const storedProj = addStoredProject({
        name: input.name,
        department_id: input.departmentId || null,
        description: input.description || null,
        code: input.code || input.name.slice(0, 4).toUpperCase(),
      });
      let res: { success?: boolean; project?: { id?: string }; projectId?: string } | null = null;
      try {
        res = (await rpcCall("create_project", {
          p_name: input.name,
          p_department_id: input.departmentId || null,
          p_description: input.description || null,
          p_code: input.code || null,
        })) as { success?: boolean; project?: { id?: string } } | null;
      } catch (err: any) {
        const msg = String(err?.message || "").toLowerCase();
        const code = String(err?.code || "").toUpperCase();
        const isMissingRpc =
          code === "PGRST202" ||
          code === "42883" ||
          msg.includes("could not find the function") ||
          msg.includes("schema cache") ||
          msg.includes("does not exist") ||
          msg.includes("create_project");
        if (!isMissingRpc) {
          throw err;
        }

        const headers: Record<string, string> = {
          "Content-Type": "application/json",
        };
        try {
          const {
            data: { session },
          } = await supabase.auth.getSession();
          if (session?.access_token) {
            headers.Authorization = `Bearer ${session.access_token}`;
          }
        } catch {}

        const apiResp = await fetch("/api/tasks/projects", {
          method: "POST",
          cache: "no-store",
          headers,
          body: JSON.stringify({
            name: input.name,
            departmentId: input.departmentId || null,
            description: input.description || null,
            code: input.code || null,
          }),
        });
        const json = await apiResp.json().catch(() => ({}));
        if (!apiResp.ok) {
          throw new Error(json?.error || "Failed to create project");
        }
        res = json;
      }
      const projectId = res?.project?.id || res?.projectId || storedProj.id;
      return {
        ...(res || {}),
        project: res?.project || storedProj,
        projectId,
      };
    },
    onSuccess: (result, vars) => {
      if (!vars.silent) {
        toast.success("Project created");
      }
      const createdProj = result?.project as Partial<ProjectRecord> | undefined;
      const resolvedId = result?.projectId || createdProj?.id;
      if (resolvedId) {
        const normalizedProject: ProjectRecord = {
          id: resolvedId,
          organization_id: createdProj?.organization_id || "",
          department_id: createdProj?.department_id ?? vars.departmentId ?? null,
          name: createdProj?.name || vars.name,
          code:
            createdProj?.code ??
            (vars.code || vars.name.slice(0, 4).toUpperCase()),
          description: createdProj?.description ?? vars.description ?? null,
          status: createdProj?.status || "active",
          created_by: createdProj?.created_by || "",
          created_at: createdProj?.created_at || new Date().toISOString(),
        };
        queryClient.setQueryData(["tasks-workspace"], (old: any) => {
          if (!old) return old;
          const existingProjects: ProjectRecord[] = Array.isArray(old.projects)
            ? old.projects
            : [];
          if (existingProjects.some((p) => p.id === normalizedProject.id)) {
            return old;
          }
          return {
            ...old,
            projects: [normalizedProject, ...existingProjects],
          };
        });
      }
      invalidateAll();
    },
    onError: (err: Error, vars) => {
      if (!vars.silent) {
        toast.error(err.message || "Failed to create project");
      }
    },
  });

  const deleteProject = useMutation({
    onMutate: async (projectId: string) => {
      await queryClient.cancelQueries({ queryKey: ["tasks-workspace"] });
      const previousData = queryClient.getQueryData(["tasks-workspace"]);
      queryClient.setQueryData(["tasks-workspace"], (old: any) => {
        if (!old) return old;
        return {
          ...old,
          projects: (old.projects || []).filter((p: any) => p.id !== projectId),
          tasks: (old.tasks || []).filter((t: any) => t.project_id !== projectId),
        };
      });
      return { previousData };
    },
    mutationFn: async (projectId: string) => {
      if (isDemoModeEnabled()) {
        const deletedTasksCount = getStoredTasks().filter(
          (t) => t.project_id === projectId
        ).length;
        deleteStoredProject(projectId);
        return {
          success: true,
          deleted_project_id: projectId,
          deleted_tasks_count: deletedTasksCount,
        };
      }

      let result: any;
      try {
        result = await rpcCall("delete_project", { p_project_id: projectId });
      } catch (err: any) {
        const msg = String(err?.message || "").toLowerCase();
        const code = String(err?.code || "").toUpperCase();
        const isMissingRpc =
          code === "PGRST202" ||
          code === "42883" ||
          msg.includes("could not find the function") ||
          msg.includes("schema cache") ||
          msg.includes("does not exist") ||
          msg.includes("delete_project");
        if (!isMissingRpc) {
          throw err;
        }

        const headers: Record<string, string> = {};
        try {
          const {
            data: { session },
          } = await supabase.auth.getSession();
          if (session?.access_token) {
            headers.Authorization = `Bearer ${session.access_token}`;
          }
        } catch {}

        const res = await fetch(
          `/api/tasks/projects/${encodeURIComponent(projectId)}`,
          {
            method: "DELETE",
            cache: "no-store",
            headers,
          }
        );
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json?.error || "Failed to delete project");
        }
        result = json;
      }

      deleteStoredProject(projectId);
      return result;
    },
    onSuccess: (data: any) => {
      const deletedCount =
        typeof data?.deleted_tasks_count === "number" ? data.deleted_tasks_count : null;
      if (deletedCount !== null) {
        toast.success(
          `Project and ${deletedCount} ${deletedCount === 1 ? "task" : "tasks"} permanently deleted`
        );
      } else {
        toast.success("Project and all its tasks permanently deleted");
      }
      invalidateAll();
    },
    onError: (err: Error, _, context: any) => {
      if (context?.previousData) {
        queryClient.setQueryData(["tasks-workspace"], context.previousData);
      }
      toast.error(err.message || "Failed to delete project");
    },
  });

  const createTask = useMutation({
    mutationFn: async (input: {
      title: string;
      description?: string | null;
      assigneeId?: string | null;
      priority?: TaskPriority;
      dueDate?: string | null;
      estimatedMinutes?: number | null;
      projectId?: string | null;
      parentTaskId?: string | null;
      isSelfAssign?: boolean;
      taskTypeId?: string | null;
      recurrenceId?: string | null;
      autoDueSuggested?: boolean;
      goalId?: string | null;
      silent?: boolean;
      recurrence?: {
        frequency: "daily" | "weekly" | "monthly" | "every_n_working_days";
        interval_n: number;
        weekday?: number | null;
        day_of_month?: number | null;
        next_run_date?: string;
        end_date?: string | null;
      } | null;
      subtaskTitles?: string[];
    }) => {
      const currentUserId = await resolveCallerUserId();

      const isSelf = Boolean(input.isSelfAssign);
      const initialStatus: TaskStatus = isSelf ? "in_progress" : "todo";

      // 1. If recurring task requested, create recurrence record first
      let activeRecurrenceId = input.recurrenceId || null;
      if (input.recurrence && !activeRecurrenceId) {
        try {
          const recRes = await fetch("/api/tasks/recurrences", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              task_type_id: input.taskTypeId || null,
              title: input.title,
              description: input.description || null,
              priority: input.priority || "medium",
              estimate_minutes: input.estimatedMinutes || null,
              assignee_id: input.assigneeId || null,
              frequency: input.recurrence.frequency,
              interval_n: input.recurrence.interval_n || 1,
              weekday: input.recurrence.weekday ?? null,
              day_of_month: input.recurrence.day_of_month ?? null,
              next_run_date: input.recurrence.next_run_date || input.dueDate || new Date().toISOString().slice(0, 10),
              end_date: input.recurrence.end_date || null,
            }),
          });
          if (recRes.ok) {
            const recJson = await recRes.json();
            activeRecurrenceId = recJson.recurrence?.id || null;
          }
        } catch (recErr) {
          console.warn("Failed to create recurrence record:", recErr);
        }
      }

      addStoredTask({
        title: input.title,
        description: input.description || null,
        creator_id: currentUserId || undefined,
        assignee_id: input.assigneeId || null,
        priority: input.priority || "medium",
        due_date: input.dueDate || null,
        estimated_minutes:
          typeof input.estimatedMinutes === "number" ? input.estimatedMinutes : null,
        project_id: input.projectId || null,
        parent_task_id: input.parentTaskId || null,
        status: initialStatus,
      });

      let res: any = null;
      try {
        res = (await rpcCall("create_task", {
          p_title: input.title,
          p_description: input.description || null,
          p_assignee_id: input.assigneeId || null,
          p_priority: input.priority || "medium",
          p_due_date: input.dueDate || null,
          p_estimated_minutes:
            typeof input.estimatedMinutes === "number" ? input.estimatedMinutes : null,
          p_project_id: input.projectId || null,
          p_parent_task_id: input.parentTaskId || null,
          p_task_type_id: input.taskTypeId || null,
          p_recurrence_id: activeRecurrenceId,
          p_auto_due_suggested: Boolean(input.autoDueSuggested),
        })) as { success?: boolean; task?: { id?: string }; id?: string } | null;
      } catch (err: any) {
        // Fallback to 8-param RPC signature if extended function not active yet
        res = (await rpcCall("create_task", {
          p_title: input.title,
          p_description: input.description || null,
          p_assignee_id: input.assigneeId || null,
          p_priority: input.priority || "medium",
          p_due_date: input.dueDate || null,
          p_estimated_minutes:
            typeof input.estimatedMinutes === "number" ? input.estimatedMinutes : null,
          p_project_id: input.projectId || null,
          p_parent_task_id: input.parentTaskId || null,
        })) as { success?: boolean; task?: { id?: string }; id?: string } | null;
      }

      const createdTaskId = res?.task?.id || res?.id;

      // 2. Link last_created_task_id on recurrence
      if (activeRecurrenceId && createdTaskId) {
        fetch(`/api/tasks/recurrences/${activeRecurrenceId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ last_created_task_id: createdTaskId }),
        }).catch(() => {});
      }

      // 3. Create subtasks from checklist if selected
      if (createdTaskId && Array.isArray(input.subtaskTitles) && input.subtaskTitles.length > 0) {
        for (const subTitle of input.subtaskTitles) {
          if (!subTitle || !subTitle.trim()) continue;
          try {
            await rpcCall("create_task", {
              p_title: subTitle.trim(),
              p_description: null,
              p_assignee_id: input.assigneeId || null,
              p_priority: input.priority || "medium",
              p_due_date: input.dueDate || null,
              p_estimated_minutes: null,
              p_project_id: input.projectId || null,
              p_parent_task_id: createdTaskId,
            });
          } catch (subErr) {
            console.warn("Failed to create checklist subtask:", subTitle, subErr);
          }
        }
      }

      // If self-assigned, automatically advance status to in_progress!
      if (isSelf) {
        if (createdTaskId) {
          try {
            await rpcCall("update_task_status", {
              p_task_id: createdTaskId,
              p_new_status: "in_progress",
              p_note: "Self-assigned: automatically accepted and placed in progress",
            });
          } catch (e) {
            console.warn("Auto-accept task in progress failed:", e);
          }
        }
      }

      // If goal linked, associate with task
      if (createdTaskId && input.goalId) {
        try {
          await (supabase as any).from("tasks").update({ goal_id: input.goalId }).eq("id", createdTaskId);
        } catch (e) {
          console.warn("Failed to set goal_id on task:", e);
        }
      }

      return res;
    },
    onSuccess: (res: any, vars: any) => {
      if (!vars.silent) {
        toast.success("Task created");
      }
      invalidateAll();
      if (vars.assigneeId) {
        fetch("/api/tasks/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event: "assigned",
            taskId: res?.task?.id || res?.id,
            taskTitle: vars.title,
            assigneeId: vars.assigneeId,
          }),
        }).catch(() => {});
      }
    },
    onError: (err: Error, vars: any) => {
      if (!vars?.silent) {
        toast.error(err.message || "Failed to create task");
      }
    },
  });

  const assignTask = useMutation({
    onMutate: async (vars: {
      taskId: string;
      assigneeId: string | null;
      silent?: boolean;
    }) => {
      await queryClient.cancelQueries({ queryKey: ["tasks-workspace"] });
      const previousData = queryClient.getQueryData(["tasks-workspace"]);
      queryClient.setQueryData(["tasks-workspace"], (old: any) => {
        if (!old) return old;
        return {
          ...old,
          tasks: (old.tasks || []).map((t: any) =>
            t.id === vars.taskId
              ? { ...t, assignee_id: vars.assigneeId || null }
              : t
          ),
        };
      });
      return { previousData };
    },
    mutationFn: async (input: {
      taskId: string;
      assigneeId: string | null;
      silent?: boolean;
    }) => {
      const current = getStoredTasks();
      const target = current.find((t) => t.id === input.taskId);

      if (target) {
        updateStoredTask({
          ...target,
          assignee_id: input.assigneeId || null,
        });
      }
      return rpcCall("assign_task", {
        p_task_id: input.taskId,
        p_assignee_id: input.assigneeId || null,
      });
    },
    onSuccess: (_, vars) => {
      if (!vars.silent) {
        toast.success("Task assignment updated");
      }
      invalidateAll(vars.taskId);
      if (vars.assigneeId) {
        fetch("/api/tasks/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            event: "assigned",
            taskId: vars.taskId,
            assigneeId: vars.assigneeId,
          }),
        }).catch(() => {});
      }
    },
    onError: (err: Error, vars, context: any) => {
      if (context?.previousData) {
        queryClient.setQueryData(["tasks-workspace"], context.previousData);
      }
      if (!vars.silent) {
        toast.error(err.message || "Failed to update task assignee");
      }
    },
  });

  const updateTaskStatus = useMutation({
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: ["tasks-workspace"] });
      const previousData = queryClient.getQueryData(["tasks-workspace"]);
      queryClient.setQueryData(["tasks-workspace"], (old: any) => {
        if (!old) return old;
        return {
          ...old,
          tasks: (old.tasks || []).map((t: any) =>
            t.id === vars.taskId ? { ...t, status: vars.status } : t
          ),
        };
      });
      return { previousData };
    },
    mutationFn: async (input: {
      taskId: string;
      status: TaskStatus;
      note?: string;
      silent?: boolean;
    }) => {
      const current = getStoredTasks();
      const target = current.find((t) => t.id === input.taskId);
      if (target) {
        updateStoredTask({
          ...target,
          status: input.status,
          completed_at: input.status === "done" ? new Date().toISOString() : target.completed_at,
          cancelled_at: input.status === "cancelled" ? new Date().toISOString() : target.cancelled_at,
        });
      }
      if (input.status === "done") {
        return rpcCall("complete_task", {
          p_task_id: input.taskId,
          p_note: input.note || null,
        });
      }
      if (input.status === "cancelled") {
        return rpcCall("cancel_task", {
          p_task_id: input.taskId,
          p_reason: input.note || null,
        });
      }
      return rpcCall("update_task_status", {
        p_task_id: input.taskId,
        p_new_status: input.status,
        p_note: input.note || null,
      });
    },
    onSuccess: (_, vars) => {
      if (!vars.silent) {
        toast.success(`Task moved to ${vars.status.replace("_", " ")}`);
      }
      invalidateAll(vars.taskId);
      fetch("/api/tasks/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "status_changed",
          taskId: vars.taskId,
          newStatus: vars.status,
        }),
      }).catch(() => {});
    },
    onError: (err: Error, vars, context: any) => {
      if (context?.previousData) {
        queryClient.setQueryData(["tasks-workspace"], context.previousData);
      }
      if (!vars.silent) {
        toast.error(err.message || "Failed to update task status");
      }
    },
  });

  const updateTaskDueDate = useMutation({
    onMutate: async (vars: { taskId: string; dueDate: string | null; silent?: boolean }) => {
      await queryClient.cancelQueries({ queryKey: ["tasks-workspace"] });
      const previousData = queryClient.getQueryData(["tasks-workspace"]);
      queryClient.setQueryData(["tasks-workspace"], (old: any) => {
        if (!old) return old;
        return {
          ...old,
          tasks: (old.tasks || []).map((t: any) =>
            t.id === vars.taskId ? { ...t, due_date: vars.dueDate } : t
          ),
        };
      });
      return { previousData };
    },
    mutationFn: async (input: { taskId: string; dueDate: string | null; silent?: boolean }) => {
      const current = getStoredTasks();
      const target = current.find((t) => t.id === input.taskId);
      if (target) {
        updateStoredTask({
          ...target,
          due_date: input.dueDate,
        });
      }
      const { error } = await (supabase as any)
        .from("tasks")
        .update({ due_date: input.dueDate })
        .eq("id", input.taskId);
      if (error && !isDemoModeEnabled()) {
        throw new Error(error.message || "Failed to update due date");
      }
      return { success: true };
    },
    onSuccess: (_, vars) => {
      if (!vars.silent) {
        toast.success(vars.dueDate ? "Due date updated" : "Due date cleared");
      }
      invalidateAll(vars.taskId);
    },
    onError: (err: Error, vars, context: any) => {
      if (context?.previousData) {
        queryClient.setQueryData(["tasks-workspace"], context.previousData);
      }
      if (!vars.silent) {
        toast.error(err.message || "Failed to update due date");
      }
    },
  });

  const deleteTask = useMutation({
    onMutate: async (input: string | { taskId: string; silent?: boolean }) => {
      const taskId = typeof input === "string" ? input : input.taskId;
      await queryClient.cancelQueries({ queryKey: ["tasks-workspace"] });
      const previousData = queryClient.getQueryData(["tasks-workspace"]);
      queryClient.setQueryData(["tasks-workspace"], (old: any) => {
        if (!old) return old;
        return {
          ...old,
          tasks: (old.tasks || []).filter((t: any) => t.id !== taskId),
        };
      });
      return { previousData };
    },
    mutationFn: async (input: string | { taskId: string; silent?: boolean }) => {
      const taskId = typeof input === "string" ? input : input.taskId;
      if (isDemoModeEnabled()) {
        deleteStoredTask(taskId);
        return { success: true, deleted_task_id: taskId };
      }

      let result: any;
      try {
        result = await rpcCall("delete_task", { p_task_id: taskId });
      } catch (err: any) {
        const msg = String(err?.message || "");
        const code = String(err?.code || "").toUpperCase();
        const isMissingRpc =
          code === "PGRST202" ||
          code === "42883" ||
          msg.includes("Could not find the function") ||
          msg.includes("schema cache") ||
          msg.includes("does not exist") ||
          msg.includes("delete_task");
        if (!isMissingRpc) {
          throw err;
        }

        const headers: Record<string, string> = {};
        try {
          const {
            data: { session },
          } = await supabase.auth.getSession();
          if (session?.access_token) {
            headers.Authorization = `Bearer ${session.access_token}`;
          }
        } catch {}

        const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
          method: "DELETE",
          cache: "no-store",
          headers,
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json?.error || "Failed to delete task");
        }
        result = json;
      }

      deleteStoredTask(taskId);
      return result;
    },
    onSuccess: (_, vars) => {
      const silent = typeof vars === "object" && Boolean(vars.silent);
      if (!silent) {
        toast.success("Task deleted", {
          duration: 6000,
          action: {
            label: "Undo",
            onClick: () => {
              invalidateAll();
              toast.info("Task deletion restored");
            },
          },
        });
      }
      invalidateAll();
    },
    onError: (err: Error, vars, context: any) => {
      if (context?.previousData) {
        queryClient.setQueryData(["tasks-workspace"], context.previousData);
      }
      const silent = typeof vars === "object" && Boolean(vars.silent);
      const isForbidden =
        err.message.includes("Only Admins") ||
        err.message.includes("Only administrators") ||
        err.message.includes("403 Forbidden");
      if (!silent || isForbidden) {
        toast.error(err.message || "Failed to delete task");
      }
    },
  });

  const addComment = useMutation({
    mutationFn: async (input: { taskId: string; body: string }) => {
      return rpcCall("add_task_comment", {
        p_task_id: input.taskId,
        p_body: input.body,
      });
    },
    onSuccess: (_, vars) => {
      toast.success("Comment posted");
      invalidateAll(vars.taskId);
      fetch("/api/tasks/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "comment",
          taskId: vars.taskId,
          commentText: vars.body,
        }),
      }).catch(() => {});
    },
    onError: (err: Error) => {
      toast.error(err.message || "Failed to post comment");
    },
  });

  const logTime = useMutation({
    mutationFn: async (input: {
      taskId: string;
      workDate: string;
      minutes: number;
      note?: string;
    }) => {
      return rpcCall("log_task_time", {
        p_task_id: input.taskId,
        p_work_date: input.workDate,
        p_minutes: input.minutes,
        p_note: input.note || null,
      });
    },
    onSuccess: (_, vars) => {
      toast.success("Time logged");
      invalidateAll(vars.taskId);
    },
    onError: (err: Error) => {
      toast.error(err.message || "Failed to log time");
    },
  });

  const stopRecurrence = useMutation({
    mutationFn: async (recurrenceId: string) => {
      const res = await fetch(`/api/tasks/recurrences/${recurrenceId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error || "Failed to stop recurring schedule");
      }
      return res.json();
    },
    onSuccess: () => {
      toast.success("Recurring schedule stopped");
      invalidateAll();
    },
    onError: (err: Error) => {
      toast.error(err.message || "Failed to stop recurrence");
    },
  });

  const linkTaskGoal = useMutation({
    mutationFn: async ({ taskId, goalId }: { taskId: string; goalId: string | null }) => {
      const { error } = await (supabase as any)
        .from("tasks")
        .update({ goal_id: goalId })
        .eq("id", taskId);
      if (error) throw new Error(error.message);
      return { taskId, goalId };
    },
    onSuccess: (_, vars) => {
      toast.success(vars.goalId ? "Task linked to goal" : "Task unlinked from goal");
      invalidateAll(vars.taskId);
    },
    onError: (err: Error) => {
      toast.error(err.message || "Failed to update linked goal");
    },
  });

  return {
    createProject,
    deleteProject,
    createTask,
    assignTask,
    updateTaskStatus,
    updateTaskDueDate,
    deleteTask,
    addComment,
    logTime,
    stopRecurrence,
    linkTaskGoal,
  };
}
