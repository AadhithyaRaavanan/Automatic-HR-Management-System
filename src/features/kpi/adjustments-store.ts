import "server-only";

import { randomUUID } from "crypto";
import { getKpiErrorText, insertKpiAuditRow } from "@/features/kpi/goals-store";

export const KPI_ADJUSTMENTS_AUDIT_TABLE = "kpi_adjustments";
const KPI_ADJUSTMENT_SAVED_ACTION = "KPI_ADJUSTMENT_SAVED";

export interface KpiAdjustmentRecord {
  id: string;
  organization_id?: string | null;
  employee_id: string;
  metric: string;
  period_start: string;
  period_end: string;
  override_value: number;
  reason: string;
  created_by: string;
  created_at: string;
}

function normalizeAdjustmentRecord(
  raw: unknown,
  fallbackId?: string,
  fallbackCreatedAt?: string
): KpiAdjustmentRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  if (
    typeof data.employee_id !== "string" ||
    typeof data.metric !== "string" ||
    data.override_value === undefined ||
    data.override_value === null ||
    typeof data.reason !== "string"
  ) {
    return null;
  }

  const numericValue = Number(data.override_value);
  if (Number.isNaN(numericValue)) return null;

  const createdAt =
    typeof data.created_at === "string"
      ? data.created_at
      : typeof fallbackCreatedAt === "string"
        ? fallbackCreatedAt
        : new Date().toISOString();

  return {
    id: typeof data.id === "string" ? data.id : fallbackId || randomUUID(),
    ...(typeof data.organization_id === "string" ? { organization_id: data.organization_id } : {}),
    employee_id: data.employee_id,
    metric: data.metric,
    period_start: typeof data.period_start === "string" ? data.period_start : "",
    period_end: typeof data.period_end === "string" ? data.period_end : "",
    override_value: numericValue,
    reason: data.reason,
    created_by: typeof data.created_by === "string" ? data.created_by : "",
    created_at: createdAt,
  };
}

/**
 * Persists a KPI score override in audit_logs when public.kpi_adjustments is absent.
 */
export async function saveFallbackAdjustmentToAuditLogs(
  admin: any,
  params: {
    organizationId?: string | null;
    employeeId: string;
    metric: string;
    periodStart: string;
    periodEnd: string;
    overrideValue: number;
    reason: string;
    createdBy: string;
  }
): Promise<{ adjustment: KpiAdjustmentRecord | null; error: string | null }> {
  const now = new Date().toISOString();
  const id = randomUUID();
  const record: KpiAdjustmentRecord = {
    id,
    ...(params.organizationId ? { organization_id: params.organizationId } : {}),
    employee_id: params.employeeId,
    metric: params.metric,
    period_start: params.periodStart,
    period_end: params.periodEnd,
    override_value: Number(params.overrideValue),
    reason: params.reason,
    created_by: params.createdBy,
    created_at: now,
  };

  const { error } = await insertKpiAuditRow(admin, {
    tableName: KPI_ADJUSTMENTS_AUDIT_TABLE,
    action: KPI_ADJUSTMENT_SAVED_ACTION,
    recordId: id,
    actorId: params.createdBy,
    organizationId: params.organizationId,
    newData: record,
    createdAt: now,
  });

  return error ? { adjustment: null, error } : { adjustment: record, error: null };
}

/**
 * Reads fallback KPI adjustments from audit_logs ordered chronologically (newest last).
 */
export async function listFallbackAdjustmentsFromAuditLogs(
  admin: any,
  filters: {
    organizationId?: string | null;
    employeeId: string;
    from: string;
    to: string;
    metric?: string;
  }
): Promise<{ adjustments: KpiAdjustmentRecord[]; error: string | null }> {
  const { data, error } = await admin
    .from("audit_logs")
    .select("record_id, new_data, created_at")
    .eq("table_name", KPI_ADJUSTMENTS_AUDIT_TABLE)
    .eq("action", KPI_ADJUSTMENT_SAVED_ACTION)
    .order("created_at", { ascending: true });

  if (error) {
    return { adjustments: [], error: getKpiErrorText(error).message || "Failed to load fallback KPI adjustments" };
  }

  const records: KpiAdjustmentRecord[] = [];
  for (const row of Array.isArray(data) ? data : []) {
    const parsed = normalizeAdjustmentRecord(row?.new_data, row?.record_id, row?.created_at);
    if (!parsed) continue;
    const rowOrgId = (row as any)?.organization_id ?? parsed.organization_id;
    if (filters.organizationId && rowOrgId && rowOrgId !== filters.organizationId) {
      continue;
    }
    if (parsed.employee_id !== filters.employeeId) continue;
    if (filters.metric && parsed.metric !== filters.metric) continue;
    if (parsed.period_start && parsed.period_end) {
      if (parsed.period_start > filters.to || parsed.period_end < filters.from) {
        continue;
      }
    }
    records.push(parsed);
  }

  records.sort((a, b) => a.created_at.localeCompare(b.created_at));
  return { adjustments: records, error: null };
}
