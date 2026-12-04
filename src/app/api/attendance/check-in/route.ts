import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { Database } from "@/types/database.types";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import { evaluatePreCheckInLock, getEmployeeWorkDate } from "@/lib/date/timezone";
import { checkIdempotency, recordIdempotency } from "@/lib/api/idempotency";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { loadZenXeaPolicyConfig } from "@/features/leave/policy-config";
import { recordCheckInLateArrival } from "@/features/attendance/late-arrival";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const approvedCheck = await requireApprovedUser(request);
  if ("response" in approvedCheck) {
    return approvedCheck.response;
  }
  try {
    const adminClient = (
      typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin
    ) as any;

    let response = NextResponse.next();
    const authHeader = request.headers.get("authorization");
    let user: any = null;

    if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
      const token = authHeader.slice(7).trim();
      const { data: authData, error: tokenErr } = await adminClient.auth.getUser(token);
      if (!tokenErr && authData?.user) {
        user = authData.user;
      }
    }

    if (!user) {
      const supabase = createServerClient<Database>(
        process.env.NEXT_PUBLIC_SUPABASE_URL || "https://dummy-project.supabase.co",
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "dummy-anon-key",
        {
          cookies: {
            getAll() {
              return request.cookies.getAll();
            },
            setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
              cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
              response = NextResponse.next();
              cookiesToSet.forEach(({ name, value, options }) =>
                response.cookies.set(name, value, options)
              );
            },
          },
        }
      );
      const { data: authData } = await supabase.auth.getUser();
      user = authData?.user;
    }

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const idempotencyKey = request.headers.get("idempotency-key");
    const cachedResponse = await checkIdempotency(idempotencyKey, user.id, "/api/attendance/check-in");
    if (cachedResponse) {
      return cachedResponse;
    }

    let body: { note?: string } = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    // 1. Fetch employee shift settings and organization
    const [{ data: emp }, { data: member }] = await Promise.all([
      adminClient
        .from("employees")
        .select("id, organization_id, shift_start_time, shift_end_time, timezone")
        .eq("id", user.id)
        .maybeSingle(),
      adminClient
        .from("organization_members")
        .select("shift_start_time, shift_end_time")
        .eq("user_id", user.id)
        .eq("status", "active")
        .maybeSingle(),
    ]);

    const shiftStartTime = emp?.shift_start_time || member?.shift_start_time || "09:00:00";
    const shiftEndTime = emp?.shift_end_time || member?.shift_end_time || "17:00:00";
    const timezone = (emp?.timezone && emp.timezone !== "UTC") ? emp.timezone : "Asia/Kolkata";

    // 2. Server-side guard: Evaluate shift time lock
    const lockStatus = evaluatePreCheckInLock(shiftStartTime, shiftEndTime, timezone, new Date());

    if (lockStatus.isLocked) {
      return NextResponse.json(
        {
          error: "OUTSIDE_SHIFT_HOURS",
          code: "OUTSIDE_SHIFT_HOURS",
          message:
            lockStatus.message ||
            `Check-in is not allowed outside your shift hours (${shiftStartTime.slice(0, 5)} - ${shiftEndTime.slice(0, 5)}).`,
          reason: lockStatus.reason,
          shift_start_time: shiftStartTime,
          shift_end_time: shiftEndTime,
          timezone,
          open_time: lockStatus.openTimeString,
        },
        { status: 403 }
      );
    }

    // 3. Resolve organization and effective work date, then check for active or completed sessions
    const effectiveWorkDate = getEmployeeWorkDate(timezone, new Date(), shiftStartTime, shiftEndTime);
    const nowIso = new Date().toISOString();
    const orgId = emp?.organization_id;
    if (!orgId) {
      return NextResponse.json(
        { error: "Forbidden: Employee organization membership not found." },
        { status: 403 }
      );
    }

    const [{ data: activeSession }, { data: completedSession }] = await Promise.all([
      (supabaseAdmin as any)
        .from("attendance_sessions")
        .select("id")
        .eq("employee_id", user.id)
        .is("check_out_at", null)
        .maybeSingle(),
      (supabaseAdmin as any)
        .from("attendance_sessions")
        .select("id")
        .eq("organization_id", orgId)
        .eq("employee_id", user.id)
        .eq("work_date", effectiveWorkDate)
        .not("check_out_at", "is", null)
        .limit(1)
        .maybeSingle(),
    ]);

    if (activeSession) {
      return NextResponse.json(
        { error: "Active session already exists. Please check out first.", code: "ACTIVE_SESSION_EXISTS" },
        { status: 409 }
      );
    }

    if (completedSession) {
      return NextResponse.json(
        {
          error: "You have already checked out for today's shift. Check-in is locked until your next shift.",
          code: "ALREADY_CHECKED_OUT",
          work_date: effectiveWorkDate,
        },
        { status: 409 }
      );
    }

    // 4. Create new attendance session with initial last_seen_at heartbeat
    const initialNote = JSON.stringify({
      originalNote: body.note || "",
      breaks: [],
      lastSeenAt: nowIso,
    });

    const insertPayload: Record<string, any> = {
      organization_id: orgId,
      employee_id: user.id,
      work_date: effectiveWorkDate,
      check_in_at: nowIso,
      last_seen_at: nowIso,
      status: "checked_in",
      source: "web",
      note: initialNote,
    };

    let session: any = null;
    let insertErr: any = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await adminClient
        .from("attendance_sessions")
        .insert(insertPayload)
        .select()
        .single();
      session = res.data;
      insertErr = res.error;
      if (!insertErr) break;

      const isMissingCol =
        insertErr.code === "PGRST204" ||
        insertErr.code === "42703" ||
        /column .* does not exist|schema cache/i.test(String(insertErr.message || ""));
      if (!isMissingCol) break;

      const msg = String(insertErr.message || "");
      const colMatch =
        msg.match(/Could not find the '([^']+)' column/i) ||
        msg.match(/column (?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"? does not exist/i);
      const missingCol = colMatch?.[1];
      if (missingCol && missingCol in insertPayload && !["employee_id", "work_date", "check_in_at"].includes(missingCol)) {
        delete insertPayload[missingCol];
        continue;
      }

      delete insertPayload.last_seen_at;
      delete insertPayload.status;
    }

    try {
      await adminClient
        .from("employees")
        .update({ last_seen_at: nowIso })
        .eq("id", user.id);
    } catch {}

    if (insertErr) {
      if (insertErr.code === "23505" || insertErr.message?.includes("idx_single_open_session")) {
        console.warn(`[Check-In 409 Conflict] Concurrent punch rejected for employee ${user.id} by idx_single_open_session constraint.`);
        return NextResponse.json(
          { error: "You are already checked in with an active session. Please check out first.", code: "ACTIVE_SESSION_EXISTS" },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: insertErr.message || "Failed to create attendance session" },
        { status: 500 }
      );
    }

    // Recalculate day
    try {
      await (adminClient.rpc as any)("recalculate_day", {
        p_employee_id: user.id,
        p_work_date: effectiveWorkDate,
      });
    } catch {}

    // Evaluate & record late-arrival & monthly grace counter in employee's local timezone/month
    let lateArrival: any = null;
    try {
      const policyConfig = await loadZenXeaPolicyConfig(adminClient, orgId);
      lateArrival = await recordCheckInLateArrival({
        db: adminClient,
        employeeId: user.id,
        organizationId: orgId,
        sessionId: session.id,
        checkInAt: new Date(nowIso),
        shiftStartTime,
        shiftEndTime,
        timezone,
        config: policyConfig,
      });
    } catch {}

    // Audit log
    try {
      await adminClient.from("audit_logs").insert({
        organization_id: orgId,
        actor_id: user.id,
        action: "ATTENDANCE_CHECKED_IN",
        table_name: "attendance_sessions",
        record_id: session.id,
        new_data: {
          employee_id: user.id,
          work_date: effectiveWorkDate,
          check_in_at: nowIso,
          source: "web",
          late_arrival_result: lateArrival?.result || "on_time",
          minutes_late: lateArrival?.minutes_late || 0,
        },
      });
    } catch {}

    const resultData = {
      success: true,
      session_id: session.id,
      check_in_at: session.check_in_at,
      work_date: effectiveWorkDate,
      late_arrival: lateArrival,
    };

    if (idempotencyKey) {
      await recordIdempotency(idempotencyKey, user.id, "/api/attendance/check-in", resultData);
    }

    return NextResponse.json(resultData);
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || "Internal server error" },
      { status: 500 }
    );
  }
}
