// ============================================================================
// /api/kpi/goals: Performance Goals Management
// ============================================================================

import { NextRequest, NextResponse } from "next/server";
import { FEATURES } from "@/lib/features";
import { notify } from "@/features/notifications/notify";
import { getManagersOf } from "@/features/notifications/recipients";
import { getKpiCallerContext, verifyEmployeeAccess } from "@/features/kpi/auth-helper";
import { getKolkataToday } from "@/features/kpi/date-helper";
import {
  createFallbackGoalInAuditLogs,
  getFallbackGoalById,
  isKpiMissingTableError,
  listFallbackGoalsFromAuditLogs,
  resolveKpiAdminClient,
  updateFallbackGoalInAuditLogs,
} from "@/features/kpi/goals-store";

export const dynamic = "force-dynamic";

const ALLOWED_GOAL_STATUSES = new Set(["not_started", "on_track", "at_risk", "done"]);

export async function GET(request: NextRequest) {
  if (!FEATURES.KPI) {
    return NextResponse.json({ error: "KPI feature disabled" }, { status: 404 });
  }

  const { caller, errorResponse } = await getKpiCallerContext(request);
  if (errorResponse) return errorResponse;
  if (!caller) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const targetEmployeeId = searchParams.get("employee_id") || caller.userId;
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const scope = searchParams.get("scope");

  const isAllowed = await verifyEmployeeAccess(caller, targetEmployeeId);
  if (!isAllowed) {
    return NextResponse.json({ error: "Forbidden: Access denied to target employee goals" }, { status: 403 });
  }

  const admin = resolveKpiAdminClient();
  let goalsQuery = admin
    .from("kpi_goals")
    .select("id, employee_id, set_by, period_start, period_end, title, status, note, updated_at")
    .eq("employee_id", targetEmployeeId)
    .order("period_start", { ascending: false });

  if (scope !== "all" && from && to) {
    goalsQuery = goalsQuery.lte("period_start", to).gte("period_end", from);
  }

  const [{ data: primaryGoals, error }, allCountRes] = await Promise.all([
    goalsQuery,
    admin
      .from("kpi_goals")
      .select("id", { count: "exact", head: true })
      .eq("employee_id", targetEmployeeId),
  ]);

  let goals = primaryGoals;
  let allTimeCount = allCountRes?.count ?? (goals?.length || 0);
  if (error) {
    if (!isKpiMissingTableError(error)) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    const fallback = await listFallbackGoalsFromAuditLogs(admin, { employeeId: targetEmployeeId });
    if (fallback.error) {
      return NextResponse.json({ error: fallback.error }, { status: 500 });
    }
    allTimeCount = fallback.goals.length;
    goals =
      scope !== "all" && from && to
        ? fallback.goals.filter((g: any) => g.period_start <= to && g.period_end >= from)
        : fallback.goals;
  }

  if (!goals || goals.length === 0) {
    return NextResponse.json({ goals: [], allTimeCount });
  }

  // Count linked tasks from tasks table for each goal (org-scoped)
  try {
    const goalIds = goals.map((g: any) => g.id);
    const { data: linkedTasks } = await admin
      .from("tasks")
      .select("id, goal_id, status")
      .eq("organization_id", caller.organizationId)
      .in("goal_id", goalIds);

    const countsByGoal: Record<string, { total: number; done: number }> = {};
    for (const t of linkedTasks || []) {
      if (!t.goal_id) continue;
      if (!countsByGoal[t.goal_id]) countsByGoal[t.goal_id] = { total: 0, done: 0 };
      countsByGoal[t.goal_id].total++;
      if (t.status === "done") {
        countsByGoal[t.goal_id].done++;
      }
    }

    const enhancedGoals = goals.map((g: any) => ({
      ...g,
      linked_tasks_total: countsByGoal[g.id]?.total || 0,
      linked_tasks_done: countsByGoal[g.id]?.done || 0,
    }));

    return NextResponse.json({ goals: enhancedGoals, allTimeCount });
  } catch {
    return NextResponse.json({ goals, allTimeCount });
  }
}

export async function POST(request: NextRequest) {
  if (!FEATURES.KPI) {
    return NextResponse.json({ error: "KPI feature disabled" }, { status: 404 });
  }

  const { caller, errorResponse } = await getKpiCallerContext(request);
  if (errorResponse) return errorResponse;
  if (!caller) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  if (caller.role === "employee") {
    return NextResponse.json({ error: "Forbidden: Only managers and HR can assign KPI goals" }, { status: 403 });
  }

  try {
    const body = await request.json();
    const { employee_id, period_start, period_end, title, note } = body;

    if (!employee_id || !title?.trim()) {
      return NextResponse.json({ error: "employee_id and title are required" }, { status: 400 });
    }

    const isAllowed = await verifyEmployeeAccess(caller, employee_id);
    if (!isAllowed) {
      return NextResponse.json({ error: "Forbidden: Employee is outside your management scope" }, { status: 403 });
    }

    const todayIso = getKolkataToday();
    const trimmedTitle = title.trim();
    const trimmedNote = note ? note.trim() : null;
    const resolvedPeriodStart = period_start || todayIso;
    const resolvedPeriodEnd = period_end || todayIso;

    const admin = resolveKpiAdminClient();
    const { data: primaryGoal, error } = await admin
      .from("kpi_goals")
      .insert({
        employee_id,
        set_by: caller.userId,
        period_start: resolvedPeriodStart,
        period_end: resolvedPeriodEnd,
        title: trimmedTitle,
        status: "not_started",
        note: trimmedNote,
      })
      .select()
      .single();

    let newGoal = primaryGoal;
    if (error) {
      if (!isKpiMissingTableError(error)) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      const fallback = await createFallbackGoalInAuditLogs(admin, {
        organizationId: caller.organizationId,
        employeeId: employee_id,
        setBy: caller.userId,
        periodStart: resolvedPeriodStart,
        periodEnd: resolvedPeriodEnd,
        title: trimmedTitle,
        note: trimmedNote,
      });
      if (fallback.error || !fallback.goal) {
        return NextResponse.json({ error: fallback.error || error.message }, { status: 500 });
      }
      newGoal = fallback.goal;
    }

    if (FEATURES.KPI && employee_id) {
      try {
        await notify({
          userIds: [employee_id],
          type: "kpi_goal_created",
          typeGroup: "kpi",
          title: "New Performance Goal Created",
          body: `A new performance goal has been assigned to you: "${trimmedTitle}".`,
          link: "/kpi",
          entityType: "kpi_goals",
          entityId: newGoal?.id,
          actorId: caller.userId,
        });
      } catch {}
    }

    return NextResponse.json({ success: true, goal: newGoal }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Invalid goal payload" }, { status: 400 });
  }
}

export async function PATCH(request: NextRequest) {
  if (!FEATURES.KPI) {
    return NextResponse.json({ error: "KPI feature disabled" }, { status: 404 });
  }

  const { caller, errorResponse } = await getKpiCallerContext(request);
  if (errorResponse) return errorResponse;
  if (!caller) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = await request.json();
    const { id, status, note } = body;

    if (!id) {
      return NextResponse.json({ error: "Goal id is required" }, { status: 400 });
    }

    const admin = resolveKpiAdminClient();
    const { data: primaryExisting, error: lookupError } = await admin
      .from("kpi_goals")
      .select("id, employee_id, set_by, period_start, period_end, title, status, note, updated_at")
      .eq("id", id)
      .maybeSingle();

    let existingGoal = primaryExisting;
    let usingFallbackStore = false;

    if (lookupError) {
      if (!isKpiMissingTableError(lookupError)) {
        return NextResponse.json({ error: lookupError.message }, { status: 500 });
      }
      const fallbackLookup = await getFallbackGoalById(admin, id);
      if (fallbackLookup.error) {
        return NextResponse.json({ error: fallbackLookup.error }, { status: 500 });
      }
      existingGoal = fallbackLookup.goal;
      usingFallbackStore = true;
    }

    if (!existingGoal) {
      return NextResponse.json({ error: "Goal not found" }, { status: 404 });
    }

    // Employee can update their own goal; managers/HR/admin can update scoped goals
    const isAllowed =
      caller.userId === existingGoal.employee_id ||
      (await verifyEmployeeAccess(caller, existingGoal.employee_id));

    if (!isAllowed) {
      return NextResponse.json({ error: "Forbidden: Cannot update this goal" }, { status: 403 });
    }

    const validStatus = status && ALLOWED_GOAL_STATUSES.has(status) ? status : undefined;
    const normalizedNote = note !== undefined ? (note ? note.trim() : null) : undefined;

    let updatedGoal: any = null;
    if (usingFallbackStore) {
      const fallbackUpdate = await updateFallbackGoalInAuditLogs(admin, {
        existing: existingGoal,
        actorId: caller.userId,
        organizationId: caller.organizationId,
        status: validStatus,
        note: normalizedNote,
      });
      if (fallbackUpdate.error || !fallbackUpdate.goal) {
        return NextResponse.json({ error: fallbackUpdate.error || "Failed to update goal" }, { status: 500 });
      }
      updatedGoal = fallbackUpdate.goal;
    } else {
      const updateData: Record<string, any> = { updated_at: new Date().toISOString() };
      if (validStatus) updateData.status = validStatus;
      if (normalizedNote !== undefined) updateData.note = normalizedNote;

      const { data: primaryUpdated, error } = await admin
        .from("kpi_goals")
        .update(updateData)
        .eq("id", id)
        .select()
        .single();

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      updatedGoal = primaryUpdated;
    }

    if (FEATURES.KPI && validStatus === "at_risk") {
      try {
        const managers = await getManagersOf(existingGoal.employee_id);
        if (managers.length > 0) {
          await notify({
            userIds: managers,
            type: "kpi_goal_at_risk",
            typeGroup: "kpi",
            title: "Performance Goal At Risk",
            body: `Goal "${updatedGoal.title || "Goal"}" has been marked as At Risk.`,
            link: `/kpi?employee_id=${existingGoal.employee_id}`,
            entityType: "kpi_goals",
            entityId: id,
            actorId: caller.userId,
          });
        }
      } catch {}
    }

    return NextResponse.json({ success: true, goal: updatedGoal });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Invalid update payload" }, { status: 400 });
  }
}
