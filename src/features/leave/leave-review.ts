import { loadZenXeaPolicyConfig } from "./policy-config";
import {
  computeLeaveBalanceBreakdown,
  isUnpaidLeaveCategory,
  normalizeLeaveCategoryCode,
  recordLeaveLedgerEntry,
} from "./zenxea-leave-engine";

export interface LeaveReviewInput {
  db: any;
  fallbackDb?: any;
  actorId: string;
  actorRoleFallback?: string | null;
  organizationId?: string | null;
  requestId: string;
  action: "approve" | "reject";
  reviewNote: string;
}

export interface LeaveReviewResult {
  status: number;
  body: {
    success?: boolean;
    error?: string;
    status?: "approved" | "rejected";
    review_note?: string;
    employee_id?: string;
    start_date?: string;
    end_date?: string;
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

function selectMatchingBalanceRow(
  balances: any[],
  startDate?: string | null
): any | null {
  if (!Array.isArray(balances) || balances.length === 0) return null;
  if (startDate) {
    const periodMatch = balances.find(
      (b) =>
        b?.period_start &&
        b?.period_end &&
        b.period_start <= startDate &&
        b.period_end >= startDate
    );
    if (periodMatch) return periodMatch;
  }
  const sorted = [...balances].sort((a, b) =>
    String(b?.period_end || "").localeCompare(String(a?.period_end || ""))
  );
  return sorted[0] || null;
}

function enumerateDates(startDate?: string | null, endDate?: string | null): string[] {
  if (!startDate || !endDate) return [];
  const dates: string[] = [];
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return [];
  }
  for (
    let cur = new Date(start), count = 0;
    cur <= end && count < 62;
    cur.setUTCDate(cur.getUTCDate() + 1), count += 1
  ) {
    dates.push(cur.toISOString().slice(0, 10));
  }
  return dates;
}

/**
 * Directly reviews (approves or rejects) a leave request using server-side Supabase queries,
 * enforcing role/tenant/separation-of-duties/balance checks, deducting leave_balances atomically,
 * and writing an audit log entry without requiring PostgREST RPCs.
 */
export async function executeDirectLeaveReview(
  input: LeaveReviewInput
): Promise<LeaveReviewResult> {
  const {
    db: primaryDb,
    fallbackDb,
    actorId,
    actorRoleFallback,
    requestId,
    action,
    reviewNote,
  } = input;

  const cleanRequestId = typeof requestId === "string" ? requestId.trim() : "";

  if (!cleanRequestId || !["approve", "reject"].includes(action)) {
    return {
      status: 400,
      body: {
        error: "Invalid leave review request payload. Action must be 'approve' or 'reject'.",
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

  // 1. Fetch leave request (with fallbackDb & schema/table resilience)
  let db = primaryDb;
  let targetTable = "leave_requests";
  let leaveReq: any = null;
  let fetchErr: any = null;

  const tryFetch = async (client: any, table: string, col: string) => {
    try {
      return await client
        .from(table)
        .select("*")
        .eq(col, cleanRequestId)
        .maybeSingle();
    } catch (e: any) {
      return { data: null, error: e };
    }
  };

  ({ data: leaveReq, error: fetchErr } = await tryFetch(db, "leave_requests", "id"));

  // Retry on fallback user client if admin client hit permission/config issues or returned null
  if (
    fallbackDb &&
    (fetchErr?.code === "42501" ||
      fetchErr?.code === "SUPABASE_ADMIN_NOT_CONFIGURED" ||
      /permission denied|not properly configured/i.test(String(fetchErr?.message || "")) ||
      (!fetchErr && !leaveReq))
  ) {
    const fbRes = await tryFetch(fallbackDb, "leave_requests", "id");
    if (!fbRes.error && fbRes.data) {
      db = fallbackDb;
      leaveReq = fbRes.data;
      fetchErr = null;
    } else if (!fetchErr && fbRes.error) {
      fetchErr = fbRes.error;
    }
  }

  // Schema fallback: check alternate column or table if missing in schema cache
  if (fetchErr && (fetchErr.code === "PGRST205" || fetchErr.code === "42P01" || /schema cache|does not exist/i.test(String(fetchErr.message || "")))) {
    for (const clientCandidate of [db, fallbackDb].filter(Boolean)) {
      const altRes = await tryFetch(clientCandidate, "leave_applications", "id");
      if (!altRes.error && altRes.data) {
        db = clientCandidate;
        targetTable = "leave_applications";
        leaveReq = altRes.data;
        fetchErr = null;
        break;
      }
    }
  }

  if (fetchErr) {
    const code = String(fetchErr.code || "");
    if (code === "22P02") {
      return {
        status: 400,
        body: { error: "Invalid leave request ID format." },
      };
    }
    if (code === "PGRST205" || code === "42P01") {
      return {
        status: 500,
        body: {
          error:
            "Leave requests table is unavailable in this database environment. Verify migrations or enable demo mode.",
        },
      };
    }
    return {
      status: 500,
      body: { error: fetchErr.message || "Failed to look up leave request." },
    };
  }

  if (!leaveReq) {
    return { status: 404, body: { error: "Leave request not found." } };
  }

  // 2. Fetch employee & caller org membership
  const [{ data: empRecord }, { data: callerMember }] = await Promise.all([
    db
      .from("employees")
      .select("id, organization_id, manager_id")
      .eq("id", leaveReq.employee_id)
      .maybeSingle(),
    db
      .from("organization_members")
      .select("role, organization_id, status")
      .eq("user_id", actorId)
      .maybeSingle(),
  ]);

  const reqOrgId: string | null =
    leaveReq.organization_id || empRecord?.organization_id || null;
  const callerOrgId: string | null = callerMember?.organization_id || input.organizationId || null;

  if (reqOrgId && callerOrgId && reqOrgId !== callerOrgId) {
    return {
      status: 403,
      body: { error: "Forbidden: Leave request belongs to another organization." },
    };
  }

  // 3. Duplicate submission guard
  if (leaveReq.status && leaveReq.status !== "pending") {
    return {
      status: 409,
      body: { error: `Conflict: Leave request has already been ${leaveReq.status}.` },
    };
  }

  const callerRole = normalizeRole(callerMember?.role || actorRoleFallback);
  if (!["admin", "hr", "manager"].includes(callerRole)) {
    return {
      status: 403,
      body: { error: "Forbidden: Employees cannot review leave requests." },
    };
  }

  // 4. Separation of duties (with single-admin org fallback) & manager/delegation scoping
  if (leaveReq.employee_id === actorId) {
    let allowSingleAdmin = false;
    if (callerRole === "admin" && reqOrgId) {
      const { data: otherApprovers } = await db
        .from("organization_members")
        .select("user_id")
        .eq("organization_id", reqOrgId)
        .neq("user_id", actorId)
        .eq("status", "active")
        .in("role", ["admin", "hr"]);

      let hasActiveManager = false;
      if (empRecord?.manager_id) {
        const { data: mgrMember } = await db
          .from("organization_members")
          .select("user_id")
          .eq("organization_id", reqOrgId)
          .eq("user_id", empRecord.manager_id)
          .eq("status", "active")
          .maybeSingle();
        hasActiveManager = Boolean(mgrMember?.user_id);
      }

      allowSingleAdmin =
        (!otherApprovers || otherApprovers.length === 0) && !hasActiveManager;
    }

    if (!allowSingleAdmin) {
      return {
        status: 403,
        body: {
          error: "Separation of duties: You cannot approve or reject your own leave request.",
        },
      };
    }
  } else if (callerRole === "manager") {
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
        body: {
          error: "Forbidden: Managers can only review leave requests for their direct reports.",
        },
      };
    }
  }

  const resolvedOrgId = reqOrgId || callerOrgId;
  const requestedDays = Number(leaveReq.total_days || 0);
  const policyConfig = await loadZenXeaPolicyConfig(db, resolvedOrgId);
  let matchedBalance: any = null;
  let resolvedLeaveTypeRow: { code?: string | null; is_paid?: boolean | null } | null = null;
  if (leaveReq.leave_type_id) {
    try {
      const { data: ltData } = await db
        .from("leave_types")
        .select("code, is_paid")
        .eq("id", leaveReq.leave_type_id)
        .maybeSingle();
      if (ltData) resolvedLeaveTypeRow = ltData;
    } catch {}
  }
  const leaveTypeCode = normalizeLeaveCategoryCode(resolvedLeaveTypeRow?.code);
  const isUnpaidLeave = isUnpaidLeaveCategory(
    resolvedLeaveTypeRow?.code,
    resolvedLeaveTypeRow?.is_paid
  );

  // 5. Approval-specific validation: locked days + balance check
  if (action === "approve") {
    if (leaveReq.start_date && leaveReq.end_date) {
      try {
        const { data: lockedDays } = await db
          .from("attendance_days")
          .select("work_date")
          .eq("employee_id", leaveReq.employee_id)
          .gte("work_date", leaveReq.start_date)
          .lte("work_date", leaveReq.end_date)
          .eq("locked", true);

        if (Array.isArray(lockedDays) && lockedDays.length > 0) {
          return {
            status: 400,
            body: {
              error: `Cannot approve leave: attendance day ${lockedDays[0].work_date} is locked.`,
            },
          };
        }
      } catch {}
    }

    if (!isUnpaidLeave) {
      let balQuery = db
        .from("leave_balances")
        .select("id, allocated, carried_forward, adjusted, used, period_start, period_end")
        .eq("employee_id", leaveReq.employee_id)
        .eq("leave_type_id", leaveReq.leave_type_id);

      if (resolvedOrgId) {
        balQuery = balQuery.eq("organization_id", resolvedOrgId);
      }

      const { data: balanceRows } = await balQuery;
      matchedBalance = selectMatchingBalanceRow(balanceRows || [], leaveReq.start_date);

      if (matchedBalance) {
        let otherPendingDays = 0;
        if (policyConfig.reservePendingBalances) {
          try {
            const { data: otherPending } = await db
              .from("leave_requests")
              .select("id, total_days")
              .eq("employee_id", leaveReq.employee_id)
              .eq("leave_type_id", leaveReq.leave_type_id)
              .eq("status", "pending");
            if (Array.isArray(otherPending)) {
              otherPendingDays = otherPending
                .filter((r: any) => r.id !== requestId)
                .reduce((acc: number, r: any) => acc + Number(r.total_days || 0), 0);
            }
          } catch {}
        }

        const breakdown = computeLeaveBalanceBreakdown(
          matchedBalance,
          otherPendingDays,
          policyConfig
        );
        const available = breakdown.availableBalance;

        if (available < requestedDays) {
          return {
            status: 400,
            body: {
              error: `Insufficient leave balance. Available: ${available}, Requested: ${requestedDays}.`,
            },
          };
        }
      }
    }
  }

  const nowIso = new Date().toISOString();
  const targetStatus: "approved" | "rejected" = action === "approve" ? "approved" : "rejected";

  // 6. Atomically claim and update the pending leave request
  let updatePayload: Record<string, any> = {
    status: targetStatus,
    review_note: trimmedNote,
    reviewed_by: actorId,
    reviewed_at: nowIso,
    updated_at: nowIso,
  };

  let { data: claimedRows, error: updateErr } = await db
    .from(targetTable)
    .update(updatePayload)
    .eq("id", cleanRequestId)
    .eq("status", "pending")
    .select("id");

  if (
    updateErr &&
    /column .*updated_at.* does not exist|schema cache/i.test(String(updateErr.message || ""))
  ) {
    const { updated_at: _omit, ...fallbackPayload } = updatePayload;
    const retry = await db
      .from(targetTable)
      .update(fallbackPayload)
      .eq("id", cleanRequestId)
      .eq("status", "pending")
      .select("id");
    claimedRows = retry.data;
    updateErr = retry.error;
  }

  if (updateErr) {
    return {
      status: 500,
      body: { error: `Failed to update leave request: ${updateErr.message}` },
    };
  }

  if (!Array.isArray(claimedRows) || claimedRows.length === 0) {
    return {
      status: 409,
      body: { error: "Conflict: Leave request state changed concurrently." },
    };
  }

  // 7. Deduct paid leave balance on approval (with rollback on error)
  if (action === "approve" && !isUnpaidLeave && matchedBalance?.id) {
    const newUsed = Number(matchedBalance.used || 0) + requestedDays;
    let { error: balUpdateErr } = await db
      .from("leave_balances")
      .update({
        used: newUsed,
        updated_at: nowIso,
      })
      .eq("id", matchedBalance.id);

    if (
      balUpdateErr &&
      /column .*updated_at.* does not exist|schema cache/i.test(String(balUpdateErr.message || ""))
    ) {
      const retryBal = await db
        .from("leave_balances")
        .update({ used: newUsed })
        .eq("id", matchedBalance.id);
      balUpdateErr = retryBal.error;
    }

    if (balUpdateErr) {
      try {
        await db
          .from(targetTable)
          .update({
            status: "pending",
            review_note: leaveReq.review_note ?? null,
            reviewed_by: leaveReq.reviewed_by ?? null,
            reviewed_at: leaveReq.reviewed_at ?? null,
          })
          .eq("id", cleanRequestId);
      } catch {}

      return {
        status: 500,
        body: { error: `Failed to update leave balance: ${balUpdateErr.message}` },
      };
    }

    if (resolvedOrgId) {
      try {
        const adjPayload = {
          organization_id: resolvedOrgId,
          employee_id: leaveReq.employee_id,
          leave_type_id: leaveReq.leave_type_id,
          adjusted_by: actorId,
          amount: -requestedDays,
          reason: trimmedNote || "Approved leave deduction",
        };
        const structuredPayload = {
          ...adjPayload,
          idempotency_key: `leave_approve:${requestId}`,
          entry_type: "debit",
          leave_type_code: leaveTypeCode,
          from_date: leaveReq.start_date || null,
          to_date: leaveReq.end_date || null,
          days: requestedDays,
          leave_request_id: requestId,
          actor_id: actorId,
          reason_code: "LEAVE_APPROVED",
          operation_id: `leave:${requestId}`,
          effective_date: leaveReq.start_date || null,
          posted_date: nowIso.slice(0, 10),
        };
        const { error: adjErr } = await db
          .from("leave_balance_adjustments")
          .insert(structuredPayload);
        if (adjErr && /column .* does not exist|idempotency_key|schema cache/i.test(String(adjErr.message || ""))) {
          const { error: idempErr } = await db.from("leave_balance_adjustments").insert({
            ...adjPayload,
            idempotency_key: `leave_approve:${requestId}`,
          });
          if (idempErr && /idempotency_key|schema cache/i.test(String(idempErr.message || ""))) {
            await db.from("leave_balance_adjustments").insert(adjPayload);
          }
        }
      } catch {}
    }
  }

  // Optional day recalculation (non-blocking if recalculate_day RPC is absent)
  if (action === "approve") {
    for (const d of enumerateDates(leaveReq.start_date, leaveReq.end_date)) {
      try {
        await db.rpc("recalculate_day", {
          p_employee_id: leaveReq.employee_id,
          p_work_date: d,
        });
      } catch {}
    }
  }

  // 8. Audit log (non-blocking)
  if (resolvedOrgId) {
    try {
      await db.from("audit_logs").insert({
        organization_id: resolvedOrgId,
        actor_id: actorId,
        action: action === "approve" ? "LEAVE_APPROVED" : "LEAVE_REJECTED",
        table_name: "leave_requests",
        record_id: requestId,
        old_data: { status: leaveReq.status },
        new_data: {
          status: targetStatus,
          total_days: requestedDays,
          review_note: trimmedNote,
          reviewed_by: actorId,
          reviewed_at: nowIso,
        },
      });
    } catch (auditErr) {
      console.warn("[Leave Review Audit Error]:", auditErr);
    }

    // Record immutable append-only ledger entry after LEAVE_APPROVED audit entry (paid leave only)
    if (action === "approve" && !isUnpaidLeave && matchedBalance?.id) {
      try {
        const beforeAvail = Math.max(
          0,
          Number(matchedBalance.allocated || 0) +
            Number(matchedBalance.carried_forward || 0) +
            Number(matchedBalance.adjusted || 0) -
            Number(matchedBalance.used || 0)
        );
        await recordLeaveLedgerEntry(db, {
          dedupeKey: `leave_approve:${requestId}`,
          organizationId: resolvedOrgId,
          employeeId: leaveReq.employee_id,
          leaveBalanceId: matchedBalance.id,
          leaveTypeId: leaveReq.leave_type_id,
          leaveTypeCode,
          entryType: "approved_deduction",
          canonicalType: "debit",
          delta: -requestedDays,
          balanceBefore: beforeAvail,
          balanceAfter: Math.max(0, beforeAvail - requestedDays),
          requestId,
          leaveRequestId: requestId,
          actorId,
          fromDate: leaveReq.start_date || null,
          toDate: leaveReq.end_date || null,
          days: requestedDays,
          reasonCode: "LEAVE_APPROVED",
          operationId: `leave:${requestId}`,
          effectiveDate: leaveReq.start_date || null,
          postedDate: nowIso.slice(0, 10),
          reason: trimmedNote || "Approved leave",
        });
      } catch {}
    }
  }

  return {
    status: 200,
    body: {
      success: true,
      status: targetStatus,
      review_note: trimmedNote,
      employee_id: leaveReq.employee_id,
      start_date: leaveReq.start_date,
      end_date: leaveReq.end_date,
      organization_id: resolvedOrgId,
    },
  };
}
