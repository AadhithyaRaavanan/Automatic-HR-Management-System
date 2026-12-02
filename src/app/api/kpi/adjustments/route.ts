// ============================================================================
// /api/kpi/adjustments: Metric Adjustments with Required Justification
// ============================================================================

import { NextRequest, NextResponse } from "next/server";
import { FEATURES } from "@/lib/features";
import { getKpiCallerContext, verifyEmployeeAccess } from "@/features/kpi/auth-helper";
import { isKpiMissingTableError, resolveKpiAdminClient } from "@/features/kpi/goals-store";
import { saveFallbackAdjustmentToAuditLogs } from "@/features/kpi/adjustments-store";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!FEATURES.KPI) {
    return NextResponse.json({ error: "KPI feature disabled" }, { status: 404 });
  }

  const { caller, errorResponse } = await getKpiCallerContext(request);
  if (errorResponse) return errorResponse;
  if (!caller) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (caller.role === "employee") {
    return NextResponse.json({ error: "Forbidden: Only managers, HR, and admins can adjust metrics" }, { status: 403 });
  }

  try {
    const body = await request.json();
    const { employee_id, metric, period_start, period_end, override_value, reason } = body;

    if (!employee_id || !metric || override_value == null) {
      return NextResponse.json(
        { error: "employee_id, metric, and override_value are required" },
        { status: 400 }
      );
    }

    const numericOverride = Number(override_value);
    if (Number.isNaN(numericOverride)) {
      return NextResponse.json({ error: "override_value must be a valid number" }, { status: 400 });
    }

    if (caller.userId === employee_id) {
      return NextResponse.json(
        { error: "Forbidden: You cannot adjust your own KPI metrics." },
        { status: 403 }
      );
    }

    const isAllowed = await verifyEmployeeAccess(caller, employee_id);
    if (!isAllowed) {
      return NextResponse.json({ error: "Forbidden: Employee is outside your adjustment scope" }, { status: 403 });
    }

    const trimmedReason = (reason || "").trim();
    if (!trimmedReason || trimmedReason.length < 5) {
      return NextResponse.json(
        { error: "A detailed adjustment reason is required (minimum 5 characters)." },
        { status: 400 }
      );
    }

    const today = new Date().toISOString().slice(0, 10);
    const resolvedPeriodStart = period_start || today;
    const resolvedPeriodEnd = period_end || today;

    const admin = resolveKpiAdminClient();
    const { data: primaryAdj, error } = await admin
      .from("kpi_adjustments")
      .insert({
        employee_id,
        metric,
        period_start: resolvedPeriodStart,
        period_end: resolvedPeriodEnd,
        override_value: numericOverride,
        reason: trimmedReason,
        created_by: caller.userId,
      })
      .select()
      .single();

    let newAdj = primaryAdj;
    if (error) {
      if (!isKpiMissingTableError(error)) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      const fallback = await saveFallbackAdjustmentToAuditLogs(admin, {
        organizationId: caller.organizationId,
        employeeId: employee_id,
        metric,
        periodStart: resolvedPeriodStart,
        periodEnd: resolvedPeriodEnd,
        overrideValue: numericOverride,
        reason: trimmedReason,
        createdBy: caller.userId,
      });
      if (fallback.error || !fallback.adjustment) {
        return NextResponse.json({ error: fallback.error || error.message }, { status: 500 });
      }
      newAdj = fallback.adjustment;
    }

    return NextResponse.json({ success: true, adjustment: newAdj }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Invalid adjustment payload" }, { status: 400 });
  }
}
