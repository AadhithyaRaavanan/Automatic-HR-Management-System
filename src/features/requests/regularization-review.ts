export interface RegularizationReviewInput {
  db: any;
  actorId: string;
  actorRoleFallback?: string | null;
  organizationId?: string | null;
  requestId: string;
  action: "approve" | "reject";
  reviewNote: string;
}

export interface RegularizationReviewResult {
  status: number;
  body: {
    success?: boolean;
    error?: string;
    status?: "approved" | "rejected";
    review_note?: string;
    total_minutes?: number | null;
    employee_id?: string;
    work_date?: string;
    organization_id?: string | null;
  };
}

function normalizeRole(raw?: string | null): string {
  const cleaned = String(raw || "employee")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (cleaned === "superadmin" || cleaned === "admin") return "admin";
  if (cleaned === "teamlead") return "team_lead";
  return String(raw || "employee").trim().toLowerCase();
}

function computeClosedSessionMinutes(
  sessions: Array<{ check_in_at?: string | null; check_out_at?: string | null }>
): number {
  let total = 0;
  for (const s of sessions) {
    if (!s?.check_in_at || !s?.check_out_at) continue;
    const inMs = new Date(s.check_in_at).getTime();
    const outMs = new Date(s.check_out_at).getTime();
    if (!Number.isNaN(inMs) && !Number.isNaN(outMs) && outMs > inMs) {
      total += Math.round((outMs - inMs) / 60000);
    }
  }
  return Math.max(0, total);
}

/**
 * Directly reviews (approves or rejects) a regularization request using server-side Supabase queries,
 * updating the request status, creating the regularized attendance session on approval,
 * recalculating attendance_days (with direct fallback if recalculate_day RPC is unavailable),
 * and writing an audit log entry.
 */
export async function executeDirectRegularizationReview(
  input: RegularizationReviewInput
): Promise<RegularizationReviewResult> {
  const { db, actorId, actorRoleFallback, requestId, action, reviewNote } = input;

  if (!requestId || !["approve", "reject"].includes(action)) {
    return {
      status: 400,
      body: {
        error: "Invalid review request payload. Action must be 'approve' or 'reject'.",
      },
    };
  }

  const trimmedNote = typeof reviewNote === "string" ? reviewNote.trim() : "";
  if (trimmedNote.length < 5) {
    return {
      status: 400,
      body: { error: "A decision note of at least 5 characters is strictly required." },
    };
  }

  // 1. Fetch regularization request
  const { data: regReq, error: fetchErr } = await db
    .from("regularization_requests")
    .select("*")
    .eq("id", requestId)
    .maybeSingle();

  if (fetchErr || !regReq) {
    return { status: 404, body: { error: "Regularization request not found." } };
  }

  // 2. Fetch target employee & caller organization membership
  const [{ data: empRecord }, { data: callerMember }] = await Promise.all([
    db
      .from("employees")
      .select("id, organization_id, manager_id, work_target_minutes")
      .eq("id", regReq.employee_id)
      .maybeSingle(),
    db
      .from("organization_members")
      .select("role, organization_id, status")
      .eq("user_id", actorId)
      .maybeSingle(),
  ]);

  const reqOrgId: string | null =
    regReq.organization_id || empRecord?.organization_id || null;
  const callerOrgId: string | null = callerMember?.organization_id || input.organizationId || null;

  if (reqOrgId && callerOrgId && reqOrgId !== callerOrgId) {
    return {
      status: 403,
      body: { error: "Forbidden: Regularization request belongs to another organization." },
    };
  }

  if (regReq.employee_id === actorId) {
    return {
      status: 403,
      body: { error: "Separation of duties: You cannot approve or reject your own request." },
    };
  }

  // 3. Prevent duplicate review submissions
  if (regReq.status && regReq.status !== "pending") {
    return {
      status: 409,
      body: { error: `Conflict: Regularization request has already been ${regReq.status}.` },
    };
  }

  // 4. Role & manager/delegation authorization check
  const callerRole = normalizeRole(callerMember?.role || actorRoleFallback);
  if (!["admin", "hr", "manager"].includes(callerRole)) {
    return {
      status: 403,
      body: { error: "Forbidden: Employees cannot review regularization requests." },
    };
  }

  if (callerRole === "manager") {
    const isDirectManager = Boolean(empRecord && empRecord.manager_id === actorId);
    let isActiveDelegate = false;

    if (!isDirectManager && empRecord?.manager_id) {
      const todayIso = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());

      const { data: delegation } = await db
        .from("approval_delegations")
        .select("id")
        .eq("delegator_id", empRecord.manager_id)
        .eq("delegate_id", actorId)
        .eq("is_active", true)
        .is("revoked_at", null)
        .lte("starts_on", todayIso)
        .gte("ends_on", todayIso)
        .maybeSingle();

      isActiveDelegate = Boolean(delegation?.id);
    }

    if (!isDirectManager && !isActiveDelegate) {
      return {
        status: 403,
        body: { error: "Forbidden: Managers can only review requests for their direct reports." },
      };
    }
  }

  // 5. Approval-specific timestamp & day-lock validation
  let existingDay: any = null;
  if (action === "approve") {
    const inTime = regReq.requested_in ? new Date(regReq.requested_in).getTime() : NaN;
    const outTime = regReq.requested_out ? new Date(regReq.requested_out).getTime() : NaN;
    if (Number.isNaN(inTime) || Number.isNaN(outTime) || outTime <= inTime) {
      return {
        status: 400,
        body: { error: "Invalid regularization timestamps: check-out must be after check-in." },
      };
    }

    const { data: dayRow } = await db
      .from("attendance_days")
      .select("*")
      .eq("employee_id", regReq.employee_id)
      .eq("work_date", regReq.work_date)
      .maybeSingle();

    existingDay = dayRow || null;
    if (existingDay?.locked) {
      return {
        status: 400,
        body: { error: `Cannot approve regularization: attendance day ${regReq.work_date} is locked.` },
      };
    }
  }

  const nowIso = new Date().toISOString();
  const targetStatus: "approved" | "rejected" = action === "approve" ? "approved" : "rejected";
  const resolvedOrgId = reqOrgId || callerOrgId;

  // 6. Atomically claim and update the pending regularization request
  const { data: claimedRows, error: updateErr } = await db
    .from("regularization_requests")
    .update({
      status: targetStatus,
      review_note: trimmedNote,
      reviewed_by: actorId,
      reviewed_at: nowIso,
    })
    .eq("id", requestId)
    .eq("status", "pending")
    .select("id");

  if (updateErr) {
    return {
      status: 500,
      body: { error: `Failed to update request: ${updateErr.message}` },
    };
  }

  if (!Array.isArray(claimedRows) || claimedRows.length === 0) {
    return {
      status: 409,
      body: { error: "Conflict: Regularization request state changed concurrently." },
    };
  }

  // 7. On approval, create regularized attendance session & recalculate attendance_days
  let totalMinutes: number | null = null;
  if (action === "approve") {
    const sessionInsertPayload: Record<string, any> = {
      employee_id: regReq.employee_id,
      work_date: regReq.work_date,
      check_in_at: regReq.requested_in,
      check_out_at: regReq.requested_out,
      source: "manual",
      note: `Regularized: ${regReq.reason || ""}`,
    };
    if (resolvedOrgId) {
      sessionInsertPayload.organization_id = resolvedOrgId;
    }

    const { error: sessionInsertErr } = await db
      .from("attendance_sessions")
      .insert(sessionInsertPayload);

    if (sessionInsertErr) {
      // Revert request back to pending if attendance session insertion failed
      try {
        await db
          .from("regularization_requests")
          .update({
            status: "pending",
            review_note: regReq.review_note ?? null,
            reviewed_by: regReq.reviewed_by ?? null,
            reviewed_at: regReq.reviewed_at ?? null,
          })
          .eq("id", requestId);
      } catch {}

      return {
        status: 500,
        body: {
          error: `Failed to record regularized attendance session: ${sessionInsertErr.message}`,
        },
      };
    }

    // Recalculate attendance_days via RPC if present, with direct fallback computation
    let rpcFailed = false;
    try {
      const rpcRes = await db.rpc("recalculate_day", {
        p_employee_id: regReq.employee_id,
        p_work_date: regReq.work_date,
      });
      if (rpcRes?.error) {
        rpcFailed = true;
      }
    } catch {
      rpcFailed = true;
    }

    if (rpcFailed) {
      const { data: daySessions } = await db
        .from("attendance_sessions")
        .select("check_in_at, check_out_at")
        .eq("employee_id", regReq.employee_id)
        .eq("work_date", regReq.work_date)
        .not("check_out_at", "is", null);

      const computedMinutes =
        Array.isArray(daySessions) && daySessions.length > 0
          ? computeClosedSessionMinutes(daySessions)
          : computeClosedSessionMinutes([
              { check_in_at: regReq.requested_in, check_out_at: regReq.requested_out },
            ]);

      const fullTarget = Number(empRecord?.work_target_minutes || 480);
      const isSunday =
        /^\d{4}-\d{2}-\d{2}$/.test(String(regReq.work_date || "")) &&
        new Date(`${regReq.work_date}T00:00:00Z`).getUTCDay() === 0;
      const dayStatus =
        computedMinutes >= fullTarget - 15
          ? "present"
          : computedMinutes >= 240
            ? "half_day"
            : isSunday
              ? "weekend"
              : "absent";

      totalMinutes = computedMinutes;

      try {
        const dayUpsertPayload: Record<string, any> = {
          employee_id: regReq.employee_id,
          work_date: regReq.work_date,
          total_minutes: computedMinutes,
          status: dayStatus,
          updated_at: nowIso,
        };
        if (resolvedOrgId) {
          dayUpsertPayload.organization_id = resolvedOrgId;
        }
        await db.from("attendance_days").upsert(dayUpsertPayload, {
          onConflict: "employee_id,work_date",
        });
      } catch (dayErr) {
        console.warn("[Attendance Day Fallback Update via Regularization]:", dayErr);
      }
    } else {
      try {
        const { data: refreshedDay } = await db
          .from("attendance_days")
          .select("total_minutes")
          .eq("employee_id", regReq.employee_id)
          .eq("work_date", regReq.work_date)
          .maybeSingle();
        if (typeof refreshedDay?.total_minutes === "number") {
          totalMinutes = refreshedDay.total_minutes;
        }
      } catch {}
    }
  }

  // 8. Write audit log
  if (resolvedOrgId) {
    try {
      await db.from("audit_logs").insert({
        organization_id: resolvedOrgId,
        actor_id: actorId,
        action: action === "approve" ? "REGULARIZATION_APPROVED" : "REGULARIZATION_REJECTED",
        table_name: "regularization_requests",
        record_id: requestId,
        old_data: { status: regReq.status, day: existingDay },
        new_data: {
          status: targetStatus,
          review_note: trimmedNote,
          reviewed_by: actorId,
          reviewed_at: nowIso,
          ...(totalMinutes !== null ? { total_minutes: totalMinutes } : {}),
        },
      });
    } catch (auditErr) {
      console.warn("[Regularization Review Audit Error]:", auditErr);
    }
  }

  return {
    status: 200,
    body: {
      success: true,
      status: targetStatus,
      review_note: trimmedNote,
      total_minutes: totalMinutes,
      employee_id: regReq.employee_id,
      work_date: regReq.work_date,
      organization_id: resolvedOrgId,
    },
  };
}
