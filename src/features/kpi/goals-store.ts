import "server-only";

import { randomUUID } from "crypto";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";

export const KPI_GOALS_AUDIT_TABLE = "kpi_goals";
const KPI_GOAL_CREATED_ACTION = "KPI_GOAL_CREATED";
const KPI_GOAL_UPDATED_ACTION = "KPI_GOAL_UPDATED";
const KPI_GOAL_ACTIONS = [KPI_GOAL_CREATED_ACTION, KPI_GOAL_UPDATED_ACTION];

export interface KpiGoalRecord {
  id: string;
  employee_id: string;
  set_by: string;
  period_start: string;
  period_end: string;
  title: string;
  status: string;
  note: string | null;
  created_at?: string;
  updated_at: string;
}

/**
 * Resolves the server-side Supabase admin client cleanly across runtime and test mocks.
 */
export function resolveKpiAdminClient(): any {
  return (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
}

export function getKpiErrorText(error: unknown): { code: string; message: string } {
  const err = error as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown } | null;
  const code = typeof err?.code === "string" ? err.code : "";
  const message = [err?.message, err?.details, err?.hint]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
  return { code, message };
}

export function isKpiMissingTableError(error: unknown): boolean {
  const { code, message } = getKpiErrorText(error);
  return (
    code === "PGRST205" ||
    code === "42P01" ||
    /could not find the table|relation .* does not exist|schema cache/i.test(message)
  );
}

export function isKpiMissingColumnError(error: unknown, columnName?: string): boolean {
  const { code, message } = getKpiErrorText(error);
  const matchesGeneric =
    code === "PGRST204" ||
    code === "42703" ||
    /could not find the .* column|column .* does not exist/i.test(message);
  if (!matchesGeneric) return false;
  return columnName ? message.toLowerCase().includes(columnName.toLowerCase()) : true;
}

function normalizeGoalRecord(
  raw: unknown,
  fallbackId?: string,
  fallbackCreatedAt?: string
): KpiGoalRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  if (typeof data.employee_id !== "string" || typeof data.title !== "string") {
    return null;
  }
  const createdAt =
    typeof data.created_at === "string"
      ? data.created_at
      : typeof fallbackCreatedAt === "string"
        ? fallbackCreatedAt
        : new Date().toISOString();
  return {
    id: typeof data.id === "string" ? data.id : fallbackId || randomUUID(),
    employee_id: data.employee_id,
    set_by: typeof data.set_by === "string" ? data.set_by : data.employee_id,
    period_start: typeof data.period_start === "string" ? data.period_start : "",
    period_end: typeof data.period_end === "string" ? data.period_end : "",
    title: data.title,
    status: typeof data.status === "string" ? data.status : "not_started",
    note: typeof data.note === "string" ? data.note : null,
    created_at: createdAt,
    updated_at: typeof data.updated_at === "string" ? data.updated_at : createdAt,
  };
}

function replayGoalAuditRows(rows: any[]): KpiGoalRecord[] {
  const goalMap = new Map<string, KpiGoalRecord>();

  for (const row of rows) {
    const raw = row?.new_data;
    const recordId =
      (typeof row?.record_id === "string" && row.record_id) ||
      (typeof raw?.id === "string" ? raw.id : "");
    if (!recordId) continue;

    if (row.action === KPI_GOAL_CREATED_ACTION) {
      const normalized = normalizeGoalRecord(raw, recordId, row?.created_at);
      if (normalized) {
        goalMap.set(recordId, normalized);
      }
    } else if (row.action === KPI_GOAL_UPDATED_ACTION && raw && typeof raw === "object") {
      const prev = goalMap.get(recordId);
      const merged = normalizeGoalRecord(
        { ...(prev || {}), ...(raw as Record<string, unknown>), id: recordId },
        recordId,
        prev?.created_at || row?.created_at
      );
      if (merged) {
        goalMap.set(recordId, merged);
      }
    }
  }

  return Array.from(goalMap.values()).sort((a, b) =>
    (b.period_start || b.created_at || "").localeCompare(a.period_start || a.created_at || "")
  );
}

export async function insertKpiAuditRow(
  admin: any,
  params: {
    tableName: string;
    action: string;
    recordId: string;
    actorId: string;
    organizationId?: string | null;
    newData: unknown;
    createdAt?: string;
  }
): Promise<{ error: string | null }> {
  let payload: Record<string, unknown> = {
    actor_id: params.actorId,
    action: params.action,
    table_name: params.tableName,
    record_id: params.recordId,
    new_data: params.newData,
    created_at: params.createdAt || new Date().toISOString(),
  };

  if (params.organizationId) {
    payload.organization_id = params.organizationId;
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const { error } = await admin.from("audit_logs").insert(payload);
    if (!error) {
      return { error: null };
    }

    const { code, message } = getKpiErrorText(error);
    if (
      "organization_id" in payload &&
      (isKpiMissingColumnError(error, "organization_id") ||
        (code === "23503" && message.toLowerCase().includes("organization")))
    ) {
      const { organization_id: _omittedOrg, ...rest } = payload;
      payload = rest;
      continue;
    }
    if ("actor_id" in payload && isKpiMissingColumnError(error, "actor_id")) {
      const { actor_id: _omittedActor, ...rest } = payload;
      payload = rest;
      continue;
    }
    if ("created_at" in payload && isKpiMissingColumnError(error, "created_at")) {
      const { created_at: _omittedCreated, ...rest } = payload;
      payload = rest;
      continue;
    }

    return { error: message || `Failed to write fallback ${params.tableName} record` };
  }

  return { error: `Failed to write fallback ${params.tableName} record` };
}

async function insertAuditGoalRow(
  admin: any,
  params: {
    action: string;
    recordId: string;
    actorId: string;
    organizationId?: string | null;
    record: KpiGoalRecord;
  }
): Promise<{ error: string | null }> {
  return insertKpiAuditRow(admin, {
    tableName: KPI_GOALS_AUDIT_TABLE,
    action: params.action,
    recordId: params.recordId,
    actorId: params.actorId,
    organizationId: params.organizationId,
    newData: params.record,
    createdAt: params.record.updated_at,
  });
}

/**
 * Reads fallback KPI goals persisted in audit_logs when public.kpi_goals is unavailable.
 */
export async function listFallbackGoalsFromAuditLogs(
  admin: any,
  filters?: {
    employeeId?: string;
    employeeIds?: string[];
    goalId?: string;
    periodStart?: string;
    periodEnd?: string;
  }
): Promise<{ goals: KpiGoalRecord[]; error: string | null }> {
  let query = admin
    .from("audit_logs")
    .select("record_id, action, new_data, created_at")
    .eq("table_name", KPI_GOALS_AUDIT_TABLE)
    .in("action", KPI_GOAL_ACTIONS)
    .order("created_at", { ascending: true });

  if (filters?.goalId) {
    query = query.eq("record_id", filters.goalId);
  }

  const { data, error } = await query;
  if (error) {
    return { goals: [], error: getKpiErrorText(error).message || "Failed to load KPI goals" };
  }

  let goals = replayGoalAuditRows(Array.isArray(data) ? data : []);

  if (filters?.goalId) {
    goals = goals.filter((g) => g.id === filters.goalId);
  }
  if (filters?.employeeId) {
    goals = goals.filter((g) => g.employee_id === filters.employeeId);
  }
  if (filters?.employeeIds && filters.employeeIds.length > 0) {
    const idSet = new Set(filters.employeeIds);
    goals = goals.filter((g) => idSet.has(g.employee_id));
  }
  if (filters?.periodStart && filters?.periodEnd) {
    goals = goals.filter(
      (g) => g.period_start <= filters.periodEnd! && g.period_end >= filters.periodStart!
    );
  }

  return { goals, error: null };
}

export async function getFallbackGoalById(
  admin: any,
  goalId: string
): Promise<{ goal: KpiGoalRecord | null; error: string | null }> {
  const result = await listFallbackGoalsFromAuditLogs(admin, { goalId });
  return { goal: result.goals[0] ?? null, error: result.error };
}

export async function createFallbackGoalInAuditLogs(
  admin: any,
  params: {
    organizationId?: string | null;
    employeeId: string;
    setBy: string;
    periodStart: string;
    periodEnd: string;
    title: string;
    note: string | null;
  }
): Promise<{ goal: KpiGoalRecord | null; error: string | null }> {
  const now = new Date().toISOString();
  const id = randomUUID();
  const record: KpiGoalRecord = {
    id,
    employee_id: params.employeeId,
    set_by: params.setBy,
    period_start: params.periodStart,
    period_end: params.periodEnd,
    title: params.title,
    status: "not_started",
    note: params.note,
    created_at: now,
    updated_at: now,
  };

  const { error } = await insertAuditGoalRow(admin, {
    action: KPI_GOAL_CREATED_ACTION,
    recordId: id,
    actorId: params.setBy,
    organizationId: params.organizationId,
    record,
  });

  return error ? { goal: null, error } : { goal: record, error: null };
}

export async function updateFallbackGoalInAuditLogs(
  admin: any,
  params: {
    existing: KpiGoalRecord;
    actorId: string;
    organizationId?: string | null;
    status?: string;
    note?: string | null;
  }
): Promise<{ goal: KpiGoalRecord | null; error: string | null }> {
  const now = new Date().toISOString();
  const updated: KpiGoalRecord = {
    ...params.existing,
    ...(params.status ? { status: params.status } : {}),
    ...(params.note !== undefined ? { note: params.note } : {}),
    updated_at: now,
  };

  const { error } = await insertAuditGoalRow(admin, {
    action: KPI_GOAL_UPDATED_ACTION,
    recordId: params.existing.id,
    actorId: params.actorId,
    organizationId: params.organizationId,
    record: updated,
  });

  return error ? { goal: null, error } : { goal: updated, error: null };
}
