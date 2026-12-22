"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FEATURES, isTasksEnabledForUser } from "@/lib/features";
import { isDemoModeEnabled } from "@/lib/config/demo";
import { AppShell, useAppSession } from "@/components/shell/app-shell";
import { StatusPill } from "@/components/shared/status-pill";
import { EmptyState } from "@/components/shared/empty-state";
import {
  AttachmentDropzone,
  type AttachmentPreviewItem,
} from "@/components/shared/attachment-dropzone";
import { useTasksData, useTaskDetails, useTaskMutations, getTaskDueState, formatEstimatedDuration, TaskRecord } from "@/features/tasks/hooks/use-tasks";
import { TaskPriority, TaskStatus } from "@/types/database.types";
import { TaskType } from "@/features/tasks/types";
import { calculateWorkingDaysAhead, computeAutoEstimatedMinutes } from "@/lib/date/working-days";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { CheckSquare, Plus, LayoutGrid, List, Search, AlertTriangle, MessageSquare, FolderPlus, X, Calendar, Timer, Send, UserCheck, Repeat, Sparkles, Layers, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Target, Users, Download, Trash2, Play, RotateCcw, Paperclip } from "lucide-react";

import {
  buildBoardColumnStorageKey,
  getInitialExpandedColumns,
  loadSavedBoardColumnState,
  saveBoardColumnState,
} from "@/features/tasks/board-columns";
import {DueBadge, TaskTypeBadge, getInitials, FilterDropdownMenu, TableSortColumn, STATUS_SORT_ORDER, PRIORITY_SORT_ORDER, SortableTableHeader, TaskTableRow, KanbanTaskCard } from "./task-views";
import { AssignmentScopeControls } from "./assignment-scope-controls";
import {
  ProjectAssignmentType,
  canDepartmentHeadManageTask,
  filterDepartmentPeople,
  getHeadedDepartmentIds,
  getProjectDepartmentIds,
  isProjectAssignedToUser,
  resolveDepartmentInchargeLock,
  resolveTaskSettingsFromProject,
} from "@/features/tasks/project-access";

const STATUS_COLUMNS: Array<{ key: TaskStatus; label: string; hint: string }> = [
  { key: "todo", label: "To Do", hint: "Queued work" },
  { key: "in_progress", label: "In Progress", hint: "Active execution" },
  { key: "blocked", label: "Blocked", hint: "Needs unblocking" },
  { key: "done", label: "Completed", hint: "Finished work" },
  { key: "cancelled", label: "Cancelled", hint: "Closed without delivery" },
];

const PRIORITY_OPTIONS: TaskPriority[] = ["urgent", "high", "medium", "low"];

function getPresetDateIso(offsetDays: number, timeZone: string = "Asia/Kolkata"): string {
  const now = new Date();
  const kolkataStr = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const [y, m, d] = kolkataStr.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1, d + offsetDays));
  const ty = target.getUTCFullYear();
  const tm = String(target.getUTCMonth() + 1).padStart(2, "0");
  const td = String(target.getUTCDate()).padStart(2, "0");
  return `${ty}-${tm}-${td}`;
}

function formatDueDateDisplay(dateStr: string): string {
  if (!dateStr) return "";
  const today = getPresetDateIso(0);
  const tomorrow = getPresetDateIso(1);
  const dayAfterTomorrow = getPresetDateIso(2);
  if (dateStr === today) return "Today";
  if (dateStr === tomorrow) return "Tomorrow";
  if (dateStr === dayAfterTomorrow) return "Day after tomorrow";
  try {
    const [y, m, d] = dateStr.slice(0, 10).split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
  } catch {
    return dateStr;
  }
}

function TasksWorkspaceContent() {
  const router = useRouter();
  const {
    userId,
    organizationId,
    userRole,
    fullName: currentUserName,
    userEmail: currentUserEmail,
    isLoaded: sessionLoaded,
  } = useAppSession();
  const tasksEnabled = isTasksEnabledForUser(currentUserEmail);

  React.useEffect(() => {
    if (sessionLoaded && !tasksEnabled) {
      router.replace("/");
    }
  }, [router, sessionLoaded, tasksEnabled]);
  const canShowAdminToggle =
    process.env.NODE_ENV === "development" || isDemoModeEnabled();
  const [adminModeEnabled, setAdminModeEnabled] = React.useState<boolean>(
    () => userRole === "admin"
  );
  React.useEffect(() => {
    setAdminModeEnabled(userRole === "admin");
  }, [userRole]);
  const effectiveCanDelete = canShowAdminToggle
    ? adminModeEnabled
    : userRole === "admin";

  const { data, isLoading, isError, refetch } = useTasksData(Boolean(userId));
  const mutations = useTaskMutations(
    userRole,
    userId,
    canShowAdminToggle ? adminModeEnabled : undefined
  );
  const isRegularEmployee = userRole === "employee" || userRole === "team_lead";

  const [viewMode, setViewMode] = React.useState<"board" | "list">("board");
  const [scope, setScope] = React.useState<"mine" | "team">(
    userRole === "employee" ? "mine" : "team"
  );
  const [searchQuery, setSearchQuery] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<string>("all");
  const [priorityFilter, setPriorityFilter] = React.useState<string>("all");
  const [dueFilter, setDueFilter] = React.useState<string>("all");
  const [assigneeFilter, setAssigneeFilter] = React.useState<string>("all");
  const [projectFilter, setProjectFilter] = React.useState<string>("all");
  const [typeFilter, setTypeFilter] = React.useState<string>("all");
  const [recurringFilter, setRecurringFilter] = React.useState<string>("all");

  const [blockingTaskId, setBlockingTaskId] = React.useState<string | null>(null);
  const [cancelReason, setCancelReason] = React.useState("");
  const [blockingReason, setBlockingReason] = React.useState("");
  const taskOpener = React.useRef<HTMLElement | null>(null);
  const openTask = (id: string) => {
    taskOpener.current = document.activeElement as HTMLElement;
    setSelectedTaskId(id);
  };
  const closeTask = () => {
    setSelectedTaskId(null);
    setCancelReason("");
    setBlockingReason("");
    setBlockingTaskId(null);
    requestAnimationFrame(() => taskOpener.current?.focus());
  };
  const [selectedTaskId, setSelectedTaskId] = React.useState<string | null>(null);
  const [selectedTaskIds, setSelectedTaskIds] = React.useState<Set<string>>(() => new Set());
  const [tableSortBy, setTableSortBy] = React.useState<TableSortColumn | null>(null);
  const [tableSortDir, setTableSortDir] = React.useState<"asc" | "desc">("asc");
  const [groupByAssignee, setGroupByAssignee] = React.useState<boolean>(false);
  const [groupByProject, setGroupByProject] = React.useState<boolean>(false);
  const [openAssigneeGroupId, setOpenAssigneeGroupId] = React.useState<string | null>(null);
  const [openProjectGroupId, setOpenProjectGroupId] = React.useState<string | null>(null);
  const [pinnedProjectId, setPinnedProjectId] = React.useState<string | null>(null);
  const [highlightedProjectId, setHighlightedProjectId] = React.useState<string | null>(null);
  const projectRowRefs = React.useRef<Record<string, HTMLTableRowElement | null>>({});
  const [tablePage, setTablePage] = React.useState<number>(1);
  const [isBulkUpdating, setIsBulkUpdating] = React.useState<boolean>(false);
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = React.useState<boolean>(false);
  const [bulkDueDateOpen, setBulkDueDateOpen] = React.useState<boolean>(false);
  const [bulkCustomDueDate, setBulkCustomDueDate] = React.useState<string>("");
  const [activeStatusPage, setActiveStatusPage] = React.useState<TaskStatus | null>(null);
  const [expandedColumns, setExpandedColumns] = React.useState<Record<string, boolean>>({});
  const hasSavedBoardPrefRef = React.useRef<boolean>(false);
  const boardInitializedKeyRef = React.useRef<string>("");
  const boardContainerRef = React.useRef<HTMLDivElement | null>(null);
  const boardStorageKey = React.useMemo(
    () => buildBoardColumnStorageKey(userId, organizationId),
    [userId, organizationId]
  );

  // Load persisted column preferences when user/organization context changes
  React.useEffect(() => {
    const saved = loadSavedBoardColumnState(boardStorageKey);
    if (saved) {
      hasSavedBoardPrefRef.current = true;
      boardInitializedKeyRef.current = boardStorageKey;
      setExpandedColumns(saved);
    } else {
      hasSavedBoardPrefRef.current = false;
      boardInitializedKeyRef.current = "";
    }
  }, [boardStorageKey]);

  const [createTaskOpen, setCreateTaskOpen] = React.useState(false);
  const [stagedTaskFiles, setStagedTaskFiles] = React.useState<File[]>([]);
  const [drawerAttachments, setDrawerAttachments] = React.useState<AttachmentPreviewItem[]>([]);
  const [loadingDrawerAttachments, setLoadingDrawerAttachments] = React.useState(false);
  const [uploadingDrawerAttachment, setUploadingDrawerAttachment] = React.useState(false);
  const [drawerAttachmentsMigrationPending, setDrawerAttachmentsMigrationPending] = React.useState(false);
  const [createProjectOpen, setCreateProjectOpen] = React.useState(false);
  const [projectToDelete, setProjectToDelete] = React.useState<{
    id: string;
    name: string;
  } | null>(null);
  const [taskToDelete, setTaskToDelete] = React.useState<TaskRecord | null>(null);
  const [rejectingTask, setRejectingTask] = React.useState<TaskRecord | null>(null);
  const [rejectReason, setRejectReason] = React.useState("");
  const [dueDateError, setDueDateError] = React.useState("");

  const toggleColumnAccordion = React.useCallback(
    (statusId: string) => {
      hasSavedBoardPrefRef.current = true;
      setExpandedColumns((prev) => {
        const next = { ...prev, [statusId]: !prev[statusId] };
        saveBoardColumnState(boardStorageKey, next);
        return next;
      });
    },
    [boardStorageKey]
  );

  // Active Holidays for working day calculation
  const [holidays, setHolidays] = React.useState<Array<{ date: string }>>([]);
  React.useEffect(() => {
    const supabase = createClient();
    supabase
      .from("holidays")
      .select("date")
      .eq("is_active", true)
      .then(({ data }) => {
        if (data) setHolidays(data);
      });
  }, []);

  // Create task form state
  const [selectedTypeId, setSelectedTypeId] = React.useState<string>("");
  const [newTitle, setNewTitle] = React.useState("");
  const [newDescription, setNewDescription] = React.useState("");
  const [newAssigneeId, setNewAssigneeId] = React.useState<string>("");
  const [newPriority, setNewPriority] = React.useState<TaskPriority>("medium");
  const [newDueDate, setNewDueDate] = React.useState<string>("");
  const [showCustomDatePicker, setShowCustomDatePicker] = React.useState<boolean>(false);
  const [suggestedDueText, setSuggestedDueText] = React.useState<string>("");
  const [autoDueSuggested, setAutoDueSuggested] = React.useState<boolean>(false);
  const [newProjectId, setNewProjectId] = React.useState<string>("");
  const [taskAssignmentType, setTaskAssignmentType] =
    React.useState<ProjectAssignmentType>("company");
  const [taskDepartmentIds, setTaskDepartmentIds] = React.useState<string[]>([]);
  const [selectedChecklist, setSelectedChecklist] = React.useState<string[]>([]);

  // Recurrence form state
  const [isRepeating, setIsRepeating] = React.useState<boolean>(false);
  const [repeatFrequency, setRepeatFrequency] = React.useState<"daily" | "weekly" | "monthly" | "every_n_working_days">("weekly");
  const [repeatInterval, setRepeatInterval] = React.useState<number>(1);
  const [repeatWeekday, setRepeatWeekday] = React.useState<number>(1);
  const [repeatDayOfMonth, setRepeatDayOfMonth] = React.useState<number>(1);
  const [repeatEndDate, setRepeatEndDate] = React.useState<string>("");

  // Linked Goal State (Phase 5)
  const [newGoalId, setNewGoalId] = React.useState<string>("");
  const [assigneeGoals, setAssigneeGoals] = React.useState<Array<{ id: string; title: string; status: string }>>([]);
  const [drawerGoals, setDrawerGoals] = React.useState<Array<{ id: string; title: string; status: string }>>([]);

  // Fetch active goals for task dialog assignee
  React.useEffect(() => {
    const targetId = newAssigneeId || userId;
    if (!targetId || !FEATURES.KPI) {
      setAssigneeGoals([]);
      return;
    }
    fetch(`/api/kpi/goals?employee_id=${encodeURIComponent(targetId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const active = (data?.goals || []).filter((g: any) => g.status !== "done");
        setAssigneeGoals(active);
      })
      .catch(() => setAssigneeGoals([]));
  }, [newAssigneeId, userId]);

  // Edit tracking: only fields the user hasn't edited yet are filled by Type selection
  const editedFields = React.useRef<Set<string>>(new Set());

  // Log Time on Task Completion Prompt State
  const [logTimePromptTask, setLogTimePromptTask] = React.useState<TaskRecord | null>(null);
  const [logTimeMinutes, setLogTimeMinutes] = React.useState<string>("60");
  const [logTimeNote, setLogTimeNote] = React.useState<string>("");

  // Create project form state
  const [projName, setProjName] = React.useState("");
  const [projCode, setProjCode] = React.useState("");
  const [projAssignmentType, setProjAssignmentType] = React.useState<ProjectAssignmentType>("company");
  const [projDepartmentIds, setProjDepartmentIds] = React.useState<string[]>([]);
  const [projInchargeId, setProjInchargeId] = React.useState("");
  const [projDesc, setProjDesc] = React.useState("");

  // Drawer interactions state
  const [commentBody, setCommentBody] = React.useState("");
  const [timeDate, setTimeDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [timeMinutes, setTimeMinutes] = React.useState("30");
  const [timeNote, setTimeNote] = React.useState("");

  // Open ?task=<id> from notification deep link
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const taskParam = params.get("task");
    if (taskParam) {
      setSelectedTaskId(taskParam);
    }
  }, []);

  const tasks = React.useMemo(() => data?.tasks || [], [data?.tasks]);
  const projects = React.useMemo(() => data?.projects || [], [data?.projects]);
  const employees = React.useMemo(() => data?.employees || [], [data?.employees]);
  const departments = React.useMemo(() => data?.departments || [], [data?.departments]);
  const taskTypes = React.useMemo(() => data?.taskTypes || [], [data?.taskTypes]);
  const recurrences = React.useMemo(() => data?.recurrences || [], [data?.recurrences]);

  const employeeNameMap = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const emp of employees) {
      map.set(emp.id, emp.full_name || emp.email);
    }
    return map;
  }, [employees]);

  const employeeDeptMap = React.useMemo(() => {
    const map = new Map<string, string | null>();
    for (const emp of employees) {
      map.set(emp.id, emp.department_id || null);
    }
    return map;
  }, [employees]);

  const projectLookup = React.useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects]
  );

  const departmentNameMap = React.useMemo(
    () => new Map(departments.map((d) => [d.id, d.name])),
    [departments]
  );

  const typeNameMap = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const tt of taskTypes) {
      map.set(tt.id, tt.name);
    }
    return map;
  }, [taskTypes]);

  const projectNameMap = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) {
      map.set(p.id, p.code ? `${p.code} · ${p.name}` : p.name);
    }
    return map;
  }, [projects]);

  const currentUserEmp = React.useMemo(() => {
    if (!userId && !currentUserName && !currentUserEmail) return undefined;
    const byId = userId ? employees.find((e) => e.id === userId) : undefined;
    if (byId) return byId;
    const targetName = currentUserName?.trim().toLowerCase();
    if (targetName && targetName !== "you") {
      const byName = employees.find(
        (e) => e.full_name?.trim().toLowerCase() === targetName
      );
      if (byName) return byName;
    }
    const targetEmail = currentUserEmail?.trim().toLowerCase();
    if (targetEmail) {
      return employees.find(
        (e) => e.email?.trim().toLowerCase() === targetEmail
      );
    }
    return undefined;
  }, [employees, userId, currentUserName, currentUserEmail]);

  const currentEmployeeId = currentUserEmp?.id || null;

  const headedDeptIds = React.useMemo(
    () => getHeadedDepartmentIds([userId, currentEmployeeId], departments),
    [userId, currentEmployeeId, departments]
  );
  const isDepartmentHead = headedDeptIds.length > 0;
  const isAdminOrHr = userRole === "admin" || userRole === "hr";
  const isRestrictedDeptHead = isDepartmentHead && !isAdminOrHr;

  React.useEffect(() => {
    if (isDepartmentHead || userRole === "manager" || userRole === "hr" || userRole === "admin") {
      setScope("team");
    } else if (userRole === "employee") {
      setScope("mine");
    }
  }, [userRole, isDepartmentHead]);

  const myAssignedProjects = React.useMemo(() => {
    if (!isRestrictedDeptHead) return projects;
    return projects.filter(
      (p) =>
        isProjectAssignedToUser(p, userId, headedDeptIds) ||
        isProjectAssignedToUser(p, currentEmployeeId, headedDeptIds)
    );
  }, [isRestrictedDeptHead, projects, userId, currentEmployeeId, headedDeptIds]);

  const myAssignedProjectIds = React.useMemo(
    () => new Set(myAssignedProjects.map((p) => p.id)),
    [myAssignedProjects]
  );

  const projectInchargeLock = React.useMemo(
    () =>
      projAssignmentType === "department"
        ? resolveDepartmentInchargeLock(projDepartmentIds, departments)
        : { isLocked: false, lockedInchargeId: null, headIds: [], headEntries: [] },
    [projAssignmentType, projDepartmentIds, departments]
  );

  React.useEffect(() => {
    if (projAssignmentType !== "department") return;
    if (projectInchargeLock.isLocked && projectInchargeLock.lockedInchargeId) {
      setProjInchargeId(projectInchargeLock.lockedInchargeId);
    } else if (projectInchargeLock.headIds.length > 1) {
      if (!projectInchargeLock.headIds.includes(projInchargeId)) {
        setProjInchargeId(projectInchargeLock.headIds[0]);
      }
    }
  }, [projAssignmentType, projectInchargeLock, projInchargeId]);

  const selectedTaskProject = React.useMemo(
    () => (newProjectId ? projectLookup.get(newProjectId) || null : null),
    [newProjectId, projectLookup]
  );

  const inheritedTaskSettings = React.useMemo(
    () => resolveTaskSettingsFromProject(selectedTaskProject, departments),
    [selectedTaskProject, departments]
  );

  const effectiveTaskAssignmentType: ProjectAssignmentType = inheritedTaskSettings
    ? inheritedTaskSettings.assignmentType
    : taskAssignmentType;

  const effectiveTaskDepartmentIds = React.useMemo(
    () =>
      inheritedTaskSettings
        ? inheritedTaskSettings.departmentIds
        : taskDepartmentIds,
    [inheritedTaskSettings, taskDepartmentIds]
  );

  const taskInchargeLock = React.useMemo(
    () =>
      effectiveTaskAssignmentType === "department"
        ? resolveDepartmentInchargeLock(effectiveTaskDepartmentIds, departments)
        : { isLocked: false, lockedInchargeId: null, headIds: [], headEntries: [] },
    [effectiveTaskAssignmentType, effectiveTaskDepartmentIds, departments]
  );

  const isPureEmployee = isRegularEmployee && !isDepartmentHead;
  const inchargeProjectIds = React.useMemo(
    () =>
      new Set(
        projects
          .filter((p) => p.incharge_id && p.incharge_id === userId)
          .map((p) => p.id)
      ),
    [projects, userId]
  );
  const canCreateTasks = userRole === "admin" || inchargeProjectIds.size > 0;
  const isTaskAssigneeLockedByProject = Boolean(
    inheritedTaskSettings?.isAssigneeLocked &&
      inheritedTaskSettings.inchargeId &&
      !isRestrictedDeptHead &&
      !isPureEmployee
  );
  const isTaskAssigneeLockedByDeptHead = Boolean(
    !inheritedTaskSettings &&
      effectiveTaskAssignmentType === "department" &&
      taskInchargeLock.isLocked &&
      taskInchargeLock.lockedInchargeId &&
      !isRestrictedDeptHead &&
      !isPureEmployee
  );

  const effectiveTaskAssigneeId = isTaskAssigneeLockedByProject
    ? inheritedTaskSettings?.inchargeId || ""
    : isTaskAssigneeLockedByDeptHead
    ? taskInchargeLock.lockedInchargeId || ""
    : newAssigneeId;

  const taskAssigneeLockedReason = isTaskAssigneeLockedByProject
    ? `Project ${selectedTaskProject?.name || "setting"}`
    : isTaskAssigneeLockedByDeptHead
    ? "Department Head"
    : null;

  React.useEffect(() => {
    if (inheritedTaskSettings || taskAssignmentType !== "department") return;
    if (taskInchargeLock.isLocked && taskInchargeLock.lockedInchargeId) {
      setNewAssigneeId(taskInchargeLock.lockedInchargeId);
    } else if (taskInchargeLock.headIds.length > 1) {
      if (!taskInchargeLock.headIds.includes(newAssigneeId)) {
        setNewAssigneeId(taskInchargeLock.headIds[0]);
      }
    }
  }, [inheritedTaskSettings, taskAssignmentType, taskInchargeLock, newAssigneeId]);

  const actualCurrentUserName = React.useMemo(() => {
    const empName = currentUserEmp?.full_name?.trim();
    if (empName && empName !== "You") return empName;
    const sessionName = currentUserName?.trim();
    if (sessionName && sessionName !== "You") return sessionName;
    const emailSource = currentUserEmp?.email || currentUserEmail || "";
    if (emailSource.includes("@")) return emailSource.split("@")[0];
    if (emailSource) return emailSource;
    return null;
  }, [currentUserEmp, currentUserName, currentUserEmail]);

  const isCurrentUserEmployee = React.useCallback(
    (emp: { id: string; full_name?: string | null; email?: string | null }) => {
      if (userId && emp.id === userId) return true;
      if (currentEmployeeId && emp.id === currentEmployeeId) return true;
      const empName = emp.full_name?.trim().toLowerCase();
      if (
        actualCurrentUserName &&
        empName &&
        empName === actualCurrentUserName.trim().toLowerCase()
      ) {
        return true;
      }
      const empEmail = emp.email?.trim().toLowerCase();
      if (
        currentUserEmail &&
        empEmail &&
        empEmail === currentUserEmail.trim().toLowerCase()
      ) {
        return true;
      }
      return false;
    },
    [userId, currentEmployeeId, actualCurrentUserName, currentUserEmail]
  );

  const isAssignedToMe = React.useCallback(
    (
      task: Pick<TaskRecord, "assignee_id"> & {
        assignee?: { full_name?: string | null } | null;
      }
    ) => {
      if (!task.assignee_id) return false;
      if (userId && task.assignee_id === userId) return true;
      if (currentEmployeeId && task.assignee_id === currentEmployeeId) return true;
      const empMatch = employees.find((e) => e.id === task.assignee_id);
      if (empMatch && isCurrentUserEmployee(empMatch)) return true;
      const assigneeName =
        task.assignee?.full_name?.trim().toLowerCase() ||
        employeeNameMap.get(task.assignee_id)?.trim().toLowerCase();
      if (
        actualCurrentUserName &&
        assigneeName &&
        assigneeName === actualCurrentUserName.trim().toLowerCase()
      ) {
        return true;
      }
      return false;
    },
    [
      userId,
      currentEmployeeId,
      employees,
      isCurrentUserEmployee,
      employeeNameMap,
      actualCurrentUserName,
    ]
  );

  const formatPerson = (id: string | null) => {
    if (!id) return "Unassigned";
    if (isAssignedToMe({ assignee_id: id })) {
      const mapName = employeeNameMap.get(id)?.trim();
      const resolved =
        (mapName && mapName !== "You" ? mapName : null) || actualCurrentUserName;
      return resolved ? `You (${resolved})` : "You";
    }
    return employeeNameMap.get(id) || "Team Member";
  };

  const formatAssigneeOptionLabel = (emp: {
    id: string;
    full_name: string | null;
    email: string;
  }) => {
    if (!isCurrentUserEmployee(emp)) {
      return emp.full_name || emp.email || "Team Member";
    }
    const empName = emp.full_name?.trim();
    const resolved =
      (empName && empName !== "You" ? empName : null) ||
      actualCurrentUserName ||
      (emp.email ? emp.email.split("@")[0] : null);
    return resolved ? `You (${resolved})` : "You";
  };

  // Permitted assignee choices for creating/reassigning tasks according to authority hierarchy
  const assignableEmployees = React.useMemo(() => {
    let list: typeof employees;
    if (userRole === "admin") {
      list = employees;
    } else if (userRole === "hr") {
      list = employees.filter(
        (e) =>
          isCurrentUserEmployee(e) ||
          e.role === "employee" ||
          e.role === "hr" ||
          e.role === "manager"
      );
    } else if (isDepartmentHead) {
      // Department heads assign tasks to people within their headed department(s) + self
      list = filterDepartmentPeople(employees, headedDeptIds, userId);
    } else if (userRole === "manager") {
      list = employees.filter(
        (e) =>
          isCurrentUserEmployee(e) ||
          (e.role === "employee" && (!e.manager_id || e.manager_id === userId))
      );
    } else {
      list = employees.filter((e) => isCurrentUserEmployee(e));
    }

    const deduped: typeof employees = [];
    const seenIds = new Set<string>();
    const seenEmails = new Set<string>();
    let seenSelf = false;
    for (const emp of list) {
      if (!emp?.id) continue;
      if (isCurrentUserEmployee(emp)) {
        if (seenSelf) continue;
        seenSelf = true;
      }
      const idKey = emp.id.trim();
      const emailKey = emp.email?.trim().toLowerCase() || "";
      if (seenIds.has(idKey)) continue;
      if (emailKey && seenEmails.has(emailKey)) continue;
      seenIds.add(idKey);
      if (emailKey) seenEmails.add(emailKey);
      deduped.push(emp);
    }

    if (userId && !seenSelf) {
      const existingSelf = employees.find((e) => isCurrentUserEmployee(e));
      const selfOption = existingSelf || {
        id: userId,
        full_name: actualCurrentUserName || currentUserEmail || "Current User",
        email: currentUserEmail || "",
        manager_id: null,
        status: "active",
        role: userRole,
      };
      return [selfOption, ...deduped];
    }

    return deduped;
  }, [
    employees,
    userId,
    userRole,
    actualCurrentUserName,
    currentUserEmail,
    isCurrentUserEmployee,
    isDepartmentHead,
    headedDeptIds,
  ]);

  // Workload calculations: open tasks and due this week
  const isDueThisWeek = React.useCallback((dueDateStr: string | null) => {
    if (!dueDateStr) return false;
    const now = new Date();
    const day = now.getDay();
    const diffToMon = (day + 6) % 7;
    const monday = new Date(now);
    monday.setDate(now.getDate() - diffToMon);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    const monStr = monday.toISOString().slice(0, 10);
    const sunStr = sunday.toISOString().slice(0, 10);
    const cleanDue = dueDateStr.slice(0, 10);
    return cleanDue >= monStr && cleanDue <= sunStr;
  }, []);

  const workloadMap = React.useMemo(() => {
    const map = new Map<string, { openCount: number; dueThisWeekCount: number }>();
    for (const emp of employees) {
      const empTasks = tasks.filter(
        (t) => t.assignee_id === emp.id && ["todo", "in_progress", "blocked"].includes(t.status)
      );
      const openCount = empTasks.length;
      const dueThisWeekCount = empTasks.filter((t) => isDueThisWeek(t.due_date)).length;
      map.set(emp.id, { openCount, dueThisWeekCount });
    }
    return map;
  }, [employees, tasks, isDueThisWeek]);

  // Group task types: user's department first, then General, then other departments
  const userDeptId = (currentUserEmp as any)?.department_id || null;

  const groupedTaskTypes = React.useMemo(() => {
    const userDept: TaskType[] = [];
    const general: TaskType[] = [];
    const otherDepts: TaskType[] = [];

    for (const t of taskTypes) {
      if (!t.is_active) continue;
      if (t.department_id && userDeptId && t.department_id === userDeptId) {
        userDept.push(t);
      } else if (!t.department_id) {
        general.push(t);
      } else {
        otherDepts.push(t);
      }
    }

    return { userDept, general, otherDepts };
  }, [taskTypes, userDeptId]);

  // Historical estimate suggestion: when at least 5 completed tasks of that type have time logs
  const completedTasksOfType = React.useMemo(() => {
    if (!selectedTypeId) return [];
    return tasks.filter((t) => t.task_type_id === selectedTypeId && t.status === "done");
  }, [tasks, selectedTypeId]);

  const autoEstimatedMinutes = React.useMemo(
    () => computeAutoEstimatedMinutes(newDueDate, holidays),
    [newDueDate, holidays]
  );

  // Suggested assignees for department-tied type: sorted by fewest open tasks
  const suggestedAssignees = React.useMemo(() => {
    if (!selectedTypeId) return [];
    const typeObj = taskTypes.find((t) => t.id === selectedTypeId);
    if (!typeObj || !typeObj.department_id) return [];

    return assignableEmployees
      .filter((emp: any) => emp.department_id === typeObj.department_id || !emp.department_id)
      .map((emp) => ({
        ...emp,
        openCount: workloadMap.get(emp.id)?.openCount || 0,
      }))
      .sort((a, b) => a.openCount - b.openCount)
      .slice(0, 3);
  }, [selectedTypeId, taskTypes, assignableEmployees, workloadMap]);

  // Handle Type Selection: fills only into unedited fields
  const handleSelectType = (typeId: string) => {
    setSelectedTypeId(typeId);
    if (!typeId || typeId === "other") {
      if (!editedFields.current.has("priority")) setNewPriority("medium");
      if (!editedFields.current.has("dueDate")) {
        setNewDueDate("");
        setSuggestedDueText("");
        setAutoDueSuggested(false);
      }
      if (!editedFields.current.has("description")) setNewDescription("");
      setSelectedChecklist([]);
      return;
    }

    const t = taskTypes.find((item) => item.id === typeId);
    if (!t) return;

    if (!editedFields.current.has("priority") && t.default_priority) {
      setNewPriority(t.default_priority);
    }

    if (!editedFields.current.has("dueDate") && t.due_rule_working_days != null) {
      if (t.due_rule_working_days === 0) {
        setNewDueDate(getPresetDateIso(0));
        setSuggestedDueText("Today");
        setAutoDueSuggested(true);
      } else if (t.due_rule_working_days === 1) {
        setNewDueDate(getPresetDateIso(1));
        setSuggestedDueText("Tomorrow");
        setAutoDueSuggested(true);
      } else if (t.due_rule_working_days === 2) {
        setNewDueDate(getPresetDateIso(2));
        setSuggestedDueText("Day after tomorrow");
        setAutoDueSuggested(true);
      } else {
        const dueInfo = calculateWorkingDaysAhead(t.due_rule_working_days, holidays);
        setNewDueDate(dueInfo.dateStr);
        setSuggestedDueText(dueInfo.displayLabel);
        setAutoDueSuggested(true);
      }
    }

    if (!editedFields.current.has("description") && t.description_template) {
      setNewDescription(t.description_template);
    }

    if (Array.isArray(t.checklist) && t.checklist.length > 0) {
      setSelectedChecklist([...t.checklist]);
    } else {
      setSelectedChecklist([]);
    }
  };

  const filteredTasks = React.useMemo(() => {
    return tasks.filter((t) => {
      if (scope === "mine" && userId) {
        if (t.assignee_id !== userId && t.creator_id !== userId) {
          return false;
        }
      }
      if (statusFilter === "open") {
        if (t.status === "done" || t.status === "cancelled") return false;
      } else if (statusFilter !== "all" && t.status !== statusFilter) {
        return false;
      }
      if (priorityFilter !== "all" && t.priority !== priorityFilter) return false;
      if (typeFilter !== "all" && t.task_type_id !== typeFilter) return false;
      if (recurringFilter === "recurring" && !t.recurrence_id) return false;
      if (recurringFilter === "one_time" && t.recurrence_id) return false;
      if (projectFilter !== "all") {
        if (projectFilter === "none" && t.project_id !== null) return false;
        if (projectFilter !== "none" && t.project_id !== projectFilter) return false;
      }
      if (assigneeFilter !== "all") {
        if (assigneeFilter === "unassigned" && t.assignee_id !== null) return false;
        if (assigneeFilter !== "unassigned" && t.assignee_id !== assigneeFilter)
          return false;
      }
      if (dueFilter !== "all") {
        const dueState = getTaskDueState(t.due_date, t.status);
        if (dueFilter !== dueState) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${t.title} ${t.description || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    tasks,
    scope,
    userId,
    statusFilter,
    priorityFilter,
    typeFilter,
    recurringFilter,
    projectFilter,
    assigneeFilter,
    dueFilter,
    searchQuery,
  ]);

  // Expand all nonempty columns on first visit before any manual column toggle is saved
  React.useEffect(() => {
    if (isLoading || data === undefined || hasSavedBoardPrefRef.current) return;
    if (boardInitializedKeyRef.current === boardStorageKey && filteredTasks.length === 0) return;
    const nextExpanded = getInitialExpandedColumns(STATUS_COLUMNS, filteredTasks);
    setExpandedColumns((prev) => {
      const nextKeys = Object.keys(nextExpanded);
      if (
        nextKeys.length === Object.keys(prev).length &&
        nextKeys.every((k) => prev[k] === nextExpanded[k])
      ) {
        return prev;
      }
      return nextExpanded;
    });
    boardInitializedKeyRef.current = boardStorageKey;
  }, [isLoading, data, filteredTasks, boardStorageKey]);

  const handleSortTableColumn = React.useCallback(
    (column: TableSortColumn) => {
      if (tableSortBy === column) {
        setTableSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
      } else {
        setTableSortBy(column);
        setTableSortDir("asc");
      }
    },
    [tableSortBy]
  );

  const toggleTableTaskSelection = React.useCallback((taskId: string) => {
    setSelectedTaskIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }, []);

  const toggleAssigneeGroup = React.useCallback((groupKey: string) => {
    setOpenAssigneeGroupId((prev) => (prev === groupKey ? null : groupKey));
  }, []);

  const toggleProjectGroup = React.useCallback((projectKey: string) => {
    setOpenProjectGroupId((prev) => (prev === projectKey ? null : projectKey));
  }, []);

  React.useEffect(() => {
    if (projectFilter !== "all") {
      const targetKey = projectFilter === "none" ? "__no_project__" : projectFilter;
      setOpenProjectGroupId(targetKey);
    }
  }, [projectFilter]);

  React.useEffect(() => {
    setTablePage(1);
  }, [
    scope,
    statusFilter,
    priorityFilter,
    typeFilter,
    recurringFilter,
    dueFilter,
    assigneeFilter,
    projectFilter,
    searchQuery,
    tableSortBy,
    tableSortDir,
    groupByAssignee,
    groupByProject,
  ]);

  React.useEffect(() => {
    setSelectedTaskIds((prev) => {
      if (prev.size === 0) return prev;
      const visibleIds = new Set(filteredTasks.map((t) => t.id));
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (visibleIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [filteredTasks]);

  const runBulkTaskBatch = React.useCallback(
    async (
      runItem: (taskId: string) => Promise<unknown>,
      formatSuccess: (count: number) => string,
      errorPrefix: string
    ) => {
      const targetIds = Array.from(selectedTaskIds);
      if (targetIds.length === 0 || isBulkUpdating) return;
      setIsBulkUpdating(true);
      try {
        const results = await Promise.allSettled(targetIds.map((id) => runItem(id)));
        const failedIds = new Set<string>();
        results.forEach((res, idx) => {
          if (res.status === "rejected") failedIds.add(targetIds[idx]);
        });
        const succeeded = targetIds.length - failedIds.size;
        if (failedIds.size === 0) {
          setSelectedTaskIds(new Set());
          toast.success(formatSuccess(succeeded));
        } else {
          setSelectedTaskIds(failedIds);
          toast.error(
            succeeded > 0
              ? `Updated ${succeeded} tasks, ${failedIds.size} failed`
              : `${errorPrefix} for ${failedIds.size} ${failedIds.size === 1 ? "task" : "tasks"}`
          );
        }
      } finally {
        setIsBulkUpdating(false);
      }
    },
    [selectedTaskIds, isBulkUpdating]
  );

  const handleBulkDueDateChange = React.useCallback(
    async (dueDate: string | null) => {
      setBulkDueDateOpen(false);
      setBulkCustomDueDate("");
      await runBulkTaskBatch(
        (taskId) =>
          mutations.updateTaskDueDate.mutateAsync({
            taskId,
            dueDate,
            silent: true,
          }),
        (count) =>
          dueDate
            ? `Updated due date for ${count} ${count === 1 ? "task" : "tasks"}`
            : `Cleared due date for ${count} ${count === 1 ? "task" : "tasks"}`,
        "Failed to update due date"
      );
    },
    [runBulkTaskBatch, mutations.updateTaskDueDate]
  );

  const handleBulkAssign = React.useCallback(
    async (assigneeId: string | null) => {
      await runBulkTaskBatch(
        (taskId) =>
          mutations.assignTask.mutateAsync({
            taskId,
            assigneeId,
            silent: true,
          }),
        (count) => `Reassigned ${count} ${count === 1 ? "task" : "tasks"}`,
        "Failed to reassign"
      );
    },
    [runBulkTaskBatch, mutations.assignTask]
  );

  const handleBulkDelete = React.useCallback(async () => {
    setBulkDeleteConfirmOpen(false);
    await runBulkTaskBatch(
      (taskId) =>
        mutations.deleteTask.mutateAsync({
          taskId,
          silent: true,
        }),
      (count) => `Deleted ${count} ${count === 1 ? "task" : "tasks"}`,
      "Failed to delete"
    );
  }, [runBulkTaskBatch, mutations.deleteTask]);

  const handleBulkExportCsv = React.useCallback(() => {
    const selectedTasks = filteredTasks.filter((t) => selectedTaskIds.has(t.id));
    if (selectedTasks.length === 0) return;

    const escapeCsv = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const statusLabelMap = new Map(STATUS_COLUMNS.map((c) => [c.key, c.label]));
    const headers = ["Title", "Assignee", "Status", "Priority", "Project", "Due Date"];
    const rows = selectedTasks.map((t) => [
      escapeCsv(t.title),
      escapeCsv(formatPerson(t.assignee_id)),
      escapeCsv(statusLabelMap.get(t.status) || t.status),
      escapeCsv(t.priority),
      escapeCsv(t.project_id ? projectNameMap.get(t.project_id) || "Project" : ""),
      escapeCsv(t.due_date || ""),
    ]);
    const csvContent = [headers.join(","), ...rows.map((r) => r.join(","))].join("\r\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", `tasks-export-${getPresetDateIso(0)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success(`Exported ${selectedTasks.length} ${selectedTasks.length === 1 ? "task" : "tasks"} to CSV`);
  }, [filteredTasks, selectedTaskIds, formatPerson, projectNameMap]);

  const TABLE_PAGE_SIZE = 20;

  const sortedListTasks = React.useMemo(() => {
    if (!tableSortBy) return filteredTasks;
    const copy = [...filteredTasks];
    const dir = tableSortDir === "asc" ? 1 : -1;

    copy.sort((a, b) => {
      if (tableSortBy === "title") {
        return a.title.localeCompare(b.title) * dir;
      }
      if (tableSortBy === "assignee") {
        const aName = formatPerson(a.assignee_id);
        const bName = formatPerson(b.assignee_id);
        return aName.localeCompare(bName) * dir;
      }
      if (tableSortBy === "status") {
        return (STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status]) * dir;
      }
      if (tableSortBy === "priority") {
        return (PRIORITY_SORT_ORDER[a.priority] - PRIORITY_SORT_ORDER[b.priority]) * dir;
      }
      if (tableSortBy === "due_date") {
        if (!a.due_date && !b.due_date) return 0;
        if (!a.due_date) return 1;
        if (!b.due_date) return -1;
        return a.due_date.localeCompare(b.due_date) * dir;
      }
      return 0;
    });

    return copy;
  }, [filteredTasks, tableSortBy, tableSortDir, formatPerson]);

  const totalListTasks = sortedListTasks.length;
  const totalTablePages = Math.max(1, Math.ceil(totalListTasks / TABLE_PAGE_SIZE));
  const safeTablePage = Math.min(tablePage, totalTablePages);
  const tableStartIndex = (safeTablePage - 1) * TABLE_PAGE_SIZE;
  const paginatedListTasks = React.useMemo(
    () => sortedListTasks.slice(tableStartIndex, tableStartIndex + TABLE_PAGE_SIZE),
    [sortedListTasks, tableStartIndex]
  );

  const groupedPaginatedTasks = React.useMemo(() => {
    const groups = new Map<
      string,
      { key: string; name: string; initials: string; tasks: TaskRecord[] }
    >();
    for (const task of paginatedListTasks) {
      const key = task.assignee_id || "__unassigned__";
      const existing = groups.get(key);
      if (existing) {
        existing.tasks.push(task);
      } else {
        const name = formatPerson(task.assignee_id);
        groups.set(key, {
          key,
          name,
          initials: getInitials(name),
          tasks: [task],
        });
      }
    }
    return Array.from(groups.values());
  }, [paginatedListTasks, formatPerson]);

  const groupedByProjectTasks = React.useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        code: string | null;
        label: string;
        inchargeLabel: string | null;
        deptLabel: string | null;
        canCreateTaskInProject: boolean;
        isUnassignedProject: boolean;
        tasks: TaskRecord[];
      }
    >();

    const buildProjectMeta = (proj: (typeof projects)[number] | undefined) => {
      if (!proj) {
        return {
          inchargeLabel: null,
          deptLabel: null,
          canCreateTaskInProject: userRole === "admin",
        };
      }
      const inchargeLabel = proj.incharge_id ? formatPerson(proj.incharge_id) : null;
      const dIds = getProjectDepartmentIds(proj);
      const deptNames = dIds
        .map((id) => departmentNameMap.get(id))
        .filter((n): n is string => Boolean(n));
      const deptLabel =
        deptNames.length > 0
          ? deptNames.join(", ")
          : proj.assignment_type === "individual"
          ? "Individual"
          : null;
      return {
        inchargeLabel,
        deptLabel,
        canCreateTaskInProject: userRole === "admin" || proj.incharge_id === userId,
      };
    };

    // Group ALL sorted tasks so multi-page task lists never drop projects or truncate per-project counts
    for (const task of sortedListTasks) {
      const key = task.project_id || "__no_project__";
      const existing = groups.get(key);
      if (existing) {
        existing.tasks.push(task);
      } else if (task.project_id) {
        const proj = projectLookup.get(task.project_id);
        const meta = buildProjectMeta(proj);
        groups.set(key, {
          key,
          code: proj?.code || null,
          label: proj ? (proj.code ? `${proj.code} · ${proj.name}` : proj.name) : "Project",
          ...meta,
          isUnassignedProject: false,
          tasks: [task],
        });
      } else {
        groups.set(key, {
          key,
          code: null,
          label: "No Project",
          inchargeLabel: null,
          deptLabel: null,
          canCreateTaskInProject: userRole === "admin",
          isUnassignedProject: true,
          tasks: [task],
        });
      }
    }

    for (const proj of projects) {
      if ((projectFilter === "all" || projectFilter === proj.id) && !groups.has(proj.id)) {
        const meta = buildProjectMeta(proj);
        groups.set(proj.id, {
          key: proj.id,
          code: proj.code || null,
          label: proj.code ? `${proj.code} · ${proj.name}` : proj.name,
          ...meta,
          isUnassignedProject: false,
          tasks: [],
        });
      }
    }

    const list = Array.from(groups.values());
    // Pin newly created project at top and keep "No Project" at the bottom
    return list.sort((a, b) => {
      if (pinnedProjectId) {
        if (a.key === pinnedProjectId && b.key !== pinnedProjectId) return -1;
        if (b.key === pinnedProjectId && a.key !== pinnedProjectId) return 1;
      }
      if (a.isUnassignedProject === b.isUnassignedProject) return 0;
      return a.isUnassignedProject ? 1 : -1;
    });
  }, [sortedListTasks, projects, projectFilter, pinnedProjectId, projectLookup, departmentNameMap, formatPerson, userRole, userId]);

  React.useEffect(() => {
    if (!highlightedProjectId || viewMode !== "list" || !groupByProject) return;

    const targetRow = projectRowRefs.current[highlightedProjectId];
    if (targetRow && typeof targetRow.scrollIntoView === "function") {
      targetRow.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    const timer = window.setTimeout(() => {
      setHighlightedProjectId((prev) => (prev === highlightedProjectId ? null : prev));
    }, 4000);

    return () => {
      window.clearTimeout(timer);
    };
  }, [highlightedProjectId, viewMode, groupByProject, groupedByProjectTasks]);

  const scopedTasks = React.useMemo(() => {
    return tasks.filter((t) => {
      if (scope === "mine" && userId) {
        if (t.assignee_id !== userId && t.creator_id !== userId) {
          return false;
        }
      }
      return true;
    });
  }, [tasks, scope, userId]);

  const summaryCounts = React.useMemo(() => {
    let open = 0;
    let overdue = 0;
    let dueSoon = 0;
    let completed = 0;

    for (const t of scopedTasks) {
      if (t.status === "done") {
        completed++;
      } else if (t.status !== "cancelled") {
        open++;
        const state = getTaskDueState(t.due_date, t.status);
        if (state === "overdue") overdue++;
        else if (state === "due_soon") dueSoon++;
      }
    }

    return { open, overdue, dueSoon, completed };
  }, [scopedTasks]);

  const handleSelectStatusFilter = React.useCallback(
    (nextStatus: string) => {
      setStatusFilter(nextStatus);
      if (
        (nextStatus === "done" || nextStatus === "cancelled") &&
        (dueFilter === "overdue" || dueFilter === "due_soon")
      ) {
        setDueFilter("all");
      }
    },
    [dueFilter]
  );

  const handleSelectDueFilter = React.useCallback(
    (nextDue: string) => {
      setDueFilter(nextDue);
      if (
        (nextDue === "overdue" || nextDue === "due_soon") &&
        (statusFilter === "done" || statusFilter === "cancelled")
      ) {
        setStatusFilter("all");
      }
    },
    [statusFilter]
  );

  const handleToggleSummaryMetric = React.useCallback(
    (metric: "open" | "overdue" | "due_soon" | "completed") => {
      if (metric === "open") {
        if (statusFilter === "open") {
          setStatusFilter("all");
        } else {
          setStatusFilter("open");
          setDueFilter("all");
        }
        return;
      }
      if (metric === "completed") {
        if (statusFilter === "done") {
          setStatusFilter("all");
        } else {
          setStatusFilter("done");
          setDueFilter("all");
        }
        return;
      }
      if (dueFilter === metric) {
        setDueFilter("all");
      } else {
        setDueFilter(metric);
        if (statusFilter === "done" || statusFilter === "cancelled") {
          setStatusFilter("all");
        }
      }
    },
    [statusFilter, dueFilter]
  );

  const handleClearAllFilters = () => {
    setStatusFilter("all");
    setPriorityFilter("all");
    setTypeFilter("all");
    setRecurringFilter("all");
    setDueFilter("all");
    setAssigneeFilter("all");
    setProjectFilter("all");
    setSearchQuery("");
  };

  const activeFilterCount = [statusFilter, priorityFilter, typeFilter, recurringFilter, dueFilter, assigneeFilter, projectFilter].filter(value => value !== "all").length;
  const hasActiveFilters =
    activeFilterCount > 0 || searchQuery.trim().length > 0;

  const selectedTask = React.useMemo(() => {
    if (!selectedTaskId) return null;
    return tasks.find((t) => t.id === selectedTaskId) || null;
  }, [tasks, selectedTaskId]);

  const parentSubtasks = React.useMemo(() => {
    if (!selectedTask) return [];
    return tasks.filter((t) => t.parent_task_id === selectedTask.id);
  }, [tasks, selectedTask]);

  const allSubtasksDone = React.useMemo(() => {
    if (parentSubtasks.length === 0) return false;
    return parentSubtasks.every((st) => st.status === "done");
  }, [parentSubtasks]);

  const detailsQuery = useTaskDetails(selectedTask?.id || null);

  const totalLoggedMinutes = React.useMemo(() => {
    return (detailsQuery.data?.timeLogs || []).reduce(
      (sum, row) => sum + row.minutes,
      0
    );
  }, [detailsQuery.data?.timeLogs]);

  // Fetch active goals for drawer task assignee or creator
  React.useEffect(() => {
    const empId = selectedTask?.assignee_id || selectedTask?.creator_id;
    if (!selectedTask || !empId || !FEATURES.KPI) {
      setDrawerGoals([]);
      return;
    }
    fetch(`/api/kpi/goals?employee_id=${encodeURIComponent(empId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setDrawerGoals(data?.goals || []))
      .catch(() => setDrawerGoals([]));
  }, [selectedTask?.id, selectedTask?.assignee_id, selectedTask?.creator_id]);

  React.useEffect(() => {
    if (!selectedTaskId || isDemoModeEnabled()) {
      setDrawerAttachments([]);
      setDrawerAttachmentsMigrationPending(false);
      setLoadingDrawerAttachments(false);
      return;
    }
    const controller = new AbortController();
    setLoadingDrawerAttachments(true);
    fetch(
      `/api/attachments?entityType=task_attachment&entityId=${encodeURIComponent(selectedTaskId)}`,
      { signal: controller.signal }
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        setDrawerAttachments(Array.isArray(data.attachments) ? data.attachments : []);
        setDrawerAttachmentsMigrationPending(Boolean(data.migrationPending));
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingDrawerAttachments(false);
        }
      });
    return () => controller.abort();
  }, [selectedTaskId]);

  const blockerReason = React.useMemo(() => {
    if (selectedTask?.status !== "blocked") return null;
    const events = detailsQuery.data?.events || [];
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (ev.to_status === "blocked") {
        const note = (ev.metadata as any)?.note;
        if (note && typeof note === "string" && note.trim()) return note.trim();
      }
    }
    const comments = detailsQuery.data?.comments || [];
    for (let i = comments.length - 1; i >= 0; i--) {
      const c = comments[i];
      if (c.body && c.body.toLowerCase().startsWith("blocked:")) {
        return c.body.replace(/^blocked:\s*/i, "").trim();
      }
    }
    return null;
  }, [selectedTask?.status, detailsQuery.data?.events, detailsQuery.data?.comments]);


  const createTaskOpener = React.useRef<HTMLElement | null>(null);
  const closeCreateTask = () => {
    setCreateTaskOpen(false);
    setStagedTaskFiles([]);
    requestAnimationFrame(() => createTaskOpener.current?.focus());
  };
  const handleOpenCreateModal = (defaultProjectId?: string | React.MouseEvent) => {
    if (!canCreateTasks) {
      toast.error("Only admins and project incharges can create tasks");
      return;
    }
    createTaskOpener.current = document.activeElement as HTMLElement;
    const requestedProjectId =
      typeof defaultProjectId === "string" ? defaultProjectId : "";
    const firstInchargeProjectId = Array.from(inchargeProjectIds)[0] || "";
    const resolvedProjectId =
      userRole !== "admin"
        ? requestedProjectId && inchargeProjectIds.has(requestedProjectId)
          ? requestedProjectId
          : firstInchargeProjectId
        : isRestrictedDeptHead
        ? requestedProjectId && myAssignedProjectIds.has(requestedProjectId)
          ? requestedProjectId
          : myAssignedProjects[0]?.id || ""
        : requestedProjectId;
    editedFields.current.clear();
    setSelectedTypeId("");
    setNewTitle("");
    setNewDescription("");
    setNewAssigneeId("");
    setNewPriority("medium");
    setNewDueDate(getPresetDateIso(0));
    setDueDateError("");
    setSuggestedDueText("");
    setAutoDueSuggested(false);
    setNewProjectId(resolvedProjectId);
    setTaskAssignmentType("company");
    setTaskDepartmentIds([]);
    setSelectedChecklist([]);
    setIsRepeating(false);
    setRepeatFrequency("weekly");
    setRepeatInterval(1);
    setRepeatWeekday(1);
    setRepeatDayOfMonth(1);
    setRepeatEndDate("");
    setNewGoalId("");
    setCreateTaskOpen(true);
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newTitle.trim().length < 2) return;
    if (!newDueDate.trim()) {
      setDueDateError("Due date is required");
      return;
    }
    setDueDateError("");
    const effectiveAssigneeId = effectiveTaskAssigneeId || null;

    if (
      !inheritedTaskSettings &&
      !isPureEmployee &&
      !isRestrictedDeptHead &&
      effectiveTaskAssignmentType === "department" &&
      effectiveTaskDepartmentIds.length === 0
    ) {
      toast.error("Select at least one department for a department task");
      return;
    }

    if (userRole !== "admin" && (!newProjectId || !inchargeProjectIds.has(newProjectId))) {
      toast.error("Only admins and project incharges can create tasks inside their assigned project");
      return;
    }
    if (isRestrictedDeptHead) {
      if (!newProjectId || !myAssignedProjectIds.has(newProjectId)) {
        toast.error(
          "Department heads can only create tasks inside projects assigned to them"
        );
        return;
      }
      if (effectiveAssigneeId && !isAssignedToMe({ assignee_id: effectiveAssigneeId })) {
        const empDept = employeeDeptMap.get(effectiveAssigneeId);
        if (!empDept || !headedDeptIds.includes(empDept)) {
          toast.error(
            "Department heads can only assign tasks to members of their department"
          );
          return;
        }
      }
    } else if (
      isRegularEmployee &&
      effectiveAssigneeId &&
      !isAssignedToMe({ assignee_id: effectiveAssigneeId })
    ) {
      toast.error("Employees can only leave tasks Unassigned or assign to themselves");
      return;
    }
    const isSelf = Boolean(
      effectiveAssigneeId && isAssignedToMe({ assignee_id: effectiveAssigneeId })
    );

    const uploadSingleTaskAttachment = async (taskId: string, file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("entityType", "task_attachment");
      fd.append("entityId", taskId);
      const res = await fetch("/api/attachments", {
        method: "POST",
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Failed to upload ${file.name}`);
      }
      return data;
    };

    try {
      const createdRes: any = await mutations.createTask.mutateAsync({
        title: newTitle.trim(),
        description: newDescription.trim() || null,
        assigneeId: effectiveAssigneeId,
        priority: newPriority,
        dueDate: newDueDate,
        estimatedMinutes: autoEstimatedMinutes,
        projectId: newProjectId || null,
        assignmentType: effectiveTaskAssignmentType,
        departmentIds:
          effectiveTaskAssignmentType === "department"
            ? effectiveTaskDepartmentIds
            : [],
        isSelfAssign: isSelf,
        taskTypeId: selectedTypeId && selectedTypeId !== "other" ? selectedTypeId : null,
        autoDueSuggested: autoDueSuggested,
        goalId: newGoalId || null,
        subtaskTitles: selectedChecklist,
        recurrence: isRepeating
          ? {
              frequency: repeatFrequency,
              interval_n: repeatInterval,
              weekday: repeatFrequency === "weekly" ? repeatWeekday : null,
              day_of_month: repeatFrequency === "monthly" ? repeatDayOfMonth : null,
              next_run_date: newDueDate || new Date().toISOString().slice(0, 10),
              end_date: repeatEndDate || null,
            }
          : null,
      });

      const createdTaskId =
        createdRes?.id || createdRes?.task?.id || createdRes?.data?.id || null;
      if (stagedTaskFiles.length > 0 && createdTaskId) {
        for (const stagedFile of stagedTaskFiles) {
          try {
            await uploadSingleTaskAttachment(createdTaskId, stagedFile);
          } catch (uploadErr: any) {
            toast.error(uploadErr?.message || `Task created, but ${stagedFile.name} failed to upload.`);
          }
        }
      }

      setStagedTaskFiles([]);
      setNewAssigneeId("");
      setTaskAssignmentType("company");
      setTaskDepartmentIds([]);
      setCreateTaskOpen(false);
    } catch {
      // Toast handled in mutation onError
    }
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (projName.trim().length < 2 || mutations.createProject.isPending) return;

    if (projAssignmentType === "department" && projDepartmentIds.length === 0) {
      toast.error("Select at least one department for a department project");
      return;
    }
    if (projAssignmentType === "individual" && !projInchargeId) {
      toast.error("Select an individual Incharge for an individual project");
      return;
    }

    const resolvedIncharge =
      projAssignmentType === "department" &&
      projectInchargeLock.isLocked &&
      projectInchargeLock.lockedInchargeId
        ? projectInchargeLock.lockedInchargeId
        : projInchargeId || null;

    try {
      const projRes = (await mutations.createProject.mutateAsync({
        name: projName.trim(),
        code: projCode.trim() || null,
        assignmentType: projAssignmentType,
        departmentId:
          projAssignmentType === "department" ? projDepartmentIds[0] || null : null,
        departmentIds: projAssignmentType === "department" ? projDepartmentIds : [],
        inchargeId: resolvedIncharge,
        description: projDesc.trim() || null,
      })) as { projectId?: string; project?: { id?: string } } | undefined;

      const createdProjectId = projRes?.projectId || projRes?.project?.id || null;

      setProjName("");
      setProjCode("");
      setProjAssignmentType("company");
      setProjDepartmentIds([]);
      setProjInchargeId("");
      setProjDesc("");
      setCreateProjectOpen(false);

      if (createdProjectId) {
        setViewMode("list");
        setGroupByProject(true);
        setGroupByAssignee(false);
        setActiveStatusPage(null);
        setSelectedTaskIds(new Set());
        setBulkDeleteConfirmOpen(false);
        setTablePage(1);
        if (projectFilter !== "all" && projectFilter !== createdProjectId) {
          setProjectFilter("all");
        }
        setOpenProjectGroupId(createdProjectId);
        setPinnedProjectId(createdProjectId);
        setHighlightedProjectId(createdProjectId);
      }
    } catch {
      // Toast handled in mutation onError
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTask || !commentBody.trim()) return;
    try {
      await mutations.addComment.mutateAsync({
        taskId: selectedTask.id,
        body: commentBody.trim(),
      });
      setCommentBody("");
    } catch {
      // Toast handled in mutation onError
    }
  };

  const handleLogTime = async (e: React.FormEvent) => {
    e.preventDefault();
    const mins = Number(timeMinutes);
    if (!selectedTask || !timeDate || !Number.isFinite(mins) || mins <= 0) return;
    try {
      await mutations.logTime.mutateAsync({
        taskId: selectedTask.id,
        workDate: timeDate,
        minutes: mins,
        note: timeNote.trim() || undefined,
      });
      setTimeNote("");
    } catch {
      // Toast handled in mutation onError
    }
  };

  const requireAdminDelete = () => {
    if (effectiveCanDelete) return true;
    toast.error("Only Admins can delete tasks and projects.");
    return false;
  };
  const canManageProjects =
    userRole === "manager" || userRole === "hr" || userRole === "admin";

  const canReassignTask = (task: TaskRecord) => {
    if (task.status === "done" || task.status === "cancelled") return false;
    if (userRole === "admin" || userRole === "hr" || userRole === "manager") return true;
    if (isDepartmentHead) {
      return (
        canDepartmentHeadManageTask(task, userId, headedDeptIds, projectLookup, employeeDeptMap) ||
        canDepartmentHeadManageTask(
          task,
          currentEmployeeId,
          headedDeptIds,
          projectLookup,
          employeeDeptMap
        )
      );
    }
    return false;
  };

  const canCancelTask = (task: TaskRecord) => {
    if (task.status === "cancelled" || task.status === "done") return false;
    if (userRole === "manager" || userRole === "hr" || userRole === "admin") {
      return true;
    }
    return task.creator_id === userId;
  };

  const canReopenTask = (task: TaskRecord) => {
    if (task.status !== "done" && task.status !== "cancelled") return false;
    if (userRole === "admin" || userRole === "hr" || userRole === "manager") return true;
    return task.creator_id === userId;
  };

  const canStopRecurrence = (task: TaskRecord) => {
    if (!task.recurrence_id) return false;
    if (userRole === "admin" || userRole === "hr") return true;
    if (task.creator_id === userId) return true;
    if (userRole === "manager" && task.assignee_id) {
      const assigneeEmp = employees.find((e) => e.id === task.assignee_id);
      if (assigneeEmp?.manager_id === userId) return true;
    }
    return false;
  };

  return (
    <div className="space-y-3 pb-4 w-full min-w-0">
      {/* Header & Controls */}
      <div data-tour="tasks-header" className="flex flex-col md:flex-row md:items-center justify-between gap-4 pt-1 pb-1">
        <div>
          <h1 className="text-2xl md:text-3xl font-extrabold text-black tracking-tight flex items-center gap-2">
            <span>Tasks</span>
            <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#E6E6E6] text-black">
              {filteredTasks.length} {filteredTasks.length === 1 ? "task" : "tasks"}
            </span>
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canShowAdminToggle && (
            <button
              type="button"
              role="switch"
              aria-checked={adminModeEnabled}
              onClick={() => setAdminModeEnabled((prev) => !prev)}
              className={cn(
                "inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer transition-colors",
                adminModeEnabled
                  ? "bg-black text-white border-black"
                  : "bg-[#F5F5F5] text-[#4D4D4D] border-[#E6E6E6] hover:text-black"
              )}
              title="Toggle Admin delete permission check for testing"
            >
              <span>Admin Mode</span>
              <span
                className={cn(
                  "px-1.5 py-0.5 rounded text-[10px] font-bold uppercase",
                  adminModeEnabled
                    ? "bg-[#B7FF00] text-black"
                    : "bg-white text-[#808080] border border-[#E6E6E6]"
                )}
              >
                {adminModeEnabled ? "ON" : "OFF"}
              </span>
            </button>
          )}

          {canManageProjects && (
            <button
              type="button"
              onClick={() => setCreateProjectOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer shadow-xs transition-colors"
            >
              <FolderPlus className="w-3.5 h-3.5 text-black" />
              <span>New project</span>
            </button>
          )}

          {canCreateTasks && (
            <button
              type="button"
              data-tour="create-task-btn"
              onClick={() => handleOpenCreateModal()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-black hover:bg-[#1A1A1A] text-xs font-semibold text-white cursor-pointer shadow-xs transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create task</span>
            </button>
          )}
        </div>
      </div>

      {/* Slim Summary Strip */}
      <div className="flex flex-wrap items-center gap-2 py-1 text-xs text-[#808080] border-b border-[#E6E6E6]">
        <button
          type="button"
          aria-pressed={statusFilter === "open"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => handleToggleSummaryMetric("open")}
          className={cn(
            "flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-semibold cursor-pointer transition-colors",
            statusFilter === "open"
              ? "bg-white border-black text-black underline underline-offset-2"
              : "border-transparent hover:bg-[#E6E6E6]/60 hover:text-black"
          )}
        >
          <span
            className={cn(
              "font-bold font-mono",
              statusFilter === "open" || summaryCounts.open > 0
                ? "text-black"
                : "text-[#808080]"
            )}
          >
            {summaryCounts.open}
          </span>
          <span>Open</span>
        </button>
        <span className="h-3 w-px bg-[#E6E6E6]" aria-hidden="true" />
        <button
          type="button"
          aria-pressed={dueFilter === "overdue"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => handleToggleSummaryMetric("overdue")}
          className={cn(
            "flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-semibold cursor-pointer transition-colors",
            dueFilter === "overdue"
              ? "bg-red-50 border-[#FF1493] text-[#FF1493] underline underline-offset-2"
              : "border-transparent hover:bg-[#E6E6E6]/60 hover:text-black"
          )}
        >
          <span
            className={cn(
              "font-bold font-mono",
              dueFilter === "overdue" || summaryCounts.overdue > 0
                ? "text-[#FF1493]"
                : "text-[#808080]"
            )}
          >
            {summaryCounts.overdue}
          </span>
          <span
            className={cn(
              (dueFilter === "overdue" || summaryCounts.overdue > 0) &&
                "text-[#FF1493]"
            )}
          >
            Overdue
          </span>
        </button>
        <span className="h-3 w-px bg-[#E6E6E6]" aria-hidden="true" />
        <button
          type="button"
          aria-pressed={dueFilter === "due_soon"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => handleToggleSummaryMetric("due_soon")}
          className={cn(
            "flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-semibold cursor-pointer transition-colors",
            dueFilter === "due_soon"
              ? "bg-amber-50 border-amber-500 text-[#D97706] underline underline-offset-2"
              : "border-transparent hover:bg-[#E6E6E6]/60 hover:text-black"
          )}
        >
          <span
            className={cn(
              "font-bold font-mono",
              dueFilter === "due_soon" || summaryCounts.dueSoon > 0
                ? "text-[#D97706]"
                : "text-[#808080]"
            )}
          >
            {summaryCounts.dueSoon}
          </span>
          <span
            className={cn(
              (dueFilter === "due_soon" || summaryCounts.dueSoon > 0) &&
                "text-[#D97706]"
            )}
          >
            Due soon
          </span>
        </button>
        <span className="h-3 w-px bg-[#E6E6E6]" aria-hidden="true" />
        <button
          type="button"
          aria-pressed={statusFilter === "done"}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => handleToggleSummaryMetric("completed")}
          className={cn(
            "flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-semibold cursor-pointer transition-colors",
            statusFilter === "done"
              ? "bg-white border-black text-black underline underline-offset-2"
              : "border-transparent hover:bg-[#E6E6E6]/60 hover:text-black"
          )}
        >
          <span
            className={cn(
              "font-bold font-mono",
              statusFilter === "done" || summaryCounts.completed > 0
                ? "text-black"
                : "text-[#808080]"
            )}
          >
            {summaryCounts.completed}
          </span>
          <span>Completed</span>
        </button>
      </div>

      {/* Scope, View Switcher & Search Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 p-1.5 rounded-xl bg-card border border-[#E6E6E6]">
        <div className="flex flex-wrap items-center gap-2">
          {/* Scope Filter */}
          <div className="flex items-center p-0.5 rounded-lg bg-[#E6E6E6] border border-[#E6E6E6]">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSelectedTaskIds(new Set());
                setBulkDeleteConfirmOpen(false);
                setScope("mine");
              }}
              className={cn(
                "px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer",
                scope === "mine"
                  ? "bg-white text-black shadow-xs"
                  : "text-[#808080] hover:text-black"
              )}
            >
              My Tasks
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSelectedTaskIds(new Set());
                setBulkDeleteConfirmOpen(false);
                setScope("team");
              }}
              className={cn(
                "px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer",
                scope === "team"
                  ? "bg-white text-black shadow-xs"
                  : "text-[#808080] hover:text-black"
              )}
            >
              All Team Tasks
            </button>
          </div>

          {/* View Mode Toggle */}
          <div className="flex items-center p-0.5 rounded-lg bg-[#E6E6E6] border border-[#E6E6E6]">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSelectedTaskIds(new Set());
                setBulkDeleteConfirmOpen(false);
                setViewMode("board");
              }}
              aria-label="Board view"
              className={cn(
                "inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer",
                viewMode === "board"
                  ? "bg-black text-white shadow-xs"
                  : "text-[#808080] hover:text-black hover:bg-white"
              )}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Board</span>
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSelectedTaskIds(new Set());
                setBulkDeleteConfirmOpen(false);
                setViewMode("list");
              }}
              aria-label="List view"
              className={cn(
                "inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer",
                viewMode === "list"
                  ? "bg-black text-white shadow-xs"
                  : "text-[#808080] hover:text-black hover:bg-white"
              )}
            >
              <List className="w-3.5 h-3.5" />
              <span>List</span>
            </button>
          </div>
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="w-4 h-4 text-[#808080] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
            }}
            aria-label="Search tasks"
            placeholder="Search task title or description..."
            className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black placeholder:text-[#808080] focus:outline-none focus:border-black"
          />
        </div>
      </div>

      <details className="rounded-xl border border-[#E6E6E6] p-3">
        <summary className="cursor-pointer text-sm font-semibold">Filters{activeFilterCount > 0 && ` (${activeFilterCount})`}</summary>
      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
        <FilterDropdownMenu
          label="All Statuses"
          value={statusFilter}
          ariaLabel="Filter by status"
          options={[
            { value: "all", label: "All Statuses" },
            { value: "open", label: "Open (Active)" },
            ...STATUS_COLUMNS.map((c) => ({ value: c.key, label: c.label })),
          ]}
          onSelect={handleSelectStatusFilter}
        />
        <FilterDropdownMenu
          label="All Priorities"
          value={priorityFilter}
          ariaLabel="Filter by priority"
          options={[
            { value: "all", label: "All Priorities" },
            ...PRIORITY_OPTIONS.map((p) => ({
              value: p,
              label: `Priority: ${p.charAt(0).toUpperCase() + p.slice(1)}`,
            })),
          ]}
          onSelect={(val) => {
            setPriorityFilter(val);
          }}
        />
        <FilterDropdownMenu
          label="All Types"
          value={typeFilter}
          ariaLabel="Filter by type"
          options={[
            { value: "all", label: "All Types" },
            ...taskTypes.map((t) => ({ value: t.id, label: `Type: ${t.name}` })),
          ]}
          onSelect={(val) => {
            setTypeFilter(val);
          }}
        />
        <FilterDropdownMenu
          label="All Schedules"
          value={recurringFilter}
          ariaLabel="Filter by recurring"
          options={[
            { value: "all", label: "All Schedules" },
            { value: "recurring", label: "Recurring Only" },
            { value: "one_time", label: "One-Time Only" },
          ]}
          onSelect={(val) => {
            setRecurringFilter(val);
          }}
        />
        <FilterDropdownMenu
          label="All Due Dates"
          value={dueFilter}
          ariaLabel="Filter by due state"
          options={[
            { value: "all", label: "All Due Dates" },
            { value: "overdue", label: "Overdue Only" },
            { value: "due_soon", label: "Due Soon" },
            { value: "upcoming", label: "Upcoming" },
            { value: "none", label: "No Due Date" },
          ]}
          onSelect={handleSelectDueFilter}
        />
        <FilterDropdownMenu
          label="All Assignees"
          value={assigneeFilter}
          ariaLabel="Filter by assignee"
          options={[
            { value: "all", label: "All Assignees" },
            { value: "unassigned", label: "Unassigned" },
            ...(userId && !employees.some((e) => isCurrentUserEmployee(e))
              ? [
                  {
                    value: userId,
                    label: actualCurrentUserName ? `You (${actualCurrentUserName})` : "You",
                  },
                ]
              : []),
            ...employees.map((emp) => ({
              value: emp.id,
              label: formatAssigneeOptionLabel(emp),
            })),
          ]}
          onSelect={(val) => {
            setAssigneeFilter(val);
          }}
        />
        <FilterDropdownMenu
          label="All Projects"
          value={projectFilter}
          ariaLabel="Filter by project"
          options={[
            { value: "all", label: "All Projects" },
            { value: "none", label: "No Project" },
            ...projects.map((p) => ({
              value: p.id,
              label: p.code ? `${p.code} · ${p.name}` : p.name,
            })),
          ]}
          onSelect={(val) => {
            setProjectFilter(val);
          }}
        />
        {projectFilter !== "all" && projectFilter !== "none" && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!requireAdminDelete()) return;
              const targetProj = projects.find((p) => p.id === projectFilter);
              if (targetProj) {
                setProjectToDelete({
                  id: targetProj.id,
                  name: targetProj.code
                    ? `${targetProj.code} · ${targetProj.name}`
                    : targetProj.name,
                });
              }
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-[#FF1493] cursor-pointer transition-colors"
            title="Delete selected project"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete Project</span>
          </button>
        )}
      </div>

      </details>
      {/* Active Filter Chips & Clear Filters (fixed-height slot prevents board shift) */}
      <div
        aria-hidden={!hasActiveFilters}
        className={cn(
          "min-h-[36px] flex flex-wrap items-center gap-1.5 text-xs",
          !hasActiveFilters && "invisible pointer-events-none select-none"
        )}
      >
        {hasActiveFilters ? (
          <>
            <span className="text-[11px] text-[#808080] font-medium mr-1">Active filters:</span>
            {statusFilter !== "all" && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E6E6E6] text-black text-[11px] font-medium">
                Status:{" "}
                {statusFilter === "open"
                  ? "Open (Active)"
                  : STATUS_COLUMNS.find((c) => c.key === statusFilter)?.label}
                <button
                  type="button"
                  onClick={() => setStatusFilter("all")}
                  className="hover:text-[#FF1493] cursor-pointer"
                  aria-label="Remove status filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {priorityFilter !== "all" && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E6E6E6] text-black text-[11px] font-medium">
                Priority: {priorityFilter.charAt(0).toUpperCase() + priorityFilter.slice(1)}
                <button
                  type="button"
                  onClick={() => setPriorityFilter("all")}
                  className="hover:text-[#FF1493] cursor-pointer"
                  aria-label="Remove priority filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {typeFilter !== "all" && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E6E6E6] text-black text-[11px] font-medium">
                Type: {taskTypes.find((t) => t.id === typeFilter)?.name || "Selected"}
                <button
                  type="button"
                  onClick={() => setTypeFilter("all")}
                  className="hover:text-[#FF1493] cursor-pointer"
                  aria-label="Remove type filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {recurringFilter !== "all" && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E6E6E6] text-black text-[11px] font-medium">
                Schedule: {recurringFilter === "recurring" ? "Recurring" : "One-time"}
                <button
                  type="button"
                  onClick={() => setRecurringFilter("all")}
                  className="hover:text-[#FF1493] cursor-pointer"
                  aria-label="Remove schedule filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {dueFilter !== "all" && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E6E6E6] text-black text-[11px] font-medium">
                Due: {dueFilter.replace("_", " ")}
                <button
                  type="button"
                  onClick={() => setDueFilter("all")}
                  className="hover:text-[#FF1493] cursor-pointer"
                  aria-label="Remove due filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {assigneeFilter !== "all" && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E6E6E6] text-black text-[11px] font-medium">
                Assignee: {assigneeFilter === "unassigned" ? "Unassigned" : (employees.find((e) => e.id === assigneeFilter)?.full_name || "Assigned")}
                <button
                  type="button"
                  onClick={() => setAssigneeFilter("all")}
                  className="hover:text-[#FF1493] cursor-pointer"
                  aria-label="Remove assignee filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {projectFilter !== "all" && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E6E6E6] text-black text-[11px] font-medium">
                Project: {projectFilter === "none" ? "No project" : (projects.find((p) => p.id === projectFilter)?.name || "Project")}
                <button
                  type="button"
                  onClick={() => setProjectFilter("all")}
                  className="hover:text-[#FF1493] cursor-pointer"
                  aria-label="Remove project filter"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {searchQuery.trim() && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#E6E6E6] text-black text-[11px] font-medium">
                Search: &quot;{searchQuery}&quot;
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="hover:text-[#FF1493] cursor-pointer"
                  aria-label="Remove search query"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClearAllFilters}
              className="text-[11px] font-semibold text-[#808080] hover:text-black underline ml-1 cursor-pointer"
            >
              Clear filters
            </button>
          </>
        ) : (
          <span className="text-[11px] py-0.5">&nbsp;</span>
        )}
      </div>

      {/* Main Board or List Area */}
      <div className="w-full min-w-0 h-[calc(100vh-245px)] overflow-hidden">
      {isError ? (
        <div role="alert" className="space-y-2 p-4 text-sm">
          <p>Tasks could not be loaded.</p>
          <button type="button" className="underline" onClick={() => refetch()}>Try again</button>
        </div>
      ) : isLoading ? (
        <div className="w-full h-full flex items-center justify-center text-xs text-[#808080]">
          Loading workplace tasks...
        </div>
      ) : filteredTasks.length === 0 && viewMode !== "list" ? (
        <div className="w-full h-full flex items-center justify-center">
          {projectFilter !== "all" && projectFilter !== "none" ? (
            (() => {
              const activeProject = projects.find((p) => p.id === projectFilter);
              const activeProjectName = activeProject?.name || "this project";
              return (
                <EmptyState
                  title={`No tasks in ${activeProjectName} yet`}
                  description="Add tasks to this project to start tracking progress."
                  action={
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenCreateModal(projectFilter)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-black hover:bg-[#1A1A1A] text-white rounded-lg cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add task to {activeProjectName}</span>
                      </button>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={handleClearAllFilters}
                        className="px-4 py-2 text-xs font-semibold bg-white border border-[#E6E6E6] hover:bg-[#F5F5F5] text-black rounded-lg cursor-pointer"
                      >
                        Clear filters
                      </button>
                    </div>
                  }
                />
              );
            })()
          ) : tasks.length === 0 ? (
            <EmptyState
              title="No tasks yet"
              description={
                projects.length > 0
                  ? `You have ${projects.length} ${
                      projects.length === 1 ? "project" : "projects"
                    } ready. Create your first task or view projects in List view.`
                  : "Create your first task to track work and deliverables."
              }
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleOpenCreateModal()}
                    className="px-4 py-2 text-xs font-semibold bg-black hover:bg-[#1A1A1A] text-white rounded-lg cursor-pointer"
                  >
                    New task
                  </button>
                  {projects.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setViewMode("list");
                        setGroupByAssignee(false);
                        setGroupByProject(true);
                        setOpenProjectGroupId(
                          pinnedProjectId || projects[0]?.id || "__no_project__"
                        );
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-white border border-[#E6E6E6] hover:bg-[#F5F5F5] text-black rounded-lg cursor-pointer"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>View Projects ({projects.length})</span>
                    </button>
                  )}
                </div>
              }
            />
          ) : (
            <EmptyState
              title="No tasks match these filters"
              description="Try clearing or adjusting filters to view existing tasks."
              action={
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleClearAllFilters}
                  className="px-4 py-2 text-xs font-semibold bg-white border border-[#E6E6E6] hover:bg-[#F5F5F5] text-black rounded-lg cursor-pointer"
                >
                  Clear filters
                </button>
              }
            />
          )}
        </div>
      ) : viewMode === "board" ? (
        (() => {
          const hasActiveBoardFilter =
            searchQuery.trim().length > 0 ||
            statusFilter !== "all" ||
            priorityFilter !== "all" ||
            dueFilter !== "all" ||
            assigneeFilter !== "all" ||
            projectFilter !== "all" ||
            typeFilter !== "all" ||
            recurringFilter !== "all";

          if (hasActiveBoardFilter || activeStatusPage) {
            const activeCol = activeStatusPage
              ? STATUS_COLUMNS.find((c) => c.key === activeStatusPage) || STATUS_COLUMNS[0]
              : null;
            const visibleTasks = activeCol
              ? filteredTasks.filter((t) => t.status === activeCol.key)
              : filteredTasks;

            const projectGroupsMap = new Map<string, TaskRecord[]>();
            const separateTasks: TaskRecord[] = [];

            for (const t of visibleTasks) {
              if (t.project_id) {
                const list = projectGroupsMap.get(t.project_id) || [];
                list.push(t);
                projectGroupsMap.set(t.project_id, list);
              } else {
                separateTasks.push(t);
              }
            }

            const projectGroups = Array.from(projectGroupsMap.entries())
              .map(([projectId, groupTasks]) => {
                const proj = projectLookup.get(projectId);
                return {
                  projectId,
                  name: proj?.name || projectNameMap.get(projectId) || "Project",
                  code: proj?.code || null,
                  tasks: groupTasks,
                };
              })
              .sort((a, b) => a.name.localeCompare(b.name));

            return (
              <div
                ref={boardContainerRef}
                data-tour="tasks-board"
                className="w-full min-w-0 h-full flex flex-col gap-3 overflow-y-auto pb-2"
              >
                {/* Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 bg-white rounded-xl border border-[#E6E6E6] px-3.5 py-2.5 shrink-0">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {activeCol && (
                      <button
                        type="button"
                        onClick={() => setActiveStatusPage(null)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#E6E6E6] bg-[#FAFAFA] hover:bg-[#F0F0F0] text-xs font-semibold text-black cursor-pointer transition-colors shrink-0"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        <span>All Statuses</span>
                      </button>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className="text-sm font-bold text-black truncate">
                          {activeCol ? activeCol.label : "Filtered Tasks"}
                        </h2>
                        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-[#F5F5F5] border border-[#E6E6E6] text-black">
                          {visibleTasks.length}
                        </span>
                      </div>
                      <p className="text-xs text-[#666] truncate">
                        {activeCol
                          ? activeCol.hint
                          : "Showing tasks matching your active filters"}
                      </p>
                    </div>
                  </div>

                  {activeCol ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {STATUS_COLUMNS.map((col) => {
                        const count = filteredTasks.filter((t) => t.status === col.key).length;
                        const isActive = col.key === activeCol.key;
                        return (
                          <button
                            key={col.key}
                            type="button"
                            onClick={() => setActiveStatusPage(col.key)}
                            className={cn(
                              "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors cursor-pointer",
                              isActive
                                ? "bg-black text-white border-black"
                                : "bg-white text-black border-[#E6E6E6] hover:bg-[#F5F5F5]"
                            )}
                          >
                            <span>{col.label}</span>
                            <span
                              className={cn(
                                "px-1.5 py-0.2 rounded-full text-[10px] font-bold",
                                isActive
                                  ? "bg-white/20 text-white"
                                  : "bg-[#F5F5F5] text-[#4D4D4D]"
                              )}
                            >
                              {count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery("");
                        setStatusFilter("all");
                        setPriorityFilter("all");
                        setDueFilter("all");
                        setAssigneeFilter("all");
                        setProjectFilter("all");
                        setTypeFilter("all");
                        setRecurringFilter("all");
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E6E6E6] bg-[#FAFAFA] hover:bg-[#F0F0F0] text-xs font-semibold text-black cursor-pointer transition-colors"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Clear filters</span>
                    </button>
                  )}
                </div>

                {/* Content: Projects + Separate Tasks */}
                {visibleTasks.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-dashed border-[#E6E6E6] py-12 px-4 text-center">
                    <p className="text-sm font-semibold text-black">
                      {activeCol
                        ? `No tasks in ${activeCol.label}`
                        : "No tasks match your active filters"}
                    </p>
                    <p className="text-xs text-[#808080] mt-1">
                      {activeCol
                        ? `Tasks marked as ${activeCol.label.toLowerCase()} will appear here grouped by project and separate tasks.`
                        : "Try adjusting or clearing your filters to see all status groups."}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {projectGroups.length > 0 && (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between px-1">
                          <h3 className="text-xs font-bold uppercase tracking-wider text-[#4D4D4D] flex items-center gap-1.5">
                            <Layers className="w-3.5 h-3.5" />
                            <span>Projects ({projectGroups.length})</span>
                          </h3>
                        </div>
                        <div className="space-y-3">
                          {projectGroups.map((group) => (
                            <div
                              key={group.projectId}
                              className="bg-white rounded-2xl border border-[#E6E6E6] p-3.5 space-y-3"
                            >
                              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F0F0F0]">
                                <div className="flex items-center gap-2 min-w-0">
                                  <Layers className="w-4 h-4 text-black shrink-0" />
                                  <span className="text-sm font-bold text-black truncate">
                                    {group.name}
                                  </span>
                                  {group.code && (
                                    <span className="px-2 py-0.5 rounded-md bg-[#F5F5F5] border border-[#E6E6E6] text-[10px] font-bold text-[#4D4D4D] shrink-0">
                                      {group.code}
                                    </span>
                                  )}
                                </div>
                                <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-[#F5F5F5] border border-[#E6E6E6] text-black shrink-0">
                                  {group.tasks.length} {group.tasks.length === 1 ? "task" : "tasks"}
                                </span>
                              </div>
                              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                                {group.tasks.map((task) => {
                                  const assigneeName = formatPerson(task.assignee_id);
                                  return (
                                    <KanbanTaskCard
                                      key={task.id}
                                      task={task}
                                      assigneeName={assigneeName}
                                      creatorName={formatPerson(task.creator_id)}
                                      initials={getInitials(assigneeName)}
                                      typeName={task.task_type_id ? typeNameMap.get(task.task_type_id) : null}
                                      projectName={group.name}
                                      onSelect={openTask}
                                    />
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {separateTasks.length > 0 && (
                      <div className="bg-white rounded-2xl border border-[#E6E6E6] p-3.5 space-y-3">
                        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F0F0F0]">
                          <div className="flex items-center gap-2">
                            <CheckSquare className="w-4 h-4 text-black shrink-0" />
                            <h3 className="text-sm font-bold text-black">
                              Separate Tasks
                            </h3>
                          </div>
                          <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-[#F5F5F5] border border-[#E6E6E6] text-black">
                            {separateTasks.length} {separateTasks.length === 1 ? "task" : "tasks"}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                          {separateTasks.map((task) => {
                            const assigneeName = formatPerson(task.assignee_id);
                            return (
                              <KanbanTaskCard
                                key={task.id}
                                task={task}
                                assigneeName={assigneeName}
                                creatorName={formatPerson(task.creator_id)}
                                initials={getInitials(assigneeName)}
                                typeName={task.task_type_id ? typeNameMap.get(task.task_type_id) : null}
                                projectName={null}
                                onSelect={openTask}
                              />
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          }

          return (
            <div
              ref={boardContainerRef}
              className="w-full min-w-0 h-full overflow-hidden"
            >
              <div
                data-tour="tasks-board"
                className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-3 w-full min-w-0 items-start overflow-y-auto pb-1"
              >
                {STATUS_COLUMNS.map((col) => {
                  const colTasks = filteredTasks.filter((t) => t.status === col.key);
                  const isCancelledCol = col.key === "cancelled";
                  const projectCount = new Set(
                    colTasks.map((t) => t.project_id).filter(Boolean)
                  ).size;

                  return (
                    <button
                      key={col.key}
                      type="button"
                      data-kanban-column="true"
                      onClick={() => setActiveStatusPage(col.key)}
                      className={cn(
                        "w-full text-left flex flex-col justify-between gap-3 p-3.5 rounded-[14px] border border-[#E6E6E6] transition-all cursor-pointer hover:border-black hover:shadow-xs",
                        isCancelledCol ? "bg-[#EFEFEF]" : "bg-[#E6E6E6]"
                      )}
                    >
                      <div className="flex items-start justify-between gap-2 w-full">
                        <div className="min-w-0 flex-1">
                          <h2 className="text-sm font-semibold text-black truncate leading-tight" title={col.label}>
                            {col.label}
                          </h2>
                          <p className="truncate text-xs text-gray-500 leading-tight mt-0.5" title={col.hint}>
                            {col.hint}
                          </p>
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-white border border-[#E6E6E6] text-black shrink-0">
                          {colTasks.length}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-[11px] font-medium text-[#4D4D4D] w-full pt-1 border-t border-black/[0.06]">
                        <span className="truncate">
                          {colTasks.length === 0
                            ? "Empty"
                            : projectCount > 0
                            ? `${projectCount} ${projectCount === 1 ? "project" : "projects"} · ${colTasks.length} ${colTasks.length === 1 ? "task" : "tasks"}`
                            : `${colTasks.length} separate ${colTasks.length === 1 ? "task" : "tasks"}`}
                        </span>
                        <ChevronRight className="w-3.5 h-3.5 text-black shrink-0" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()
      ) : (
        /* Enterprise List / Table View */
        <div className="w-full min-w-0 h-full bg-white rounded-xl border border-[#E6E6E6] shadow-xs flex flex-col overflow-hidden">
          {/* Table Controls Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[#E6E6E6] bg-[#FAFAFA] shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={groupByAssignee}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setGroupByAssignee((prev) => {
                    const next = !prev;
                    if (next) {
                      setGroupByProject(false);
                      setOpenAssigneeGroupId(groupedPaginatedTasks[0]?.key || null);
                    } else {
                      setOpenAssigneeGroupId(null);
                    }
                    return next;
                  });
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer transition-colors",
                  groupByAssignee
                    ? "bg-black text-white border-black"
                    : "bg-white text-black border-[#E6E6E6] hover:bg-[#F5F5F5]"
                )}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Group by Assignee</span>
              </button>

              <button
                type="button"
                aria-pressed={groupByProject}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setGroupByProject((prev) => {
                    const next = !prev;
                    if (next) {
                      setGroupByAssignee(false);
                      const firstWithTasks = groupedByProjectTasks.find((g) => g.tasks.length > 0)?.key;
                      const fallbackKey =
                        pinnedProjectId ||
                        (projectFilter !== "all"
                          ? projectFilter === "none"
                            ? "__no_project__"
                            : projectFilter
                          : firstWithTasks ||
                            groupedByProjectTasks[0]?.key ||
                            projects[0]?.id ||
                            "__no_project__");
                      setOpenProjectGroupId(fallbackKey);
                    } else {
                      setOpenProjectGroupId(null);
                    }
                    return next;
                  });
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer transition-colors",
                  groupByProject
                    ? "bg-black text-white border-black"
                    : "bg-white text-black border-[#E6E6E6] hover:bg-[#F5F5F5]"
                )}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Group by Project</span>
              </button>

              {selectedTaskIds.size > 0 && (
                <>
                  <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#B7FF00]/25 border border-[#B7FF00]/60 text-xs font-semibold text-black">
                    <span>{selectedTaskIds.size} selected</span>
                    <button
                      type="button"
                      disabled={isBulkUpdating}
                      onClick={() => setSelectedTaskIds(new Set())}
                      className="text-[11px] font-semibold text-[#4D4D4D] hover:text-black underline cursor-pointer disabled:opacity-50"
                    >
                      Clear
                    </button>
                  </div>

                  {/* Bulk Action Toolbar */}
                  <div className="flex flex-wrap items-center gap-1.5 pl-1 border-l border-[#E6E6E6]">
                    {/* Change Due Date */}
                    <DropdownMenu.Root open={bulkDueDateOpen} onOpenChange={setBulkDueDateOpen}>
                      <DropdownMenu.Trigger asChild>
                        <button
                          type="button"
                          disabled={isBulkUpdating}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                        >
                          <Calendar className="w-3.5 h-3.5 text-[#4D4D4D]" />
                          <span>Due Date</span>
                          <ChevronDown className="w-3 h-3 text-[#808080]" />
                        </button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content
                          align="start"
                          sideOffset={4}
                          className="z-50 w-56 rounded-xl bg-white border border-[#E6E6E6] p-1.5 shadow-lg text-xs space-y-1 animate-in fade-in-0 zoom-in-95"
                        >
                          <DropdownMenu.Item
                            onSelect={() => handleBulkDueDateChange(getPresetDateIso(0))}
                            className="flex items-center justify-between px-2.5 py-1.5 rounded-lg text-black hover:bg-[#F5F5F5] cursor-pointer outline-none font-medium"
                          >
                            <span>Today</span>
                            <span className="text-[10px] text-[#808080]">{getPresetDateIso(0)}</span>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            onSelect={() => handleBulkDueDateChange(getPresetDateIso(1))}
                            className="flex items-center justify-between px-2.5 py-1.5 rounded-lg text-black hover:bg-[#F5F5F5] cursor-pointer outline-none font-medium"
                          >
                            <span>Tomorrow</span>
                            <span className="text-[10px] text-[#808080]">{getPresetDateIso(1)}</span>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            onSelect={() => handleBulkDueDateChange(getPresetDateIso(7))}
                            className="flex items-center justify-between px-2.5 py-1.5 rounded-lg text-black hover:bg-[#F5F5F5] cursor-pointer outline-none font-medium"
                          >
                            <span>Next Week</span>
                            <span className="text-[10px] text-[#808080]">{getPresetDateIso(7)}</span>
                          </DropdownMenu.Item>
                          <div className="pt-1 mt-1 border-t border-[#E6E6E6] px-1.5 pb-1 space-y-1">
                            <label className="text-[10px] font-bold uppercase tracking-wider text-[#808080] block">
                              Custom Date
                            </label>
                            <div className="flex items-center gap-1">
                              <input
                                type="date"
                                aria-label="Bulk custom due date"
                                value={bulkCustomDueDate}
                                onChange={(e) => {
                                  const dateVal = e.target.value;
                                  setBulkCustomDueDate(dateVal);
                                  if (dateVal) {
                                    handleBulkDueDateChange(dateVal);
                                  }
                                }}
                                onClick={(e) => e.stopPropagation()}
                                className="flex-1 min-w-0 px-2 py-1 rounded border border-[#E6E6E6] text-[11px] text-black focus:outline-none focus:border-black"
                              />
                            </div>
                          </div>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>

                    {/* Reassign */}
                    {(!isRegularEmployee || isDepartmentHead) && (
                      <select
                        aria-label="Bulk assign to employee"
                        value=""
                        disabled={isBulkUpdating}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val) {
                            handleBulkAssign(val === "__unassigned__" ? null : val);
                          }
                        }}
                        className="max-w-[165px] px-2.5 py-1 rounded-lg border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:border-black"
                      >
                        <option value="">Assign to...</option>
                        <option value="__unassigned__">Unassigned</option>
                        {assignableEmployees.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {formatAssigneeOptionLabel(emp)}
                          </option>
                        ))}
                      </select>
                    )}

                    {/* Export CSV */}
                    <button
                      type="button"
                      disabled={isBulkUpdating}
                      onClick={handleBulkExportCsv}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      <Download className="w-3.5 h-3.5 text-[#4D4D4D]" />
                      <span>Export CSV</span>
                    </button>

                    {/* Delete (Admin only) */}
                    <button
                      type="button"
                      disabled={isBulkUpdating}
                      onClick={() => {
                        if (!requireAdminDelete()) return;
                        setBulkDeleteConfirmOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-[#FF1493] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{isBulkUpdating ? "Updating..." : "Delete"}</span>
                    </button>
                  </div>
                </>
              )}
            </div>

            <div className="text-[11px] font-medium text-[#808080]">
              Showing {totalListTasks === 0 ? 0 : tableStartIndex + 1}–
              {Math.min(tableStartIndex + paginatedListTasks.length, totalListTasks)} of{" "}
              {totalListTasks} {totalListTasks === 1 ? "task" : "tasks"}
            </div>
          </div>

          {/* Scrollable Sticky-Header Table */}
          <div className="flex-1 min-h-0 min-w-0 w-full overflow-x-auto overflow-y-auto">
            <table className="w-full min-w-[780px] table-fixed text-sm text-left border-collapse">
              <thead className="sticky top-0 bg-[#F5F5F5] z-10 border-b border-[#E6E6E6]">
                <tr>
                  <th className="py-2.5 px-2.5 w-9">
                    <input
                      type="checkbox"
                      aria-label="Select all visible tasks"
                      checked={
                        paginatedListTasks.length > 0 &&
                        paginatedListTasks.every((t) => selectedTaskIds.has(t.id))
                      }
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setSelectedTaskIds((prev) => {
                          const next = new Set(prev);
                          for (const t of paginatedListTasks) {
                            if (checked) next.add(t.id);
                            else next.delete(t.id);
                          }
                          return next;
                        });
                      }}
                      className="h-3.5 w-3.5 rounded border-[#B3B3B3] accent-black cursor-pointer align-middle"
                    />
                  </th>
                  <th className="py-2.5 px-3 min-w-0">
                    <SortableTableHeader
                      label="Task Title"
                      column="title"
                      activeColumn={tableSortBy}
                      direction={tableSortDir}
                      onSort={handleSortTableColumn}
                    />
                  </th>
                  <th className="py-2.5 px-2.5 w-[136px]">
                    <SortableTableHeader
                      label="Assignee"
                      column="assignee"
                      activeColumn={tableSortBy}
                      direction={tableSortDir}
                      onSort={handleSortTableColumn}
                    />
                  </th>
                  <th className="py-2.5 px-2.5 w-[196px]">
                    <SortableTableHeader
                      label="Status"
                      column="status"
                      activeColumn={tableSortBy}
                      direction={tableSortDir}
                      onSort={handleSortTableColumn}
                    />
                  </th>
                  <th className="py-2.5 px-2.5 w-[92px]">
                    <SortableTableHeader
                      label="Priority"
                      column="priority"
                      activeColumn={tableSortBy}
                      direction={tableSortDir}
                      onSort={handleSortTableColumn}
                    />
                  </th>
                  <th className="py-2.5 px-2.5 w-[116px] text-[11px] font-bold uppercase tracking-wider text-[#4D4D4D] whitespace-nowrap truncate">
                    Type / Sched.
                  </th>
                  <th className="py-2.5 px-3 w-[126px]">
                    <SortableTableHeader
                      label="Due Date"
                      column="due_date"
                      activeColumn={tableSortBy}
                      direction={tableSortDir}
                      onSort={handleSortTableColumn}
                    />
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E6E6E6]">
                {(() => {
                  const renderTaskTableRow = (task: TaskRecord) => {
                    const assigneeName = formatPerson(task.assignee_id);
                    return (
                      <TaskTableRow
                        key={task.id}
                        task={task}
                        assigneeName={assigneeName}
                        initials={getInitials(assigneeName)}
                        typeName={
                          task.task_type_id ? typeNameMap.get(task.task_type_id) : null
                        }
                        projectName={
                          task.project_id ? projectNameMap.get(task.project_id) : null
                        }
                        isAssignedToCurrentUser={isAssignedToMe(task)}
                        isSelected={selectedTaskIds.has(task.id)}
                        isStatusPending={mutations.updateTaskStatus.isPending}
                        onToggleSelect={toggleTableTaskSelection}
                        onSelect={openTask}
                        onUpdateStatus={(taskId, status, note) =>
                          mutations.updateTaskStatus.mutate({
                            taskId,
                            status,
                            note,
                          })
                        }
                        onRejectTask={(targetTask) => {
                          setRejectingTask(targetTask);
                          setRejectReason("");
                        }}
                        onCompleteTask={(targetTask) => {
                          mutations.updateTaskStatus.mutate({
                            taskId: targetTask.id,
                            status: "done",
                          });
                          setLogTimePromptTask(targetTask);
                          setLogTimeMinutes(String(targetTask.estimated_minutes || 60));
                        }}
                      />
                    );
                  };

                  if (groupByAssignee) {
                    if (groupedPaginatedTasks.length === 0) {
                      return (
                        <tr className="bg-white">
                          <td colSpan={7} className="py-8 px-4 text-center text-xs text-[#808080]">
                            {tasks.length === 0 ? "No tasks yet" : "No tasks match these filters"}
                          </td>
                        </tr>
                      );
                    }
                    return groupedPaginatedTasks.map((group) => {
                      const isGroupOpen = openAssigneeGroupId === group.key;
                      return (
                        <React.Fragment key={group.key}>
                          <tr
                            data-assignee-group-id={group.key}
                            aria-expanded={isGroupOpen}
                            onClick={() => toggleAssigneeGroup(group.key)}
                            className="bg-[#FAFAFA] hover:bg-[#F2F2F2] cursor-pointer transition-colors"
                          >
                            <td colSpan={7} className="py-2 px-3">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  {isGroupOpen ? (
                                    <ChevronDown className="w-3.5 h-3.5 text-[#4D4D4D]" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5 text-[#4D4D4D]" />
                                  )}
                                  <span className="w-5 h-5 rounded-full bg-[#E6E6E6] text-black font-semibold text-[9px] flex items-center justify-center shrink-0">
                                    {group.initials}
                                  </span>
                                  <span className="text-xs font-bold text-black">
                                    {group.name}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-[#E6E6E6] text-[#4D4D4D]">
                                    {group.tasks.length}{" "}
                                    {group.tasks.length === 1 ? "task" : "tasks"}
                                  </span>
                                </div>
                              </div>
                            </td>
                          </tr>
                          {isGroupOpen && group.tasks.map(renderTaskTableRow)}
                        </React.Fragment>
                      );
                    });
                  }

                  if (groupByProject) {
                    const showEmptyProjectsBanner =
                      projects.length === 0 && projectFilter === "all";
                    return (
                      <>
                        {showEmptyProjectsBanner && (
                          <tr
                            data-testid="empty-projects-section"
                            className="bg-[#FAFAFA] border-b border-[#E6E6E6]"
                          >
                            <td colSpan={7} className="py-3 px-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="w-5 h-5 rounded-md bg-[#E6E6E6] text-black flex items-center justify-center shrink-0">
                                    <Layers className="w-3 h-3" />
                                  </span>
                                  <span className="text-xs font-bold text-black">
                                    No projects yet
                                  </span>
                                  <span className="text-xs text-[#808080]">
                                    Create a project to group tasks and track milestones.
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setCreateProjectOpen(true)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-[11px] font-semibold text-black cursor-pointer transition-colors"
                                >
                                  <FolderPlus className="w-3 h-3" />
                                  <span>New project</span>
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                        {groupedByProjectTasks.map((group) => {
                          const isExpanded = openProjectGroupId === group.key;
                          const isHighlighted = highlightedProjectId === group.key;
                          return (
                            <React.Fragment key={group.key}>
                              <tr
                                ref={(el) => {
                                  if (!group.isUnassignedProject) {
                                    projectRowRefs.current[group.key] = el;
                                  }
                                }}
                                data-project-group-id={group.key}
                                data-highlighted={isHighlighted ? "true" : undefined}
                                aria-expanded={isExpanded}
                                onClick={() => toggleProjectGroup(group.key)}
                                className={cn(
                                  "cursor-pointer transition-colors",
                                  isHighlighted
                                    ? "bg-[#B7FF00]/20 hover:bg-[#B7FF00]/30 ring-2 ring-inset ring-black"
                                    : "bg-[#FAFAFA] hover:bg-[#F2F2F2]"
                                )}
                              >
                            <td colSpan={7} className="py-2 px-3">
                              <div className="flex items-center justify-between gap-2 min-w-0 w-full">
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  {isExpanded ? (
                                    <ChevronDown className="w-3.5 h-3.5 text-[#4D4D4D] shrink-0" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5 text-[#4D4D4D] shrink-0" />
                                  )}
                                  <span className="w-5 h-5 rounded-md bg-[#E6E6E6] text-black flex items-center justify-center shrink-0">
                                    <Layers className="w-3 h-3" />
                                  </span>
                                  <span
                                    title={group.label}
                                    className={cn(
                                      "text-xs font-bold truncate",
                                      group.isUnassignedProject ? "text-[#808080]" : "text-black"
                                    )}
                                  >
                                    {group.label}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-[#E6E6E6] text-[#4D4D4D] shrink-0">
                                    {group.tasks.length}{" "}
                                    {group.tasks.length === 1 ? "task" : "tasks"}
                                  </span>
                                  {group.deptLabel && (
                                    <span className="hidden sm:inline-flex px-2 py-0.5 rounded-full text-[10px] font-medium bg-white border border-[#E6E6E6] text-[#4D4D4D] shrink-0 max-w-[160px] truncate">
                                      {group.deptLabel}
                                    </span>
                                  )}
                                  {group.inchargeLabel && (
                                    <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-[#E6E6E6] text-black shrink-0 max-w-[170px] truncate">
                                      Incharge: {group.inchargeLabel}
                                    </span>
                                  )}
                                </div>
                                {!group.isUnassignedProject && (
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {group.canCreateTaskInProject && (
                                      <button
                                        type="button"
                                        aria-label={`Add task to ${group.label}`}
                                        title={`Add task to ${group.label}`}
                                        onMouseDown={(e) => e.preventDefault()}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleOpenCreateModal(group.key);
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-[11px] font-semibold text-black transition-colors cursor-pointer shrink-0"
                                      >
                                        <Plus className="w-3 h-3" />
                                        <span>Add task</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      aria-label={`Delete project ${group.label}`}
                                      title={`Delete project ${group.label}`}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (!requireAdminDelete()) return;
                                        setProjectToDelete({
                                          id: group.key,
                                          name: group.label,
                                        });
                                      }}
                                      className="p-1 rounded-md text-[#808080] hover:text-[#FF1493] hover:bg-red-50 transition-colors cursor-pointer shrink-0"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                          {isExpanded &&
                            (group.tasks.length > 0 ? (
                              group.tasks.map(renderTaskTableRow)
                            ) : (
                              <tr className="bg-white">
                                <td colSpan={7} className="py-3 px-4">
                                  <div className="flex items-center justify-between gap-3 text-xs text-[#808080]">
                                    <span>No tasks in this project yet.</span>
                                    {!group.isUnassignedProject && group.canCreateTaskInProject && (
                                      <button
                                        type="button"
                                        onClick={() => handleOpenCreateModal(group.key)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#E6E6E6] bg-[#F5F5F5] hover:bg-[#E6E6E6] text-[11px] font-semibold text-black cursor-pointer transition-colors"
                                      >
                                        <Plus className="w-3 h-3" />
                                        <span>Add task</span>
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            ))}
                        </React.Fragment>
                          );
                        })}
                      </>
                    );
                  }

                  if (paginatedListTasks.length === 0) {
                    return (
                      <tr className="bg-white">
                        <td colSpan={7} className="py-8 px-4 text-center text-xs text-[#808080]">
                          {tasks.length === 0 ? "No tasks yet" : "No tasks match these filters"}
                        </td>
                      </tr>
                    );
                  }

                  return paginatedListTasks.map(renderTaskTableRow);
                })()}
              </tbody>
            </table>
          </div>

          {/* Client-Side Pagination Footer */}
          <div className="flex items-center justify-between gap-3 px-3 py-2 border-t border-[#E6E6E6] bg-[#FAFAFA] text-xs shrink-0">
            <span className="text-[#808080] font-medium">
              Showing {totalListTasks === 0 ? 0 : tableStartIndex + 1}–
              {Math.min(tableStartIndex + paginatedListTasks.length, totalListTasks)} of{" "}
              {totalListTasks} {totalListTasks === 1 ? "task" : "tasks"}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safeTablePage <= 1}
                onClick={() => setTablePage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-black font-semibold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Previous</span>
              </button>
              <span className="text-[11px] font-semibold text-[#4D4D4D]">
                Page {safeTablePage} of {totalTablePages}
              </span>
              <button
                type="button"
                disabled={safeTablePage >= totalTablePages}
                onClick={() => setTablePage((p) => Math.min(totalTablePages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-black font-semibold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
      </div>

      {/* Create Task Modal */}
      {createTaskOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeCreateTask();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-task-title"
            onKeyDown={event => { if (event.key === "Escape") closeCreateTask(); }}
            className="w-full max-w-xl bg-white rounded-2xl border border-[#E6E6E6] shadow-xl p-6 space-y-4 max-h-[92vh] overflow-y-auto animate-in fade-in duration-150"
          >
            <div className="flex items-center justify-between pb-2 border-b border-[#E6E6E6]">
              <h2 id="create-task-title" className="text-base font-bold text-black text-left">
                Create new task
              </h2>
              <button
                type="button"
                autoFocus
                aria-label="Close create task dialog"
                onClick={closeCreateTask}
                className="p-1 rounded text-[#808080] hover:text-black cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateTask} className="space-y-3.5 text-left">
              {/* Type Dropdown (First Field, Grouped by Department) */}
              <div>
                <label className="block text-xs font-bold text-black mb-1">
                  Task type & preset
                </label>
                <select
                  value={selectedTypeId}
                  onChange={(e) => handleSelectType(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black focus:outline-none focus:border-black"
                >
                  <option value="">No Type (Custom / Blank)</option>
                  {groupedTaskTypes.userDept.length > 0 && (
                    <optgroup label="Your Department">
                      {groupedTaskTypes.userDept.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {groupedTaskTypes.general.length > 0 && (
                    <optgroup label="General (All Teams)">
                      {groupedTaskTypes.general.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {groupedTaskTypes.otherDepts.length > 0 && (
                    <optgroup label="Other Teams">
                      {groupedTaskTypes.otherDepts.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <option value="other">Other (Blank structure)</option>
                </select>
                <p className="text-[11px] text-[#808080] mt-1">
                  Selecting a type suggests default priority, duration, description template, and working-day due date into unedited fields.
                </p>
              </div>

              {/* Title */}
              <div>
                <label className="block text-xs font-bold text-black mb-1">
                  Task title *
                </label>
                <input
                  required
                  minLength={2}
                  value={newTitle}
                  onChange={(e) => {
                    setNewTitle(e.target.value);
                    editedFields.current.add("title");
                  }}
                  placeholder="e.g. Audit Q4 payroll shifts, Fix login redirect..."
                  className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black focus:outline-none focus:border-black"
                />
              </div>

              {/* Description Template */}
              <div>
                <label className="block text-xs font-bold text-black mb-1">
                  Description / template
                </label>
                <textarea
                  rows={3}
                  value={newDescription}
                  onChange={(e) => {
                    setNewDescription(e.target.value);
                    editedFields.current.add("description");
                  }}
                  placeholder="Acceptance criteria and notes..."
                  className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black font-sans focus:outline-none focus:border-black"
                />
              </div>

              {/* Checklist under description */}
              {selectedChecklist.length > 0 && (
                <div className="p-3 rounded-lg bg-[#F5F5F5] border border-[#E6E6E6] space-y-2">
                  <span className="text-[11px] font-bold text-black flex items-center gap-1.5">
                    <CheckSquare className="w-3.5 h-3.5 text-black" />
                    Sub-tasks from checklist (optional)
                  </span>
                  <div className="space-y-1.5">
                    {taskTypes.find((t) => t.id === selectedTypeId)?.checklist?.map((item) => (
                      <label key={item} className="flex items-center gap-2 text-xs text-black cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedChecklist.includes(item)}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedChecklist((prev) => [...prev, item]);
                            else setSelectedChecklist((prev) => prev.filter((i) => i !== item));
                          }}
                          className="rounded text-black"
                        />
                        <span>{item}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* Project Grouping (shown above scope so choosing a project applies its settings) */}
              {isRestrictedDeptHead ? (
                <div>
                  <label className="block text-xs font-bold text-black mb-1">
                    Project *
                  </label>
                  {myAssignedProjects.length > 0 ? (
                    <select
                      required
                      aria-label="Task Project"
                      value={newProjectId}
                      onChange={(e) => setNewProjectId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black focus:outline-none focus:border-black"
                    >
                      {myAssignedProjects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.code ? `${p.code} · ${p.name}` : p.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                      You can only create tasks inside a project assigned to you or your department. Ask an admin or HR to assign a project first.
                    </div>
                  )}
                </div>
              ) : !isPureEmployee ? (
                <div>
                  <label className="block text-xs font-bold text-black mb-1">
                    Project (optional)
                  </label>
                  <select
                    aria-label="Task Project"
                    value={newProjectId}
                    onChange={(e) => setNewProjectId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black focus:outline-none focus:border-black"
                  >
                    <option value="">No Project (Standalone Task)</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code ? `${p.code} · ${p.name}` : p.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {/* Assignment Scope & Assignee / Incharge */}
              {isPureEmployee ? (
                <div>
                  <label className="block text-xs font-bold text-black mb-1">
                    Assignee
                  </label>
                  <select
                    aria-label="Task Assignee"
                    value={newAssigneeId}
                    onChange={(e) => {
                      setNewAssigneeId(e.target.value);
                      editedFields.current.add("assignee");
                    }}
                    className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black focus:outline-none focus:border-black"
                  >
                    <option value="">Unassigned</option>
                    {assignableEmployees
                      .filter((emp) => isCurrentUserEmployee(emp))
                      .map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {formatAssigneeOptionLabel(emp)}
                        </option>
                      ))}
                  </select>
                </div>
              ) : (
                <AssignmentScopeControls
                  entityLabel="Task"
                  assignmentType={effectiveTaskAssignmentType}
                  onAssignmentTypeChange={(next) => {
                    setTaskAssignmentType(next);
                  }}
                  departmentIds={effectiveTaskDepartmentIds}
                  onDepartmentIdsChange={setTaskDepartmentIds}
                  departments={departments}
                  inchargeId={effectiveTaskAssigneeId}
                  onInchargeIdChange={setNewAssigneeId}
                  assigneeOptions={assignableEmployees}
                  formatPerson={formatPerson}
                  formatAssigneeOptionLabel={formatAssigneeOptionLabel}
                  workloadMap={workloadMap}
                  suggestedAssignees={suggestedAssignees}
                  showWorkload={!taskAssigneeLockedReason}
                  scopeLockedProjectName={
                    selectedTaskProject
                      ? selectedTaskProject.code
                        ? `${selectedTaskProject.code} · ${selectedTaskProject.name}`
                        : selectedTaskProject.name
                      : null
                  }
                  assigneeLockedReason={taskAssigneeLockedReason}
                  inchargeFieldLabel="Assignee / Incharge"
                  deptSelectAriaLabel="Task Department"
                  assigneeSelectAriaLabel="Task Assignee"
                  companyWideUnassignedLabel="Unassigned"
                  individualUnassignedLabel="Unassigned"
                  onAssigneeEdited={() => editedFields.current.add("assignee")}
                />
              )}

              {/* Priority & Estimated Duration Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-black mb-1">
                    Priority
                  </label>
                  <select
                    aria-label="Task Priority"
                    value={newPriority}
                    onChange={(e) => {
                      setNewPriority(e.target.value as TaskPriority);
                      editedFields.current.add("priority");
                    }}
                    className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black focus:outline-none focus:border-black"
                  >
                    {PRIORITY_OPTIONS.map((p) => (
                      <option key={p} value={p}>
                        {p.charAt(0).toUpperCase() + p.slice(1)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-black mb-1">
                    Estimated Duration
                  </label>
                  <div className="w-full px-3 py-2 rounded-lg bg-[#F9F9F9] border border-[#E6E6E6] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-black">
                      <Timer className="w-3.5 h-3.5 text-[#4D4D4D]" />
                      <span>
                        {autoEstimatedMinutes
                          ? formatEstimatedDuration(autoEstimatedMinutes)
                          : "Select a due date"}
                      </span>
                    </div>
                    <span className="text-[10px] font-medium text-[#666]">
                      Auto-calculated
                    </span>
                  </div>
                </div>
              </div>

              {/* Due Date Presets: Today, Tomorrow, Day After Tomorrow, Custom Date */}
              <div className="space-y-2 p-3.5 rounded-xl bg-[#F9F9F9] border border-[#E6E6E6]">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-black flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-black" />
                    Due date *
                  </label>
                  {newDueDate ? (
                    <span className="text-[11px] font-medium text-black">
                      Deadline: <span className="font-bold underline">{formatDueDateDisplay(newDueDate)}</span> ({newDueDate})
                    </span>
                  ) : (
                    <span className="text-[11px] font-semibold text-[#FF1493]">Required</span>
                  )}
                </div>

                {/* Preset Buttons */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setNewDueDate(getPresetDateIso(0));
                      setDueDateError("");
                      setShowCustomDatePicker(false);
                      setAutoDueSuggested(false);
                      setSuggestedDueText("");
                      editedFields.current.add("dueDate");
                    }}
                    className={cn(
                      "px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer",
                      newDueDate === getPresetDateIso(0)
                        ? "bg-black text-white border-black shadow-xs"
                        : "bg-white hover:bg-[#F5F5F5] border-[#E6E6E6] text-black"
                    )}
                  >
                    Today
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setNewDueDate(getPresetDateIso(1));
                      setDueDateError("");
                      setShowCustomDatePicker(false);
                      setAutoDueSuggested(false);
                      setSuggestedDueText("");
                      editedFields.current.add("dueDate");
                    }}
                    className={cn(
                      "px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer",
                      newDueDate === getPresetDateIso(1)
                        ? "bg-black text-white border-black shadow-xs"
                        : "bg-white hover:bg-[#F5F5F5] border-[#E6E6E6] text-black"
                    )}
                  >
                    Tomorrow
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setNewDueDate(getPresetDateIso(2));
                      setDueDateError("");
                      setShowCustomDatePicker(false);
                      setAutoDueSuggested(false);
                      setSuggestedDueText("");
                      editedFields.current.add("dueDate");
                    }}
                    className={cn(
                      "px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer",
                      newDueDate === getPresetDateIso(2)
                        ? "bg-black text-white border-black shadow-xs"
                        : "bg-white hover:bg-[#F5F5F5] border-[#E6E6E6] text-black"
                    )}
                  >
                    Day after tomorrow
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowCustomDatePicker(!showCustomDatePicker);
                      editedFields.current.add("dueDate");
                    }}
                    className={cn(
                      "px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all flex items-center gap-1.5 cursor-pointer",
                      Boolean(
                        newDueDate &&
                          newDueDate !== getPresetDateIso(0) &&
                          newDueDate !== getPresetDateIso(1) &&
                          newDueDate !== getPresetDateIso(2)
                      )
                        ? "bg-black text-white border-black shadow-xs"
                        : "bg-white hover:bg-[#F5F5F5] border-[#E6E6E6] text-black"
                    )}
                  >
                    <Calendar className="w-3 h-3" />
                    <span>
                      {Boolean(
                        newDueDate &&
                          newDueDate !== getPresetDateIso(0) &&
                          newDueDate !== getPresetDateIso(1) &&
                          newDueDate !== getPresetDateIso(2)
                      )
                        ? `Custom: ${newDueDate}`
                        : "Custom date..."}
                    </span>
                  </button>
                </div>

                {/* Custom Date Input */}
                {(showCustomDatePicker ||
                  Boolean(
                    newDueDate &&
                      newDueDate !== getPresetDateIso(0) &&
                      newDueDate !== getPresetDateIso(1) &&
                      newDueDate !== getPresetDateIso(2)
                  )) && (
                  <div className="pt-1.5 flex items-center gap-2">
                    <input
                      type="date"
                      required
                      aria-label="Custom Due Date"
                      value={newDueDate}
                      onChange={(e) => {
                        setNewDueDate(e.target.value);
                        if (e.target.value.trim()) setDueDateError("");
                        setAutoDueSuggested(false);
                        setSuggestedDueText("");
                        editedFields.current.add("dueDate");
                      }}
                      className="px-3 py-1.5 rounded-lg bg-white border border-black text-xs font-semibold text-black focus:outline-none"
                    />
                    <span className="text-[11px] text-[#808080]">
                      Pick any specific calendar deadline
                    </span>
                  </div>
                )}

                {dueDateError && (
                  <p className="text-[11px] font-semibold text-[#FF1493]">
                    {dueDateError}
                  </p>
                )}

                {/* Suggested Due Date Chip from Type Preset */}
                {suggestedDueText && newDueDate && autoDueSuggested && (
                  <div className="mt-1 flex items-center justify-between text-[11px] text-[#4D4D4D] bg-white border border-[#E6E6E6] rounded px-2.5 py-1">
                    <span>Preset suggested due date: <strong>{suggestedDueText}</strong></span>
                  </div>
                )}
              </div>

              <details className="rounded-xl border border-[#E6E6E6] p-3">
                <summary className="cursor-pointer text-sm font-semibold">Additional options
                  <span className="ml-2 text-xs font-normal text-[#666]">
                    {[isRepeating ? repeatFrequency : "", isPureEmployee ? projectNameMap.get(newProjectId) : "", assigneeGoals.find(goal => goal.id === newGoalId)?.title].filter(Boolean).join(" · ") || (isPureEmployee ? "Schedule, project and performance goal" : "Schedule and performance goal")}
                  </span>
                </summary>
              <div className="pt-2 border-t border-[#E6E6E6] space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-black flex items-center gap-1.5">
                    <Repeat className="w-3.5 h-3.5 text-black" />
                    Repeat schedule (optional)
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-[#4D4D4D] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isRepeating}
                      onChange={(e) => setIsRepeating(e.target.checked)}
                      className="rounded text-black"
                    />
                    <span>Repeating task</span>
                  </label>
                </div>

                {isRepeating && (
                  <div className="p-3 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6] space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-[#808080] mb-1">
                          Frequency
                        </label>
                        <select
                          value={repeatFrequency}
                          onChange={(e) => setRepeatFrequency(e.target.value as any)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black"
                        >
                          <option value="daily">Daily (Working days only)</option>
                          <option value="weekly">Weekly (Pick weekday)</option>
                          <option value="monthly">Monthly (Pick day of month)</option>
                          <option value="every_n_working_days">Every N Working Days</option>
                        </select>
                      </div>

                      {repeatFrequency === "weekly" && (
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-[#808080] mb-1">
                            Day of week
                          </label>
                          <select
                            value={repeatWeekday}
                            onChange={(e) => setRepeatWeekday(Number(e.target.value))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black"
                          >
                            <option value={1}>Monday</option>
                            <option value={2}>Tuesday</option>
                            <option value={3}>Wednesday</option>
                            <option value={4}>Thursday</option>
                            <option value={5}>Friday</option>
                          </select>
                        </div>
                      )}

                      {repeatFrequency === "monthly" && (
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-[#808080] mb-1">
                            Day of month (clamped)
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={31}
                            value={repeatDayOfMonth}
                            onChange={(e) => setRepeatDayOfMonth(Math.max(1, Math.min(31, Number(e.target.value) || 1)))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black"
                          />
                        </div>
                      )}

                      {repeatFrequency === "every_n_working_days" && (
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-[#808080] mb-1">
                            Interval (N working days)
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={30}
                            value={repeatInterval}
                            onChange={(e) => setRepeatInterval(Math.max(1, Number(e.target.value) || 1))}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black"
                          />
                        </div>
                      )}

                      <div className="sm:col-span-2">
                        <label className="block text-[10px] font-bold uppercase text-[#808080] mb-1">
                          End date (optional)
                        </label>
                        <input
                          type="date"
                          value={repeatEndDate}
                          onChange={(e) => setRepeatEndDate(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Project Grouping for pure employee view */}
              {isPureEmployee && (
                <div>
                  <label className="block text-xs font-bold text-black mb-1">
                    Project (optional)
                  </label>
                  <select
                    aria-label="Task Project"
                    value={newProjectId}
                    onChange={(e) => setNewProjectId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black"
                  >
                    <option value="">No Project</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code ? `${p.code} · ${p.name}` : p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Linked KPI Goal (Phase 5) */}
              {FEATURES.KPI && assigneeGoals.length > 0 && (
                <div>
                  <label className="block text-xs font-bold text-black mb-1">
                    Performance goal (optional)
                  </label>
                  <select
                    aria-label="Link to KPI Goal"
                    value={newGoalId}
                    onChange={(e) => setNewGoalId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black focus:outline-none focus:border-black"
                  >
                    <option value="">No Goal Linked</option>
                    {assigneeGoals.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title} ({g.status.replace("_", " ")})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              </details>
              {/* Optional Staged Attachments */}
              <div className="space-y-2 pt-2 border-t border-[#E6E6E6]">
                <AttachmentDropzone
                  label="Attachments (Optional)"
                  helperText="Stage PDF, JPG, or PNG files (max 10 MB). Uploaded after task creation."
                  onFileSelect={(picked) => {
                    if (!picked) return;
                    setStagedTaskFiles((prev) =>
                      prev.some((f) => f.name === picked.name && f.size === picked.size)
                        ? prev
                        : [...prev, picked]
                    );
                  }}
                />
                {stagedTaskFiles.length > 0 && (
                  <div className="space-y-1">
                    {stagedTaskFiles.map((f, idx) => (
                      <div
                        key={`${f.name}-${idx}`}
                        className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-[#F5F5F5] border border-[#E6E6E6] text-xs"
                      >
                        <span className="truncate font-medium text-black">{f.name}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${f.name}`}
                          onClick={() =>
                            setStagedTaskFiles((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="text-[#808080] hover:text-black p-0.5 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {/* Modal Footer */}
              <div className="flex justify-end gap-2 pt-3 border-t border-[#E6E6E6]">
                <button
                  type="button"
                  onClick={closeCreateTask}
                  className="px-4 py-2 rounded-lg bg-white border border-[#E6E6E6] hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer shadow-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    mutations.createTask.isPending ||
                    (isRestrictedDeptHead && myAssignedProjects.length === 0)
                  }
                  className="px-5 py-2 rounded-lg bg-black hover:bg-[#1A1A1A] text-white text-xs font-semibold cursor-pointer disabled:opacity-60 shadow-xs"
                >
                  {mutations.createTask.isPending ? "Creating..." : "Create task"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Log Time Prompt Modal (Phase 2 Inline Prompt on Completion) */}
      {logTimePromptTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs">
          <div className="w-full max-w-sm bg-white rounded-2xl border border-[#E6E6E6] shadow-xl p-5 space-y-3 animate-in fade-in duration-150">
            <div className="flex items-center gap-2">
              <Timer className="w-4 h-4 text-black" />
              <h3 className="text-sm font-bold text-black">Log time for this task?</h3>
            </div>
            <p className="text-xs text-[#4D4D4D]">
              &quot;{logTimePromptTask.title}&quot; has been completed. Would you like to log your work time?
            </p>
            <div className="space-y-2 pt-1">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-black">Minutes:</span>
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={logTimeMinutes}
                  onChange={(e) => setLogTimeMinutes(e.target.value)}
                  className="flex-1 px-2.5 py-1 rounded border border-[#E6E6E6] text-xs text-black"
                />
              </div>
              <input
                type="text"
                placeholder="Optional work note..."
                value={logTimeNote}
                onChange={(e) => setLogTimeNote(e.target.value)}
                className="w-full px-2.5 py-1 rounded border border-[#E6E6E6] text-xs text-black"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-[#E6E6E6]">
              <button
                type="button"
                onClick={() => setLogTimePromptTask(null)}
                className="px-3 py-1.5 text-xs font-semibold text-[#808080] hover:text-black cursor-pointer"
              >
                Skip
              </button>
              <button
                type="button"
                onClick={async () => {
                  const mins = Number(logTimeMinutes);
                  if (mins > 0 && logTimePromptTask) {
                    await mutations.logTime.mutateAsync({
                      taskId: logTimePromptTask.id,
                      workDate: new Date().toISOString().slice(0, 10),
                      minutes: mins,
                      note: logTimeNote.trim() || undefined,
                    });
                  }
                  setLogTimePromptTask(null);
                }}
                className="px-4 py-1.5 text-xs font-semibold bg-black hover:bg-[#1A1A1A] text-white rounded-lg cursor-pointer"
              >
                Log time
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Project Modal */}
      {createProjectOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget && !mutations.createProject.isPending) {
              setCreateProjectOpen(false);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-project-title"
            className="w-full max-w-lg bg-white rounded-2xl border border-[#E6E6E6] shadow-xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h2 id="create-project-title" className="text-base font-bold text-black">
                Create Project Grouping
              </h2>
              <button
                type="button"
                aria-label="Close project modal"
                disabled={mutations.createProject.isPending}
                onClick={() => setCreateProjectOpen(false)}
                className="p-1 rounded text-[#808080] hover:text-black cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateProject} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-black mb-1">Project Name *</label>
                <input
                  required
                  minLength={2}
                  value={projName}
                  onChange={(e) => setProjName(e.target.value)}
                  placeholder="e.g., Q4 Payroll Modernization"
                  className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-black mb-1">Code / Prefix</label>
                <input
                  value={projCode}
                  onChange={(e) => setProjCode(e.target.value)}
                  placeholder="e.g., PAY"
                  className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black uppercase"
                />
              </div>

              <AssignmentScopeControls
                entityLabel="Project"
                assignmentType={projAssignmentType}
                onAssignmentTypeChange={setProjAssignmentType}
                departmentIds={projDepartmentIds}
                onDepartmentIdsChange={setProjDepartmentIds}
                departments={departments}
                inchargeId={projInchargeId}
                onInchargeIdChange={setProjInchargeId}
                assigneeOptions={employees}
                formatPerson={formatPerson}
                formatAssigneeOptionLabel={formatAssigneeOptionLabel}
                isIndividualRequired={true}
                assigneeLockedReason={
                  projAssignmentType === "department" && projectInchargeLock.isLocked
                    ? "Department Head"
                    : null
                }
                deptSelectAriaLabel="Project Department"
                assigneeSelectAriaLabel="Project Incharge"
                companyWideUnassignedLabel="No specific incharge (All Teams)"
                individualUnassignedLabel="Select individual..."
              />

              <div>
                <label className="block text-xs font-bold text-black mb-1">Description</label>
                <textarea
                  rows={2}
                  value={projDesc}
                  onChange={(e) => setProjDesc(e.target.value)}
                  placeholder="Goals and deliverables..."
                  className="w-full px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#E6E6E6]">
                <button
                  type="button"
                  disabled={mutations.createProject.isPending}
                  onClick={() => setCreateProjectOpen(false)}
                  className="px-4 py-2 rounded-lg bg-white border border-[#E6E6E6] hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer shadow-xs disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={mutations.createProject.isPending}
                  className="px-5 py-2 rounded-lg bg-black hover:bg-[#1A1A1A] text-white text-xs font-semibold cursor-pointer disabled:opacity-60 shadow-xs"
                >
                  {mutations.createProject.isPending
                    ? "Creating..."
                    : "Create Project"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Task Slide-Over Drawer */}
      {selectedTask && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/35 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeTask();
          }}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Task Details"
            onKeyDown={event => { if (event.key === "Escape") closeTask(); }}
            className="w-full max-w-xl bg-white h-full overflow-y-auto border-l border-[#E6E6E6] shadow-xl p-6 space-y-5 animate-in slide-in-from-right duration-200"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#E6E6E6]">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill
                    status={selectedTask.status}
                    label={selectedTask.status === "done" ? "Completed" : undefined}
                  />
                  <StatusPill status={selectedTask.priority} />
                  {selectedTask.task_type_id && (
                    <TaskTypeBadge typeName={typeNameMap.get(selectedTask.task_type_id)} />
                  )}
                  <DueBadge
                    dueDate={selectedTask.due_date}
                    status={selectedTask.status}
                  />
                  {selectedTask.recurrence_id && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-[#F5F5F5] border border-[#E6E6E6] text-black">
                      <Repeat className="w-3 h-3 text-black" />
                      Recurring
                    </span>
                  )}
                </div>
                <h2 className="text-lg font-bold text-black">
                  {selectedTask.title}
                </h2>
                {selectedTask.project_id && (
                  <p className="text-xs font-semibold text-black">
                    Project: {projectNameMap.get(selectedTask.project_id) || "Assigned Project"}
                  </p>
                )}
              </div>

              <button
                type="button"
                autoFocus
                aria-label="Close task drawer"
                onClick={closeTask}
                className="p-1 rounded text-[#808080] hover:text-black cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Surface Blocker Reason prominently when task is blocked */}
            {selectedTask.status === "blocked" && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs space-y-1.5 animate-in fade-in-0 duration-150">
                <div className="flex items-center gap-1.5 font-bold text-amber-900">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>Task is currently blocked</span>
                </div>
                <p className="text-amber-800 leading-relaxed font-medium pl-5.5">
                  {blockerReason ? (
                    <>
                      <strong className="text-amber-950 font-bold">Reason:</strong> {blockerReason}
                    </>
                  ) : (
                    "This task is marked as blocked and waiting for resolution before execution can resume."
                  )}
                </p>
              </div>
            )}
            {/* Parent Task Completion Gentle Banner (Phase 4) */}
            {parentSubtasks.length > 0 &&
              allSubtasksDone &&
              selectedTask.status === "in_progress" &&
              isAssignedToMe(selectedTask) && (
              <div className="p-3 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-black shrink-0" />
                  <span className="text-xs font-semibold text-black">
                    All {parentSubtasks.length} sub-tasks are done. Mark this task as done?
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    mutations.updateTaskStatus.mutate({
                      taskId: selectedTask.id,
                      status: "done",
                      note: "Completed all sub-tasks",
                    });
                    setLogTimePromptTask(selectedTask);
                    setLogTimeMinutes(String(selectedTask.estimated_minutes || 60));
                  }}
                  className="px-3 py-1 text-xs font-semibold bg-black hover:bg-[#1A1A1A] text-white rounded-lg whitespace-nowrap cursor-pointer"
                >
                  Mark done
                </button>
              </div>
            )}

            {/* Recurring Task Status Banner & Stop Repeating (Phase 3) */}
            {selectedTask.recurrence_id && (
              <div className="p-3 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-black">
                  <Repeat className="w-4 h-4 text-black shrink-0" />
                  <span>
                    {(() => {
                      const rec = recurrences.find((r) => r.id === selectedTask.recurrence_id);
                      if (!rec) return "Recurring schedule active";
                      if (rec.frequency === "daily") return "Repeats every working day";
                      if (rec.frequency === "weekly") {
                        const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
                        return `Repeats every ${rec.weekday !== null ? days[rec.weekday] : "week"}`;
                      }
                      if (rec.frequency === "monthly") return `Repeats monthly (day ${rec.day_of_month || 1})`;
                      return `Repeats every ${rec.interval_n} working days`;
                    })()}
                  </span>
                </div>
                {canStopRecurrence(selectedTask) && (
                  <button
                    type="button"
                    onClick={() => mutations.stopRecurrence.mutate(selectedTask.recurrence_id!)}
                    className="px-2.5 py-1 text-[11px] font-semibold text-red-600 border border-red-200 rounded hover:bg-red-50 cursor-pointer"
                  >
                    Stop future occurrences
                  </button>
                )}
              </div>
            )}

            {/* Description */}
            {selectedTask.description && (
              <div className="p-3.5 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6] text-xs text-black leading-relaxed whitespace-pre-wrap">
                {selectedTask.description}
              </div>
            )}

            {/* Status & Assignment Controls */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {isAssignedToMe(selectedTask) && selectedTask.status === "todo" && (
                  <>
                    <button
                      type="button"
                      disabled={mutations.updateTaskStatus.isPending}
                      onClick={() =>
                        mutations.updateTaskStatus.mutate({
                          taskId: selectedTask.id,
                          status: "in_progress",
                          note: "Accepted assigned task",
                        })
                      }
                      className="px-3.5 py-1.5 rounded-lg bg-black hover:bg-[#1A1A1A] text-white text-xs font-semibold cursor-pointer shadow-xs"
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      disabled={mutations.updateTaskStatus.isPending}
                      onClick={() => {
                        setRejectingTask(selectedTask);
                        setRejectReason("");
                      }}
                      className="px-3.5 py-1.5 rounded-lg border border-[#E6E6E6] bg-white hover:bg-red-50 hover:text-[#FF1493] hover:border-red-200 text-xs font-semibold text-[#4D4D4D] cursor-pointer"
                    >
                      Reject
                    </button>
                  </>
                )}

                {isAssignedToMe(selectedTask) && selectedTask.status === "in_progress" && (
                    <>
                      <button
                        type="button"
                        disabled={mutations.updateTaskStatus.isPending}
                        onClick={() => {
                          mutations.updateTaskStatus.mutate({
                            taskId: selectedTask.id,
                            status: "done",
                          });
                          setLogTimePromptTask(selectedTask);
                          setLogTimeMinutes(String(selectedTask.estimated_minutes || 60));
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-black hover:bg-[#1A1A1A] text-white text-xs font-semibold cursor-pointer shadow-xs"
                      >
                        {selectedTask.recurrence_id ? "Complete this occurrence" : "Complete task"}
                      </button>
                    </>
                  )}
                {isAssignedToMe(selectedTask) && selectedTask.status === "in_progress" && (
                    blockingTaskId === selectedTask.id ? (
                      <div className="w-full mt-2 p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
                        <label className="text-xs font-bold text-amber-900 block">
                          Reason for blocking (Optional)
                        </label>
                        <input
                          type="text"
                          value={blockingReason}
                          onChange={(e) => setBlockingReason(e.target.value)}
                          placeholder="e.g. Waiting on API credentials, customer sign-off..."
                          className="w-full px-3 py-1.5 text-xs bg-white border border-amber-300 rounded focus:outline-none"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setBlockingTaskId(null);
                              setBlockingReason("");
                            }}
                            className="px-2.5 py-1 text-xs text-amber-800 hover:text-black cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await mutations.updateTaskStatus.mutateAsync({
                                taskId: selectedTask.id,
                                status: "blocked",
                                note: blockingReason.trim() || undefined,
                              });
                              if (blockingReason.trim()) {
                                await mutations.addComment.mutateAsync({
                                  taskId: selectedTask.id,
                                  body: `Blocked: ${blockingReason.trim()}`,
                                });
                              }
                              setBlockingTaskId(null);
                              setBlockingReason("");
                            }}
                            className="px-3 py-1 text-xs font-bold bg-amber-800 text-white rounded hover:bg-amber-900 cursor-pointer"
                          >
                            Confirm Blocked
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setBlockingTaskId(selectedTask.id)}
                        className="px-3 py-1.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold cursor-pointer hover:bg-amber-100"
                      >
                        Mark Blocked
                      </button>
                    )
                )}
                {/* 3. Blocked State Next Actions */}
                {selectedTask.status === "blocked" && (isAssignedToMe(selectedTask) || canManageProjects) && (
                  <button
                    type="button"
                    disabled={mutations.updateTaskStatus.isPending}
                    onClick={() =>
                      mutations.updateTaskStatus.mutate({
                        taskId: selectedTask.id,
                        status: "in_progress",
                        note: "Resumed progress from blocked status",
                      })
                    }
                    className="px-4 py-1.5 rounded-lg bg-black hover:bg-[#1A1A1A] text-white text-xs font-semibold cursor-pointer shadow-xs inline-flex items-center gap-1.5"
                  >
                    <Play className="w-3 h-3 fill-white" />
                    <span>Resume progress</span>
                  </button>
                )}
                {/* 4. Done / Cancelled State: Reopen */}
                {canReopenTask(selectedTask) && (
                  <button
                    type="button"
                    disabled={mutations.updateTaskStatus.isPending}
                    onClick={() =>
                      mutations.updateTaskStatus.mutate({
                        taskId: selectedTask.id,
                        status: "in_progress",
                        note: "Reopened task",
                      })
                    }
                    className="px-3.5 py-1.5 rounded-lg bg-white border border-[#E6E6E6] hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer shadow-xs inline-flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reopen task</span>
                  </button>
                )}
              </div>

              {/* Assignee Control */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3.5 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6]">
                <div className="flex flex-col gap-1 text-xs">
                  <div className="flex items-center gap-2">
                    <UserCheck className="w-4 h-4 text-black" />
                    <span className="font-semibold text-[#808080]">Assignee:</span>
                    <span className="font-bold text-black">
                      {formatPerson(selectedTask.assignee_id)}
                    </span>
                  </div>
                  {selectedTask.assignee_id && selectedTask.creator_id === selectedTask.assignee_id && (
                    <span className="text-[10px] font-semibold text-black ml-6">
                      • Self-Assigned
                    </span>
                  )}
                  {selectedTask.assignee_id &&
                    selectedTask.creator_id &&
                    selectedTask.creator_id !== selectedTask.assignee_id && (
                      <span className="text-[10px] text-[#808080] ml-6">
                        • Assigned by {formatPerson(selectedTask.creator_id)}
                      </span>
                    )}
                </div>

                {canReassignTask(selectedTask) ? (
                  <select
                    aria-label="Reassign task"
                    value={
                      selectedTask.assignee_id && isAssignedToMe(selectedTask)
                        ? assignableEmployees.find((e) => isCurrentUserEmployee(e))?.id ||
                          selectedTask.assignee_id
                        : selectedTask.assignee_id || ""
                    }
                    onChange={(e) =>
                      mutations.assignTask.mutate({
                        taskId: selectedTask.id,
                        assigneeId: e.target.value || null,
                      })
                    }
                    className="px-3 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black"
                  >
                    <option value="">Unassigned</option>
                    {assignableEmployees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {formatAssigneeOptionLabel(emp)}
                      </option>
                    ))}
                  </select>
                ) : (
                  isRegularEmployee &&
                  !selectedTask.assignee_id &&
                  selectedTask.status !== "done" &&
                  selectedTask.status !== "cancelled" &&
                  userId && (
                    <button
                      type="button"
                      disabled={mutations.assignTask.isPending}
                      onClick={() =>
                        mutations.assignTask.mutate({
                          taskId: selectedTask.id,
                          assigneeId: userId,
                        })
                      }
                      className="px-3 py-1.5 rounded-lg bg-black hover:bg-[#1A1A1A] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Assign to me
                    </button>
                  )
                )}
              </div>

              {/* Linked KPI Goal (Phase 5) */}
              {FEATURES.KPI && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3.5 rounded-xl bg-[#F5F5F5] border border-[#E6E6E6]">
                  <div className="flex items-center gap-2 text-xs">
                    <Target className="w-4 h-4 text-black" />
                    <span className="font-semibold text-[#808080]">Linked goal:</span>
                    <span className="font-bold text-black truncate max-w-[180px]">
                      {drawerGoals.find((g) => g.id === selectedTask.goal_id)?.title || (selectedTask.goal_id ? "Active goal" : "None")}
                    </span>
                  </div>

                  <select
                    aria-label="Link task to KPI goal"
                    value={selectedTask.goal_id || ""}
                    onChange={(e) =>
                      mutations.linkTaskGoal.mutate({
                        taskId: selectedTask.id,
                        goalId: e.target.value || null,
                      })
                    }
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs font-semibold text-black max-w-[220px]"
                  >
                    <option value="">No goal linked</option>
                    {drawerGoals.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex items-center justify-end pt-1">
                <button
                  type="button"
                  disabled={mutations.deleteTask.isPending}
                  onClick={() => {
                    if (!requireAdminDelete()) return;
                    setTaskToDelete(selectedTask);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-[#FF1493] border border-red-200 text-xs font-semibold cursor-pointer disabled:opacity-50 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Task</span>
                </button>
              </div>
            </div>

            {/* Cancellation Option */}
            {canCancelTask(selectedTask) && (
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="text"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Optional cancellation reason..."
                  className="flex-1 px-3 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black"
                />
                <button
                  type="button"
                  disabled={mutations.updateTaskStatus.isPending}
                  onClick={async () => {
                    await mutations.updateTaskStatus.mutateAsync({
                      taskId: selectedTask.id,
                      status: "cancelled",
                      note: cancelReason.trim() || undefined,
                    });
                    setCancelReason("");
                  }}
                  className="px-3 py-1.5 rounded-lg bg-red-50 text-[#FF1493] border border-red-200 text-xs font-bold cursor-pointer"
                >
                  Cancel Task
                </button>
              </div>
            )}

            {/* Subtasks Section */}
            {parentSubtasks.length > 0 && (
              <section className="space-y-2 pt-2 border-t border-[#E6E6E6]">
                <h3 className="text-xs font-bold uppercase tracking-wider text-black flex items-center gap-1.5">
                  <CheckSquare className="w-4 h-4 text-black" />
                  <span>Sub-Tasks ({parentSubtasks.filter((s) => s.status === "done").length}/{parentSubtasks.length} Completed)</span>
                </h3>
                <div className="space-y-1.5">
                  {parentSubtasks.map((st) => (
                    <div
                      key={st.id}
                      className="flex items-center justify-between p-2.5 rounded-lg bg-[#F5F5F5] border border-[#E6E6E6] text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <button
                          type="button"
                          onClick={() => {
                            const next = st.status === "done" ? "todo" : "done";
                            mutations.updateTaskStatus.mutate({ taskId: st.id, status: next });
                          }}
                          className={cn(
                            "w-4 h-4 rounded border flex items-center justify-center shrink-0 cursor-pointer",
                            st.status === "done" ? "bg-[#B7FF00] border-black text-black" : "border-[#808080] bg-white"
                          )}
                        >
                          {st.status === "done" && "✓"}
                        </button>
                        <span className={cn("truncate font-medium text-black", st.status === "done" && "line-through text-[#808080]")}>
                          {st.title}
                        </span>
                      </div>
                      <StatusPill status={st.status} />
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Manual Time Logs */}
            <section className="space-y-3 pt-2 border-t border-[#E6E6E6]">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-black flex items-center gap-1.5">
                  <Timer className="w-4 h-4 text-black" />
                  <span>Time Logs</span>
                </h3>
                <span className="text-[11px] font-mono text-[#808080]">
                  {totalLoggedMinutes}m logged
                  {selectedTask.estimated_minutes != null
                    ? ` / ${formatEstimatedDuration(selectedTask.estimated_minutes)} est`
                    : ""}
                </span>
              </div>

              {selectedTask.status !== "cancelled" && (
                <form
                  onSubmit={handleLogTime}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
                >
                  <div className="sm:col-span-4">
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-[#666] mb-1">
                      Work Date
                    </label>
                    <input
                      type="date"
                      aria-label="Time log work date"
                      value={timeDate}
                      onChange={(e) => setTimeDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-[#666] mb-1">
                      Duration (mins)
                    </label>
                    <div className="flex items-center gap-1 rounded-lg bg-white border border-[#E6E6E6] px-2.5 py-1.5">
                      <input
                        type="number"
                        min={1}
                        max={1440}
                        aria-label="Time log minutes"
                        placeholder="30"
                        value={timeMinutes}
                        onChange={(e) => setTimeMinutes(e.target.value)}
                        className="w-full bg-transparent text-xs text-black focus:outline-none"
                      />
                      <span className="text-[11px] text-[#808080] shrink-0">mins</span>
                    </div>
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-[#666] mb-1">
                      Work Note
                    </label>
                    <input
                      type="text"
                      aria-label="Time log note"
                      value={timeNote}
                      onChange={(e) => setTimeNote(e.target.value)}
                      placeholder="What did you work on?"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={mutations.logTime.isPending}
                    className="sm:col-span-2 px-3 py-1.5 rounded-lg bg-black hover:bg-[#1A1A1A] text-white text-xs font-semibold cursor-pointer shadow-xs h-[32px]"
                  >
                    Log
                  </button>
                </form>
              )}

              <div className="space-y-1.5">
                {(detailsQuery.data?.timeLogs || []).length > 0 ? (
                  detailsQuery.data!.timeLogs.map((log) => (
                    <div
                      key={log.id}
                      className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#F5F5F5] border border-[#E6E6E6] text-xs"
                    >
                      <div>
                        <span className="font-bold text-black">
                          {formatPerson(log.employee_id)}
                        </span>
                        <span className="text-[#808080] ml-2 font-mono">
                          {log.work_date}
                        </span>
                        {log.note && (
                          <p className="text-[11px] text-[#4D4D4D] mt-0.5">
                            {log.note}
                          </p>
                        )}
                      </div>
                      <span className="font-mono font-bold text-black">
                        {log.minutes}m
                      </span>
                    </div>
                  ))
                ) : (
                  <p className="text-[11px] text-[#808080]">No time logs recorded yet.</p>
                )}
              </div>
            </section>

            {/* Attachments Section */}
            <section className="space-y-3 pt-2 border-t border-[#E6E6E6]">
              <h3 className="text-xs font-bold uppercase tracking-wider text-black flex items-center gap-1.5">
                <Paperclip className="w-4 h-4 text-black" />
                <span>Attachments</span>
              </h3>
              {loadingDrawerAttachments && (
                <p className="text-[11px] text-[#808080]">Loading attachments...</p>
              )}
              {drawerAttachmentsMigrationPending && (
                <p className="text-[11px] text-amber-700">
                  Attachment metadata table migration pending; files are still stored in Storage.
                </p>
              )}
              <AttachmentDropzone
                label=""
                helperText="Drop or select PDF, JPG, or PNG files (max 10 MB)."
                uploading={uploadingDrawerAttachment}
                existingAttachments={drawerAttachments}
                onFileSelect={async (picked) => {
                  if (!picked || !selectedTask) return;
                  setUploadingDrawerAttachment(true);
                  try {
                    const fd = new FormData();
                    fd.append("file", picked);
                    fd.append("entityType", "task_attachment");
                    fd.append("entityId", selectedTask.id);
                    const res = await fetch("/api/attachments", {
                      method: "POST",
                      body: fd,
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) throw new Error(data.error || "Failed to upload attachment.");
                    if (data.migrationPending) {
                      setDrawerAttachmentsMigrationPending(true);
                    }
                    setDrawerAttachments((prev) => [
                      {
                        id: data.attachment?.id || `${Date.now()}-${picked.name}`,
                        file_name: data.attachment?.file_name || picked.name,
                        file_size: picked.size,
                        file_url: data.signedUrl || data.attachment?.file_url || null,
                        verification_status: data.verificationStatus || "unverified",
                      },
                      ...prev,
                    ]);
                    toast.success("Task attachment uploaded.");
                  } catch (err: any) {
                    toast.error(err?.message || "Failed to upload task attachment.");
                  } finally {
                    setUploadingDrawerAttachment(false);
                  }
                }}
              />
            </section>

            {/* Comments Thread */}
            <section className="space-y-3 pt-2 border-t border-[#E6E6E6]">
              <h3 className="text-xs font-bold uppercase tracking-wider text-black flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4 text-black" />
                <span>Discussion & Activity</span>
              </h3>

              <div className="space-y-2">
                {(detailsQuery.data?.comments || []).map((comment) => (
                  <div
                    key={comment.id}
                    className="p-3 rounded-lg bg-[#F5F5F5] border border-[#E6E6E6] text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-black">
                        {formatPerson(comment.author_id)}
                      </span>
                      <span className="text-[10px] text-[#808080]">
                        {new Date(comment.created_at).toLocaleString([], {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                    <p className="text-[#4D4D4D] leading-relaxed">{comment.body}</p>
                  </div>
                ))}

                {(detailsQuery.data?.comments || []).length === 0 && (
                  <p className="text-[11px] text-[#808080]">No comments yet.</p>
                )}
              </div>

              {selectedTask.status !== "cancelled" && (
                <form onSubmit={handleAddComment} className="flex gap-2">
                  <input
                    type="text"
                    value={commentBody}
                    onChange={(e) => setCommentBody(e.target.value)}
                    placeholder="Leave an update or blocker note..."
                    className="flex-1 px-3 py-2 rounded-lg bg-white border border-[#E6E6E6] text-xs text-black"
                  />
                  <button
                    type="submit"
                    disabled={mutations.addComment.isPending || !commentBody.trim()}
                    className="px-3.5 py-2 rounded-lg bg-black hover:bg-[#1A1A1A] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </form>
              )}
            </section>
          </aside>
        </div>
      )}

      {/* Bulk Delete Confirmation Modal (Admin only) */}
      {effectiveCanDelete && bulkDeleteConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isBulkUpdating) {
              setBulkDeleteConfirmOpen(false);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="bulk-delete-title"
            className="w-full max-w-md bg-white rounded-2xl border border-[#E6E6E6] shadow-xl p-6 space-y-4 animate-in fade-in duration-150"
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-full bg-red-50 border border-red-200 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4 text-[#FF1493]" />
              </div>
              <div className="space-y-1">
                <h2 id="bulk-delete-title" className="text-sm font-bold text-black">
                  Delete {selectedTaskIds.size} selected{" "}
                  {selectedTaskIds.size === 1 ? "task" : "tasks"}? This cannot be undone.
                </h2>
                <p className="text-xs text-[#4D4D4D] leading-relaxed">
                  Selected tasks and their board entries will be permanently removed.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isBulkUpdating}
                onClick={() => setBulkDeleteConfirmOpen(false)}
                className="px-3.5 py-1.5 rounded-lg border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isBulkUpdating}
                onClick={handleBulkDelete}
                className="px-3.5 py-1.5 rounded-lg bg-[#FF1493] hover:bg-[#E01182] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {isBulkUpdating ? "Deleting..." : "Delete Tasks"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single Task Delete Confirmation Modal (Admin only) */}
      {effectiveCanDelete && taskToDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget && !mutations.deleteTask.isPending) {
              setTaskToDelete(null);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-single-task-title"
            className="w-full max-w-md bg-white rounded-2xl border border-[#E6E6E6] shadow-xl p-6 space-y-4 animate-in fade-in duration-150"
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-full bg-red-50 border border-red-200 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4 text-[#FF1493]" />
              </div>
              <div className="space-y-1">
                <h2 id="delete-single-task-title" className="text-sm font-bold text-black">
                  Delete task &apos;{taskToDelete.title}&apos;?
                </h2>
                <p className="text-xs text-[#4D4D4D] leading-relaxed">
                  This task will be permanently removed. This cannot be undone.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={mutations.deleteTask.isPending}
                onClick={() => setTaskToDelete(null)}
                className="px-3.5 py-1.5 rounded-lg border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={mutations.deleteTask.isPending}
                onClick={async () => {
                  const deletingTaskId = taskToDelete.id;
                  try {
                    await mutations.deleteTask.mutateAsync({ taskId: deletingTaskId });
                    if (selectedTaskId === deletingTaskId) {
                      setSelectedTaskId(null);
                    }
                    setTaskToDelete(null);
                  } catch {
                    // Error toast handled by deleteTask mutation
                  }
                }}
                className="px-3.5 py-1.5 rounded-lg bg-[#FF1493] hover:bg-[#E01182] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {mutations.deleteTask.isPending ? "Deleting..." : "Delete Task"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Project Confirmation Modal (Admin only) */}
      {effectiveCanDelete && projectToDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget && !mutations.deleteProject.isPending) {
              setProjectToDelete(null);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-project-title"
            className="w-full max-w-md bg-white rounded-2xl border border-[#E6E6E6] shadow-xl p-6 space-y-4 animate-in fade-in duration-150"
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-full bg-red-50 border border-red-200 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4 text-[#FF1493]" />
              </div>
              <div className="space-y-1">
                <h2 id="delete-project-title" className="text-sm font-bold text-black">
                  Are you sure?
                </h2>
                <p className="text-xs text-[#4D4D4D] leading-relaxed">
                  {(() => {
                    const projectTaskCount = tasks.filter(
                      (t) => t.project_id === projectToDelete.id
                    ).length;
                    return (
                      <>
                        Are you sure? Deleting &apos;{projectToDelete.name}&apos; will also permanently delete all{" "}
                        {projectTaskCount} {projectTaskCount === 1 ? "task" : "tasks"} inside it. This action cannot be undone.
                      </>
                    );
                  })()}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={mutations.deleteProject.isPending}
                onClick={() => setProjectToDelete(null)}
                className="px-3.5 py-1.5 rounded-lg border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={mutations.deleteProject.isPending}
                onClick={async () => {
                  const deletingId = projectToDelete.id;
                  const deletedTaskIds = new Set(
                    tasks
                      .filter((t) => t.project_id === deletingId)
                      .map((t) => t.id)
                  );
                  try {
                    await mutations.deleteProject.mutateAsync(deletingId);
                    if (projectFilter === deletingId) {
                      setProjectFilter("all");
                    }
                    if (newProjectId === deletingId) {
                      setNewProjectId("");
                    }
                    if (selectedTaskId && deletedTaskIds.has(selectedTaskId)) {
                      setSelectedTaskId(null);
                    }
                    if (deletedTaskIds.size > 0) {
                      setSelectedTaskIds((prev) => {
                        const next = new Set(prev);
                        deletedTaskIds.forEach((tid) => next.delete(tid));
                        return next;
                      });
                    }
                    setProjectToDelete(null);
                  } catch {
                    // Error toast handled by deleteProject mutation
                  }
                }}
                className="px-3.5 py-1.5 rounded-lg bg-[#FF1493] hover:bg-[#E01182] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {mutations.deleteProject.isPending ? "Deleting..." : "Delete Project"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reject Assigned Task Confirmation Modal */}
      {rejectingTask && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget && !mutations.updateTaskStatus.isPending) {
              setRejectingTask(null);
              setRejectReason("");
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="reject-task-title"
            className="w-full max-w-md bg-white rounded-2xl border border-[#E6E6E6] shadow-xl p-6 space-y-4 animate-in fade-in duration-150"
          >
            <div className="space-y-1">
              <h2 id="reject-task-title" className="text-sm font-bold text-black">
                Reject &apos;{rejectingTask.title}&apos;?
              </h2>
              <p className="text-xs text-[#4D4D4D] leading-relaxed">
                This will move the task to Cancelled. You can optionally include a brief reason for your manager.
              </p>
            </div>

            <input
              type="text"
              aria-label="Rejection reason"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Reason for rejecting (optional)..."
              className="w-full px-3 py-2 rounded-lg border border-[#E6E6E6] text-xs text-black focus:outline-none focus:border-black"
            />

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={mutations.updateTaskStatus.isPending}
                onClick={() => {
                  setRejectingTask(null);
                  setRejectReason("");
                }}
                className="px-3.5 py-1.5 rounded-lg border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-xs font-semibold text-black cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={mutations.updateTaskStatus.isPending}
                onClick={async () => {
                  await mutations.updateTaskStatus.mutateAsync({
                    taskId: rejectingTask.id,
                    status: "cancelled",
                    note: rejectReason.trim() || "Rejected assigned task",
                  });
                  setRejectingTask(null);
                  setRejectReason("");
                }}
                className="px-3.5 py-1.5 rounded-lg bg-[#FF1493] hover:bg-[#E01182] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {mutations.updateTaskStatus.isPending ? "Rejecting..." : "Confirm Reject"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function TasksPage() {
  return (
    <AppShell>
      <TasksWorkspaceContent />
    </AppShell>
  );
}
