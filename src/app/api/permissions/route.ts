import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { Database } from "@/types/database.types";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { loadZenXeaPolicyConfig } from "@/features/leave/policy-config";
import {
  computePermissionDurationMinutes,
  evaluatePermissionRequest,
  normalizePermissionType,
} from "@/features/leave/zenxea-leave-engine";

export const dynamic = "force-dynamic";

const PRIVILEGED_PERMISSION_ROLES = new Set(["admin", "hr", "manager", "team_lead"]);

function createRequestSupabase(request: NextRequest, response: NextResponse) {
  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL || "https://dummy-project.supabase.co",
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "dummy-anon-key",
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );
}

export async function GET(request: NextRequest) {
  const approvedCheck = await requireApprovedUser(request);
  if ("response" in approvedCheck) {
    return approvedCheck.response;
  }

  const { searchParams } = new URL(request.url);
  const requestedEmployeeId = searchParams.get("employeeId");
  const status = searchParams.get("status");
  const isPrivileged = PRIVILEGED_PERMISSION_ROLES.has(approvedCheck.role);

  try {
    let query = (supabaseAdmin as any)
      .from("permission_requests")
      .select("*, employees:employee_id(full_name, email, department_id, employee_number)")
      .eq("organization_id", approvedCheck.organizationId)
      .order("permission_date", { ascending: false });

    if (!isPrivileged) {
      query = query.eq("employee_id", approvedCheck.userId);
    } else if (requestedEmployeeId) {
      query = query.eq("employee_id", requestedEmployeeId);
    }

    if (status) {
      query = query.eq("status", status);
    }

    const { data, error } = await query;
    if (error) {
      return NextResponse.json({ permissions: [] });
    }

    return NextResponse.json({ permissions: data || [] });
  } catch {
    return NextResponse.json({ permissions: [] });
  }
}

export async function POST(request: NextRequest) {
  const approvedCheck = await requireApprovedUser(request);
  if ("response" in approvedCheck) {
    return approvedCheck.response;
  }

  const response = NextResponse.next();
  const supabase = createRequestSupabase(request, response);

  const { resolveTenantCaller } = await import("@/features/auth/tenant-context");
  const caller = await resolveTenantCaller(request, { requireAal2ForPrivileged: false });
  if ("response" in caller) {
    return caller.response;
  }

  const callerId = caller.context.userId;
  const orgId = caller.context.organizationId;

  try {
    const body = await request.json();
    const { permissionDate, startTime, endTime, durationMinutes, permissionType, reason } = body || {};
    const cleanReason = typeof reason === "string" ? reason.trim() : "";

    if (!permissionDate || !startTime || !endTime || cleanReason.length < 3) {
      return NextResponse.json(
        { error: "Missing required permission fields (minimum 3-character reason required)." },
        { status: 400 }
      );
    }

    const computedDuration = computePermissionDurationMinutes(startTime, endTime);
    const parsedExplicitDuration = Number(durationMinutes);
    const duration =
      computedDuration !== null
        ? computedDuration
        : Number.isFinite(parsedExplicitDuration) && parsedExplicitDuration > 0
          ? Math.round(parsedExplicitDuration)
          : null;

    if (duration === null || duration <= 0 || duration > 480) {
      return NextResponse.json(
        { error: "End time must be after start time (between 1 and 480 minutes)." },
        { status: 400 }
      );
    }

    const normalizedType = normalizePermissionType(permissionType);
    const policyConfig = await loadZenXeaPolicyConfig(supabaseAdmin, orgId, supabase);

    // Inspect same-month approved/pending permissions only to evaluate configured thresholds
    let monthCount = 0;
    let monthMinutes = 0;
    const monthPrefix = String(permissionDate).slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(monthPrefix)) {
      try {
        const monthStart = `${monthPrefix}-01`;
        const [y, m] = monthPrefix.split("-").map(Number);
        const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const monthEnd = `${monthPrefix}-${String(lastDay).padStart(2, "0")}`;

        const { data: monthRows } = await (supabaseAdmin as any)
          .from("permission_requests")
          .select("duration_minutes, status")
          .eq("organization_id", orgId)
          .eq("employee_id", callerId)
          .in("status", ["pending", "approved"])
          .gte("permission_date", monthStart)
          .lte("permission_date", monthEnd);

        if (Array.isArray(monthRows)) {
          monthCount = monthRows.length;
          monthMinutes = monthRows.reduce(
            (sum: number, row: any) => sum + (Number(row?.duration_minutes) || 0),
            0
          );
        }
      } catch {
        // Non-fatal; evaluate with 0 prior usage when query unavailable
      }
    }

    const policyEvaluation = evaluatePermissionRequest({
      durationMinutes: duration,
      permissionDate: String(permissionDate),
      permissionType: normalizedType,
      existingMonthCount: monthCount,
      existingMonthMinutes: monthMinutes,
      config: policyConfig,
    });

    const { data, error } = await (supabaseAdmin as any)
      .from("permission_requests")
      .insert({
        organization_id: orgId,
        employee_id: callerId,
        permission_date: permissionDate,
        start_time: startTime,
        end_time: endTime,
        duration_minutes: duration,
        permission_type: normalizedType,
        reason: cleanReason,
        status: "pending",
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ success: true, permission: data, policyEvaluation });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to submit permission request" },
      { status: 500 }
    );
  }
}
