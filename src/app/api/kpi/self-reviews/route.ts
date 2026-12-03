// ============================================================================
// /api/kpi/self-reviews: Self-Review Reflections for Evaluation Periods
// ============================================================================

import { NextRequest, NextResponse } from "next/server";
import {
  canViewSelfReviewOfTarget,
  getKpiCallerContext,
  verifyEmployeeAccess,
} from "@/features/kpi/auth-helper";
import { getAdminClient, getSupabaseAdminConfigError, supabaseAdmin } from "@/lib/supabase/admin";
import { notify } from "@/features/notifications/notify";
import { getManagersOf } from "@/features/notifications/recipients";

const SELF_REVIEW_AUDIT_TABLE = "kpi_self_reviews";
const SELF_REVIEW_AUDIT_ACTION = "KPI_SELF_REVIEW_SAVED";

interface SelfReviewRecord {
  id: string;
  organization_id?: string | null;
  employee_id: string;
  period_type: string;
  period_start: string;
  period_end: string;
  reflection: string;
  created_at: string;
  updated_at: string;
}

function resolveAdminClient(): any {
  return (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
}

function getErrorText(error: unknown): { code: string; message: string } {
  const err = error as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown } | null;
  const code = typeof err?.code === "string" ? err.code : "";
  const message = [err?.message, err?.details, err?.hint]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ");
  return { code, message };
}

function isMissingTableError(error: unknown): boolean {
  const { code, message } = getErrorText(error);
  return (
    code === "PGRST205" ||
    code === "42P01" ||
    /could not find the table|relation .* does not exist|schema cache/i.test(message)
  );
}

function isMissingColumnError(error: unknown, columnName?: string): boolean {
  const { code, message } = getErrorText(error);
  const matchesGeneric =
    code === "PGRST204" ||
    code === "42703" ||
    /could not find the .* column|column .* does not exist/i.test(message);
  if (!matchesGeneric) return false;
  return columnName ? message.toLowerCase().includes(columnName.toLowerCase()) : true;
}

function isMissingConstraintError(error: unknown): boolean {
  const { code, message } = getErrorText(error);
  return (
    code === "42P10" ||
    /no unique or exclusion constraint matching the on conflict specification/i.test(message)
  );
}

function normalizeFallbackReview(raw: unknown, fallbackRowId?: string, fallbackCreatedAt?: string): SelfReviewRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  if (typeof data.employee_id !== "string" || typeof data.reflection !== "string") {
    return null;
  }
  const createdAt =
    typeof data.created_at === "string"
      ? data.created_at
      : typeof fallbackCreatedAt === "string"
        ? fallbackCreatedAt
        : new Date().toISOString();
  return {
    id: typeof data.id === "string" ? data.id : fallbackRowId || `sr-${data.employee_id}`,
    organization_id: typeof data.organization_id === "string" ? data.organization_id : null,
    employee_id: data.employee_id,
    period_type: typeof data.period_type === "string" ? data.period_type : "monthly",
    period_start: typeof data.period_start === "string" ? data.period_start : "",
    period_end: typeof data.period_end === "string" ? data.period_end : "",
    reflection: data.reflection,
    created_at: createdAt,
    updated_at: typeof data.updated_at === "string" ? data.updated_at : createdAt,
  };
}

async function readFallbackSelfReviewFromAuditLogs(
  admin: any,
  params: {
    employeeId: string;
    periodStart?: string | null;
    periodEnd?: string | null;
    periodType?: string | null;
  }
): Promise<{ review: SelfReviewRecord | null; error: string | null }> {
  const { data, error } = await admin
    .from("audit_logs")
    .select("id, record_id, new_data, created_at")
    .eq("table_name", SELF_REVIEW_AUDIT_TABLE)
    .eq("action", SELF_REVIEW_AUDIT_ACTION)
    .eq("record_id", params.employeeId)
    .order("created_at", { ascending: false })
    .limit(100);

  if (error) {
    return { review: null, error: getErrorText(error).message || "Failed to read fallback self-review storage" };
  }

  const rows = Array.isArray(data) ? data : [];
  const matches: SelfReviewRecord[] = [];
  for (const row of rows) {
    const parsed = normalizeFallbackReview(row?.new_data, row?.id, row?.created_at);
    if (!parsed) continue;
    if (parsed.employee_id !== params.employeeId) continue;
    if (params.periodStart && params.periodEnd) {
      if (parsed.period_start !== params.periodStart || parsed.period_end !== params.periodEnd) {
        continue;
      }
      if (params.periodType && parsed.period_type && parsed.period_type !== params.periodType) {
        continue;
      }
    }
    matches.push(parsed);
  }

  matches.sort((a, b) => (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at));
  return { review: matches[0] ?? null, error: null };
}

async function saveFallbackSelfReviewToAuditLogs(
  admin: any,
  params: {
    organizationId?: string | null;
    employeeId: string;
    periodType: string;
    periodStart: string;
    periodEnd: string;
    reflection: string;
  }
): Promise<{ review: SelfReviewRecord | null; error: string | null }> {
  const now = new Date().toISOString();
  const existing = await readFallbackSelfReviewFromAuditLogs(admin, {
    employeeId: params.employeeId,
    periodStart: params.periodStart,
    periodEnd: params.periodEnd,
    periodType: params.periodType,
  });

  const record: SelfReviewRecord = {
    id:
      existing.review?.id ||
      `sr-${params.employeeId}-${params.periodType}-${params.periodStart}-${params.periodEnd}`,
    organization_id: params.organizationId || null,
    employee_id: params.employeeId,
    period_type: params.periodType,
    period_start: params.periodStart,
    period_end: params.periodEnd,
    reflection: params.reflection,
    created_at: existing.review?.created_at || now,
    updated_at: now,
  };

  let payload: Record<string, unknown> = {
    actor_id: params.employeeId,
    action: SELF_REVIEW_AUDIT_ACTION,
    table_name: SELF_REVIEW_AUDIT_TABLE,
    record_id: params.employeeId,
    new_data: record,
    created_at: now,
  };
  if (params.organizationId) {
    payload.organization_id = params.organizationId;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await admin
      .from("audit_logs")
      .insert(payload)
      .select("id, new_data, created_at")
      .single();

    if (!error) {
      return {
        review: normalizeFallbackReview(data?.new_data ?? record, data?.id, data?.created_at) ?? record,
        error: null,
      };
    }

    if ("organization_id" in payload && isMissingColumnError(error, "organization_id")) {
      const { organization_id: _omittedOrg, ...rest } = payload;
      payload = rest;
      continue;
    }
    if ("actor_id" in payload && isMissingColumnError(error, "actor_id")) {
      const { actor_id: _omittedActor, ...rest } = payload;
      payload = rest;
      continue;
    }
    if ("created_at" in payload && isMissingColumnError(error, "created_at")) {
      const { created_at: _omittedCreated, ...rest } = payload;
      payload = rest;
      continue;
    }

    return { review: null, error: getErrorText(error).message || "Failed to save fallback self-review" };
  }

  return { review: null, error: "Failed to save fallback self-review" };
}

async function checkHasManagerReview(
  admin: any,
  employeeId: string,
  periodStart: string | null,
  periodEnd: string | null
): Promise<boolean> {
  if (!periodStart || !periodEnd) return false;
  try {
    const { data: managerReview, error } = await admin
      .from("kpi_reviews")
      .select("id")
      .eq("employee_id", employeeId)
      .eq("period_start", periodStart)
      .eq("period_end", periodEnd)
      .limit(1)
      .maybeSingle();

    if (error) {
      if (!isMissingTableError(error)) {
        console.warn("KPI manager review lookup error:", getErrorText(error).message);
      }
      return false;
    }
    return Boolean(managerReview);
  } catch {
    return false;
  }
}

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const { caller, errorResponse } = await getKpiCallerContext(request);
  if (errorResponse) return errorResponse;
  if (!caller) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const employeeId = searchParams.get("employee_id") || caller.userId;
  const periodStart = searchParams.get("period_start") || searchParams.get("from");
  const periodEnd = searchParams.get("period_end") || searchParams.get("to");
  const periodType = searchParams.get("period_type") || "monthly";

  const isAllowed = await verifyEmployeeAccess(caller, employeeId);
  if (!isAllowed) {
    return NextResponse.json(
      { error: "Forbidden: You do not have access to view this employee's self-review" },
      { status: 403 }
    );
  }

  const canViewSelfReview = await canViewSelfReviewOfTarget(caller, employeeId);
  if (!canViewSelfReview) {
    const admin = resolveAdminClient();
    const hasManagerReview = await checkHasManagerReview(admin, employeeId, periodStart, periodEnd);
    return NextResponse.json({
      selfReview: null,
      canEdit: false,
      hasManagerReview,
      hiddenByPolicy: true,
    });
  }

  try {
    const admin = resolveAdminClient();
    let query = admin
      .from("kpi_self_reviews")
      .select("id, employee_id, period_type, period_start, period_end, reflection, created_at, updated_at")
      .eq("organization_id", caller.organizationId)
      .eq("employee_id", employeeId);

    if (periodStart && periodEnd) {
      query = query
        .eq("period_start", periodStart)
        .eq("period_end", periodEnd);
    }
    if (periodType) {
      query = query.eq("period_type", periodType);
    }

    const { data: primarySelfReview, error } = await query
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    let selfReview = primarySelfReview ?? null;
    if (error) {
      if (!isMissingTableError(error)) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      const fallbackResult = await readFallbackSelfReviewFromAuditLogs(admin, {
        employeeId,
        periodStart,
        periodEnd,
        periodType: searchParams.get("period_type"),
      });
      if (fallbackResult.error) {
        return NextResponse.json({ error: fallbackResult.error }, { status: 500 });
      }
      selfReview = fallbackResult.review;
    }

    // Check if manager review exists for this period
    const hasManagerReview = await checkHasManagerReview(admin, employeeId, periodStart, periodEnd);

    return NextResponse.json({
      selfReview: selfReview || null,
      canEdit: !hasManagerReview && caller.userId === employeeId,
      hasManagerReview,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to load self-review" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const { caller, errorResponse } = await getKpiCallerContext(request);
  if (errorResponse) return errorResponse;
  if (!caller) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = await request.json();
    const { period_start, period_end, period_type = "monthly", reflection } = body;

    if (!period_start || !period_end) {
      return NextResponse.json({ error: "period_start and period_end are required" }, { status: 400 });
    }
    if (period_start > period_end) {
      return NextResponse.json({ error: "period_start must be on or before period_end" }, { status: 400 });
    }
    if (!caller.organizationId) {
      return NextResponse.json({ error: "Organization context is missing" }, { status: 403 });
    }

    const trimmed = (reflection || "").trim();
    if (!trimmed || trimmed.length < 20) {
      return NextResponse.json(
        { error: "Reflection must be at least 20 characters in length." },
        { status: 400 }
      );
    }

    const admin = resolveAdminClient();
    // Check if manager review exists for this period
    const hasManagerReview = await checkHasManagerReview(admin, caller.userId, period_start, period_end);
    const managerReview = hasManagerReview ? { id: "existing" } : null;

    if (managerReview) {
      return NextResponse.json(
        { error: "Forbidden: Self-review cannot be modified once a manager evaluation has been created for this period." },
        { status: 400 }
      );
    }

    // Upsert self-review (with missing-constraint and missing-table fallback)
    const now = new Date().toISOString();
    const upsertPayload = {
      organization_id: caller.organizationId || "00000000-0000-0000-0000-000000000000",
      employee_id: caller.userId,
      period_type,
      period_start,
      period_end,
      reflection: trimmed,
      updated_at: now,
    };

    let { data: savedReview, error } = await admin
      .from("kpi_self_reviews")
      .upsert(upsertPayload, { onConflict: "employee_id,period_start,period_end,period_type" })
      .select()
      .single();

    if (error && isMissingConstraintError(error)) {
      const { data: existingRow, error: lookupError } = await admin
        .from("kpi_self_reviews")
        .select("id")
        .eq("employee_id", caller.userId)
        .eq("period_start", period_start)
        .eq("period_end", period_end)
        .eq("period_type", period_type)
        .limit(1)
        .maybeSingle();

      if (lookupError) {
        error = lookupError;
      } else if (existingRow?.id) {
        const updated = await admin
          .from("kpi_self_reviews")
          .update({ reflection: trimmed, updated_at: now })
          .eq("id", existingRow.id)
          .select()
          .single();
        savedReview = updated.data;
        error = updated.error;
      } else {
        const inserted = await admin
          .from("kpi_self_reviews")
          .insert(upsertPayload)
          .select()
          .single();
        savedReview = inserted.data;
        error = inserted.error;
      }
    }

    if (error) {
      if (!isMissingTableError(error)) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      const fallbackSaved = await saveFallbackSelfReviewToAuditLogs(admin, {
        organizationId: caller.organizationId,
        employeeId: caller.userId,
        periodType: period_type,
        periodStart: period_start,
        periodEnd: period_end,
        reflection: trimmed,
      });
      if (fallbackSaved.error || !fallbackSaved.review) {
        return NextResponse.json(
          { error: fallbackSaved.error || error.message },
          { status: 500 }
        );
      }
      savedReview = fallbackSaved.review;
    }

    // Notify manager once
    try {
      const managerIds = await getManagersOf(caller.userId);
      if (managerIds.length > 0) {
        const { data: emp } = await (supabaseAdmin.from("employees") as any)
          .select("full_name")
          .eq("id", caller.userId)
          .maybeSingle();
        const employeeName = emp?.full_name || "Employee";

        await notify({
          userIds: managerIds,
          type: "kpi_self_review_submitted",
          typeGroup: "kpi",
          title: "Self-Review Added",
          body: `${employeeName} added a self-review`,
          link: `/kpi?employee_id=${caller.userId}`,
          entityType: "kpi_self_reviews",
          entityId: savedReview?.id,
          actorId: caller.userId,
        });
      }
    } catch {}

    return NextResponse.json({ success: true, selfReview: savedReview }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to submit self-review" }, { status: 400 });
  }
}
