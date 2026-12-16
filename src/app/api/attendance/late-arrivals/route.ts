import { NextRequest, NextResponse } from "next/server";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import {
  insertAuditLogSafe,
  loadZenXeaPolicyConfig,
  normalizeOrgRecordUuid,
} from "@/features/leave/policy-config";
import {
  evaluateLateArrival,
  listLateArrivalEvents,
  normalizeTimezone,
  updateLateArrivalHrReview,
} from "@/features/attendance/late-arrival";
import { getEmployeeWorkDate } from "@/lib/date/timezone";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const authCheck = await requireApprovedUser(request);
  if ("response" in authCheck) {
    return authCheck.response;
  }

  try {
    const db = (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
    const { searchParams } = new URL(request.url);
    const scope = searchParams.get("scope") || "self";
    const requestedEmployeeId = searchParams.get("employeeId") || authCheck.userId;

    const [{ data: member }, { data: emp }] = await Promise.all([
      db
        .from("organization_members")
        .select("role, organization_id")
        .eq("user_id", authCheck.userId)
        .maybeSingle(),
      db
        .from("employees")
        .select("id, organization_id, timezone, shift_start_time, shift_end_time")
        .eq("id", authCheck.userId)
        .maybeSingle(),
    ]);

    const role = String(member?.role || authCheck.role || "employee").toLowerCase();
    const orgId = normalizeOrgRecordUuid(
      member?.organization_id || emp?.organization_id || authCheck.organizationId
    );

    const isHrOrAdmin = role === "hr" || role === "admin";
    const targetEmpId =
      scope === "organization" && isHrOrAdmin
        ? null
        : isHrOrAdmin
        ? requestedEmployeeId
        : authCheck.userId;

    const effectiveTz = normalizeTimezone(emp?.timezone);
    const currentLocalDate = getEmployeeWorkDate(
      effectiveTz,
      new Date(),
      emp?.shift_start_time || "09:00:00",
      emp?.shift_end_time || "17:00:00"
    );
    const currentLocalMonth = currentLocalDate.slice(0, 7);

    const [config, events] = await Promise.all([
      loadZenXeaPolicyConfig(db, orgId),
      listLateArrivalEvents(db, {
        organizationId: orgId,
        employeeId: targetEmpId,
        localMonth: scope === "organization" ? null : currentLocalMonth,
        limit: 150,
      }),
    ]);

    // Enrich employee and reviewer names cleanly when viewing events
    const empIds = Array.from(
      new Set(
        events
          .flatMap((e) => [e.employee_id, e.hr_reviewed_by])
          .filter((id): id is string => Boolean(id))
      )
    );
    const nameMap = new Map<string, string>();
    if (empIds.length > 0) {
      try {
        let empQuery = db
          .from("employees")
          .select("id, full_name")
          .in("id", empIds);
        if (orgId) {
          empQuery = empQuery.eq("organization_id", orgId);
        }
        const { data: empRows } = await empQuery;
        for (const row of (empRows || []) as any[]) {
          if (row?.id && row?.full_name) nameMap.set(row.id, row.full_name);
        }
      } catch {}
    }

    const enrichedEvents = events.map((ev) => ({
      ...ev,
      employee_name: ev.employee_name || nameMap.get(ev.employee_id) || "Employee",
      hr_reviewed_by_name:
        ev.hr_reviewed_by_name ||
        (ev.hr_reviewed_by ? nameMap.get(ev.hr_reviewed_by) || null : null),
    }));

    const selfMonthEvents = enrichedEvents.filter(
      (ev) => ev.employee_id === authCheck.userId && ev.local_month === currentLocalMonth
    );
    const rawGraceUsedCount = selfMonthEvents.filter(
      (ev) => ev.result === "grace_used" || ev.result === "hr_review"
    ).length;
    const graceUsedCount = Math.min(config.lateMonthlyGraceAllowance, rawGraceUsedCount);

    return NextResponse.json({
      local_month: currentLocalMonth,
      timezone: effectiveTz,
      grace_threshold_minutes: config.lateGraceThresholdMinutes,
      monthly_grace_allowance: config.lateMonthlyGraceAllowance,
      grace_used_count: graceUsedCount,
      grace_remaining: Math.max(0, config.lateMonthlyGraceAllowance - graceUsedCount),
      auto_leave_deduction_enabled: config.lateAutoLeaveDeductionEnabled,
      events: enrichedEvents,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load late arrival events" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  const authCheck = await requireApprovedUser(request);
  if ("response" in authCheck) {
    return authCheck.response;
  }

  try {
    const db = (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
    const { data: member } = await db
      .from("organization_members")
      .select("role, organization_id")
      .eq("user_id", authCheck.userId)
      .maybeSingle();

    const role = String(member?.role || authCheck.role || "employee").toLowerCase();
    if (role !== "hr" && role !== "admin") {
      return NextResponse.json(
        { error: "Only HR or Admin users can update late-arrival HR review status." },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const eventId = String(body.eventId || "").trim();
    const hrReviewStatus = body.hrReviewStatus;
    const hrReviewNotes = String(body.hrReviewNotes || "").trim();

    if (!eventId) {
      return NextResponse.json({ error: "eventId is required" }, { status: 400 });
    }
    if (!["pending", "approved", "excused", "flagged"].includes(hrReviewStatus)) {
      return NextResponse.json({ error: "Invalid hrReviewStatus" }, { status: 400 });
    }
    if (hrReviewNotes.length < 3) {
      return NextResponse.json(
        { error: "HR review note must be at least 3 characters" },
        { status: 400 }
      );
    }

    const orgId = normalizeOrgRecordUuid(member?.organization_id || authCheck.organizationId);

    // Resolve reviewer identity cleanly for audit & UI display
    let actorName: string | null = null;
    try {
      let reviewerQuery = db
        .from("employees")
        .select("full_name, email")
        .eq("id", authCheck.userId);
      if (orgId) {
        reviewerQuery = reviewerQuery.eq("organization_id", orgId);
      }
      const { data: reviewerEmp } = await reviewerQuery.maybeSingle();
      actorName = reviewerEmp?.full_name || authCheck.user?.email || null;
    } catch {
      actorName = authCheck.user?.email || null;
    }

    const result = await updateLateArrivalHrReview({
      db,
      fallbackDb: (authCheck as any).supabase,
      organizationId: orgId,
      eventId,
      actorId: authCheck.userId,
      actorName,
      hrReviewStatus,
      hrReviewNotes,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 500 });
    }

    return NextResponse.json({ success: true, review: result.review });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to save HR review" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  // Dry-run policy preview helper (does not mutate or deduct anything)
  const authCheck = await requireApprovedUser(request);
  if ("response" in authCheck) {
    return authCheck.response;
  }

  try {
    const db = (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
    const body = await request.json().catch(() => ({}));
    const config = await loadZenXeaPolicyConfig(db, body.organizationId);
    const preview = evaluateLateArrival({
      employeeId: authCheck.userId,
      organizationId: body.organizationId,
      checkInAt: body.checkInAt ? new Date(body.checkInAt) : new Date(),
      shiftStartTime: body.shiftStartTime || "09:00:00",
      shiftEndTime: body.shiftEndTime || "17:00:00",
      timezone: body.timezone || "Asia/Kolkata",
      existingMonthEvents: Array.isArray(body.existingMonthEvents) ? body.existingMonthEvents : [],
      config,
    });
    await insertAuditLogSafe(db, {
      organization_id: normalizeOrgRecordUuid(body.organizationId),
      actor_id: authCheck.userId,
      action: "ATTENDANCE_LATE_PREVIEW",
      table_name: "attendance_sessions",
      record_id: normalizeOrgRecordUuid(authCheck.userId),
      new_data: { result: preview.result, local_month: preview.local_month },
    });
    return NextResponse.json({ preview });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Preview failed" }, { status: 500 });
  }
}
