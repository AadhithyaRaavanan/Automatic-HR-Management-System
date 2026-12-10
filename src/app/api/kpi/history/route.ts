// ============================================================================
// /api/kpi/history: Multi-Period Performance Trend History
// ============================================================================

import { NextRequest, NextResponse } from "next/server";
import { getKpiCallerContext, verifyEmployeeAccess } from "@/features/kpi/auth-helper";
import { computeKpi } from "@/features/kpi/compute";
import { calculateKpiHistoricalPeriods } from "@/features/kpi/date-helper";
import { isKpiLocalFallbackEnabled } from "@/features/kpi/excel-attendance-fixture";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

export async function GET(request: NextRequest) {
  const { caller, errorResponse } = await getKpiCallerContext(request);
  if (errorResponse) return errorResponse;
  if (!caller) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const employeeId = searchParams.get("employee_id");
  const count = Math.min(12, Math.max(2, Number(searchParams.get("periods")) || 6));
  const periodType = searchParams.get("period_type") || "month";

  if (!employeeId) {
    return NextResponse.json({ error: "employee_id is required" }, { status: 400 });
  }

  const isAllowed = await verifyEmployeeAccess(caller, employeeId);
  if (!isAllowed) {
    return NextResponse.json(
      { error: "Forbidden: You do not have access to view this employee's KPI history" },
      { status: 403 }
    );
  }

  try {
    let empMeta: any = null;
    const empRes = await (supabaseAdmin.from("employees") as any)
      .select("full_name, email, organization_id, employment_category")
      .eq("id", employeeId)
      .maybeSingle();
    if (empRes.error && /column .* does not exist/i.test(empRes.error.message || "")) {
      const fb = await (supabaseAdmin.from("employees") as any)
        .select("full_name, email, organization_id")
        .eq("id", employeeId)
        .maybeSingle();
      empMeta = fb.data || null;
    } else {
      empMeta = empRes.data || null;
    }

    const slices = calculateKpiHistoricalPeriods(count, periodType);
    const allowLocalFallback = isKpiLocalFallbackEnabled(request);

    // Compute KPI for each period concurrently using org & employment category
    const results = await Promise.all(
      slices.map(async (slice) => {
        try {
          const res = await computeKpi(
            employeeId,
            slice.from,
            slice.to,
            empMeta?.employment_category || undefined,
            empMeta?.organization_id || caller.organizationId,
            {
              allowLocalFallback,
              employeeNameHint: empMeta?.full_name,
              employeeEmailHint: empMeta?.email,
            }
          );
          const att1 = res.metrics.on_time_check_in_rate.value;
          const att2 = res.metrics.days_worked_vs_expected.value;
          const attendanceScore =
            att1 != null && att2 != null
              ? Math.round((att1 + att2) / 2)
              : att1 ?? att2 ?? null;

          const hoursScore = res.metrics.worked_hours_vs_target.value;

          const t1 = res.metrics.tasks_completed_vs_assigned.value;
          const t2 = res.metrics.task_on_time_rate.value;
          const tasksScore =
            t1 != null && t2 != null
              ? Math.round((t1 + t2) / 2)
              : t1 ?? t2 ?? null;

          return {
            label: slice.label,
            from: slice.from,
            to: slice.to,
            overallScore: res.overallScore, // null if no data
            attendanceScore,
            hoursScore,
            tasksScore,
          };
        } catch {
          return {
            label: slice.label,
            from: slice.from,
            to: slice.to,
            overallScore: null,
            attendanceScore: null,
            hoursScore: null,
            tasksScore: null,
          };
        }
      })
    );

    return NextResponse.json(
      {
        employeeId,
        periods: results,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        },
      }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to fetch KPI history" }, { status: 500 });
  }
}
