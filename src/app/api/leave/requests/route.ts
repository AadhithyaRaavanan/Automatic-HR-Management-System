import { NextRequest, NextResponse } from "next/server";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import {
  insertAuditLogSafe,
  loadZenXeaPolicyConfig,
  normalizeOrgRecordUuid,
} from "@/features/leave/policy-config";
import {
  deriveLeaveLedgerFromState,
  evaluateLeaveApplication,
  extractUnpaidLeaveUsage,
  isUnpaidLeaveCategory,
  listLeaveLedgerEntries,
  normalizeLeaveCategoryCode,
  recordLeaveLedgerEntry,
} from "@/features/leave/zenxea-leave-engine";
import { deduplicateLeaveBalances } from "@/features/leave/leave-balances";
import { getEmployeeWorkDate } from "@/lib/date/timezone";
import { notify } from "@/features/notifications/notify";
import {
  canViewTeamLeaveCalendar,
  isHrOrAdminRole,
  normalizeSystemRole,
  sanitizeLeaveRequestForViewer,
} from "@/features/leave/role-permissions";

export const dynamic = "force-dynamic";

function isMissingColumnError(err: any): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  return (
    code === "PGRST204" ||
    code === "42703" ||
    /column .* does not exist|schema cache/i.test(msg)
  );
}

async function resolveEmployeeContext(
  db: any,
  userId: string,
  fallbackRole = "employee",
  fallbackOrgId: string | null = null
) {
  // Gracefully query employee columns across possible schema variations
  let emp: any = null;
  const colsToTry = [
    "id, organization_id, full_name, email, manager_id, timezone, joining_date, hire_date",
    "id, organization_id, full_name, email, manager_id, timezone, hire_date",
    "id, organization_id, full_name, email, manager_id, timezone",
    "id, organization_id, full_name, email",
  ];
  for (const cols of colsToTry) {
    try {
      const res = await db.from("employees").select(cols).eq("id", userId).maybeSingle();
      if (!res?.error) {
        emp = res?.data || null;
        break;
      }
      if (!isMissingColumnError(res.error)) break;
    } catch {
      break;
    }
  }

  let member: any = null;
  try {
    const res = await db
      .from("organization_members")
      .select("role, organization_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (!res?.error) member = res?.data || null;
  } catch {}

  let userRoleRow: any = null;
  if (!member?.role) {
    try {
      const res = await db
        .from("user_roles")
        .select("role")
        .eq("user_id", userId)
        .maybeSingle();
      if (!res?.error) userRoleRow = res?.data || null;
    } catch {}
  }

  return {
    employee: emp,
    role: String(member?.role || userRoleRow?.role || fallbackRole || "employee").toLowerCase(),
    organizationId:
      fallbackOrgId ||
      emp?.organization_id ||
      member?.organization_id ||
      null,
  };
}

function getDbClients(db: any, userDb: any) {
  return [db, userDb].filter((c) => c && typeof c.from === "function");
}

async function runFirstNonEmpty<T>(
  clients: any[],
  fn: (client: any) => Promise<T[] | null>
): Promise<T[]> {
  for (const client of clients) {
    try {
      const rows = await fn(client);
      if (Array.isArray(rows) && rows.length > 0) {
        return rows;
      }
    } catch {}
  }
  return [];
}

export async function GET(request: NextRequest) {
  const authCheck = await requireApprovedUser(request);
  if ("response" in authCheck) {
    return authCheck.response;
  }

  try {
    const db = (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
    const userDb = (authCheck as any).supabase;
    const clients = getDbClients(db, userDb);
    const { searchParams } = new URL(request.url);
    const view = searchParams.get("view") || "ledger";
    const requestedEmployeeId = searchParams.get("employeeId");
    const selfOnly = searchParams.get("selfOnly") === "true";
    const scope = searchParams.get("scope") || "self";
    const statusFilter = searchParams.get("status") || "all";
    const { employee: callerEmployee, role: rawRole, organizationId } = await resolveEmployeeContext(
      db,
      authCheck.userId,
      String((authCheck as any).role || "employee"),
      (authCheck as any).organizationId || null
    );
    const role = normalizeSystemRole(rawRole);
    const isHrOrAdmin = isHrOrAdminRole(role);
    const isLeader = role === "manager" || role === "team_lead";
    const orgId = normalizeOrgRecordUuid(organizationId);
    if (!orgId) {
      return NextResponse.json(
        { error: "Forbidden: Active organization context is required." },
        { status: 403 }
      );
    }

    if (view === "types") {
      const leaveTypes = await runFirstNonEmpty(clients, async (client) => {
        const res = await client
          .from("leave_types")
          .select("*")
          .eq("organization_id", orgId)
          .eq("is_active", true)
          .order("name");
        if (!res?.error) {
          return Array.isArray(res?.data) ? res.data : [];
        }
        if (isMissingColumnError(res.error)) {
          const fallback = await client
            .from("leave_types")
            .select("*")
            .eq("is_active", true)
            .order("name");
          return !fallback?.error && Array.isArray(fallback?.data) ? fallback.data : [];
        }
        return [];
      });
      return NextResponse.json({ leaveTypes });
    }

    if (view === "policies") {
      const policies = await runFirstNonEmpty(clients, async (client) => {
        const res = await client
          .from("leave_policies")
          .select("*, leave_types:leave_type_id (*)")
          .eq("organization_id", orgId)
          .order("created_at");
        if (!res?.error) {
          return Array.isArray(res?.data) ? res.data : [];
        }
        if (isMissingColumnError(res.error)) {
          const fallback = await client
            .from("leave_policies")
            .select("*, leave_types:leave_type_id (*)")
            .order("created_at");
          return !fallback?.error && Array.isArray(fallback?.data) ? fallback.data : [];
        }
        return [];
      });
      return NextResponse.json({ policies });
    }

    if (view === "balances") {
      const targetEmployeeId =
        !isHrOrAdmin || selfOnly
          ? authCheck.userId
          : requestedEmployeeId || null;

      const rawBalances = await runFirstNonEmpty<any>(clients, async (client) => {
        let q = client
          .from("leave_balances")
          .select("*, leave_types:leave_type_id (*)")
          .eq("organization_id", orgId);
        if (targetEmployeeId) {
          q = q.eq("employee_id", targetEmployeeId);
        }
        const res = await q;
        if (!res?.error) {
          return Array.isArray(res?.data) ? res.data : [];
        }
        return [];
      });

      const activeRows = rawBalances.filter(
        (row: any) => row?.leave_types?.is_active !== false
      );
      const balances =
        selfOnly || targetEmployeeId
          ? deduplicateLeaveBalances(activeRows)
          : activeRows;
      return NextResponse.json({ balances });
    }

    if (view === "requests" || view === "team_calendar") {
      const config = await loadZenXeaPolicyConfig(
        db,
        organizationId,
        (authCheck as any).supabase
      );

      // Resolve viewer's team/department relationships gracefully for Section 6 scoping
      const directReportIds = new Set<string>();
      const teamMemberIds = new Set<string>();
      const deptMemberIds = new Set<string>();
      let callerDeptId: string | null = callerEmployee?.department_id || null;

      if (!isHrOrAdmin) {
        try {
          const { data: reports } = await db
            .from("employees")
            .select("id")
            .eq("organization_id", orgId)
            .eq("manager_id", authCheck.userId);
          for (const r of reports || []) {
            if (r?.id) directReportIds.add(r.id);
          }
        } catch {}

        try {
          if (!callerDeptId) {
            const { data: selfEmp } = await db
              .from("employees")
              .select("department_id")
              .eq("id", authCheck.userId)
              .maybeSingle();
            callerDeptId = selfEmp?.department_id || null;
          }
          if (callerDeptId) {
            const { data: deptPeers } = await db
              .from("employees")
              .select("id")
              .eq("organization_id", orgId)
              .eq("department_id", callerDeptId);
            for (const p of deptPeers || []) {
              if (p?.id) deptMemberIds.add(p.id);
            }
          }
        } catch {}

        try {
          const { data: myTeams } = await db
            .from("teams")
            .select("id, team_lead_id")
            .eq("organization_id", orgId)
            .eq("team_lead_id", authCheck.userId);
          const ledTeamIds = (myTeams || []).map((t: any) => t.id).filter(Boolean);
          const { data: memberships } = await db
            .from("team_members")
            .select("team_id, employee_id")
            .eq("employee_id", authCheck.userId);
          const peerTeamIds = Array.from(
            new Set([
              ...ledTeamIds,
              ...((memberships || []).map((m: any) => m.team_id).filter(Boolean)),
            ])
          );
          if (peerTeamIds.length > 0) {
            const { data: peers } = await db
              .from("team_members")
              .select("employee_id")
              .in("team_id", peerTeamIds);
            for (const m of peers || []) {
              if (m?.employee_id) teamMemberIds.add(m.employee_id);
            }
          }
        } catch {}
      }

      const fetchOrgWideForTeamOrCalendar =
        view === "team_calendar" ||
        isHrOrAdmin ||
        (isLeader && scope === "team" && !selfOnly);

      const targetEmployeeId =
        view === "team_calendar"
          ? requestedEmployeeId || null
          : selfOnly || (!isHrOrAdmin && !fetchOrgWideForTeamOrCalendar && !requestedEmployeeId)
            ? authCheck.userId
            : requestedEmployeeId || null;

      const rawRequests = await runFirstNonEmpty(clients, async (client) => {
        const selectsToTry = [
          "*, leave_types:leave_type_id (*), employees:employee_id (id, full_name, email, department_id)",
          "*, leave_types:leave_type_id (*), employees:employee_id (id, full_name, email)",
          "*, leave_types:leave_type_id (*)",
          "*",
        ];
        for (const selectExpr of selectsToTry) {
          let q = client
            .from("leave_requests")
            .select(selectExpr)
            .eq("organization_id", orgId)
            .order("created_at", { ascending: false })
            .limit(200);
          if (targetEmployeeId) {
            q = q.eq("employee_id", targetEmployeeId);
          }
          if (statusFilter && statusFilter !== "all") {
            q = q.eq("status", statusFilter);
          } else if (view === "team_calendar") {
            q = q.in("status", ["approved", "pending"]);
          }
          const res = await q;
          if (!res?.error) {
            return Array.isArray(res?.data) ? res.data : [];
          }
          if (
            !isMissingColumnError(res.error) &&
            res.error?.code !== "PGRST200"
          ) {
            return [];
          }
        }
        return [];
      });

      const scopedRequests = (rawRequests || [])
        .filter((req: any) => {
          const empId = String(req?.employee_id || "");
          if (!empId) return false;
          if (empId === authCheck.userId || isHrOrAdmin) return true;

          const isDirectReport = directReportIds.has(empId);
          const sameTeam = teamMemberIds.has(empId);
          const sameDepartment =
            deptMemberIds.has(empId) ||
            Boolean(callerDeptId && req?.employees?.department_id === callerDeptId);

          if (view === "team_calendar") {
            return canViewTeamLeaveCalendar({
              viewerRole: role,
              viewerId: authCheck.userId,
              targetEmployeeId: empId,
              isDirectReport,
              sameDepartment,
              sameTeam,
              config,
            });
          }

          if (role === "manager") {
            return isDirectReport || sameDepartment;
          }
          if (role === "team_lead") {
            return isDirectReport || sameTeam;
          }
          // Regular employees querying view=requests never receive peer leave requests
          return false;
        })
        .map((req: any) => {
          const empId = String(req?.employee_id || "");
          const isDirectApprover =
            (role === "manager" &&
              (directReportIds.has(empId) || deptMemberIds.has(empId))) ||
            (role === "team_lead" &&
              (directReportIds.has(empId) || teamMemberIds.has(empId)));

          return sanitizeLeaveRequestForViewer({
            request: req,
            viewerRole: role,
            viewerId: authCheck.userId,
            isDirectApprover,
            config,
          });
        });

      return NextResponse.json({
        requests: scopedRequests,
        ...(view === "team_calendar"
          ? { teamCalendarSharingMode: config.teamCalendarSharingMode }
          : {}),
      });
    }

    if (view === "ledger") {
      const targetEmployeeId = isHrOrAdmin
        ? requestedEmployeeId || null
        : authCheck.userId;

      const auditEntries = await listLeaveLedgerEntries(db, {
        organizationId,
        employeeId: targetEmployeeId,
        limit: 120,
        fallbackDb: userDb,
      });

      // Also gather balances, adjustments, and requests (via db or userDb) so ledger
      // stays complete even when audit_logs is permission-restricted or historically missing.
      let balances: any[] = [];
      let requests: any[] = [];
      let adjustments: any[] = [];

      for (const client of clients) {
        if (balances.length === 0) {
          try {
            let bq = client
              .from("leave_balances")
              .select("*, leave_types:leave_type_id (code, name, is_paid)")
              .eq("organization_id", orgId);
            if (targetEmployeeId) bq = bq.eq("employee_id", targetEmployeeId);
            const bRes = await bq;
            if (!bRes?.error && Array.isArray(bRes?.data)) balances = bRes.data;
          } catch {}
        }
        if (requests.length === 0) {
          try {
            let rq = client
              .from("leave_requests")
              .select("*, leave_types:leave_type_id (code, name, is_paid)")
              .eq("organization_id", orgId)
              .order("created_at", { ascending: false })
              .limit(120);
            if (targetEmployeeId) rq = rq.eq("employee_id", targetEmployeeId);
            const rRes = await rq;
            if (!rRes?.error && Array.isArray(rRes?.data)) requests = rRes.data;
          } catch {}
        }
        if (adjustments.length === 0) {
          try {
            let aq = client
              .from("leave_balance_adjustments")
              .select("*")
              .eq("organization_id", orgId)
              .order("created_at", { ascending: false })
              .limit(120);
            if (targetEmployeeId) aq = aq.eq("employee_id", targetEmployeeId);
            const aRes = await aq;
            if (!aRes?.error && Array.isArray(aRes?.data)) adjustments = aRes.data;
          } catch {}
        }
      }

      const entries = deriveLeaveLedgerFromState({
        balances,
        requests,
        adjustments,
        existingEntries: auditEntries,
        employeeId: targetEmployeeId,
      });
      const unpaidUsage = extractUnpaidLeaveUsage(requests, targetEmployeeId);

      return NextResponse.json({ entries, unpaidUsage });
    }

    const config = await loadZenXeaPolicyConfig(
      db,
      organizationId,
      (authCheck as any).supabase
    );
    return NextResponse.json({ config });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load leave metadata" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const authCheck = await requireApprovedUser(request);
  if ("response" in authCheck) {
    return authCheck.response;
  }

  try {
    const db = (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
    const body = await request.json().catch(() => ({}));
    const leaveTypeId = String(body.leaveTypeId || "").trim();
    const startDate = String(body.startDate || "").slice(0, 10);
    const endDate = String(body.endDate || "").slice(0, 10);
    const dayPart = (body.dayPart || "full") as "full" | "first_half" | "second_half";
    const reason = String(body.reason || "").trim();

    if (!leaveTypeId || !startDate || !endDate || reason.length < 3) {
      return NextResponse.json(
        { error: "Leave type, valid date range, and reason (min 3 chars) are required." },
        { status: 400 }
      );
    }

    const idempotencyKey =
      request.headers.get("Idempotency-Key") ||
      request.headers.get("x-idempotency-key") ||
      (typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : null);

    const { employee, organizationId } = await resolveEmployeeContext(
      db,
      authCheck.userId,
      String((authCheck as any).role || "employee"),
      (authCheck as any).organizationId || null
    );
    const orgId = normalizeOrgRecordUuid(organizationId);
    if (!orgId) {
      return NextResponse.json(
        { error: "Forbidden: Active organization context is required." },
        { status: 403 }
      );
    }
    const effectiveTz = employee?.timezone && employee.timezone !== "UTC" ? employee.timezone : "Asia/Kolkata";
    const referenceLocalDate = getEmployeeWorkDate(effectiveTz);

    if (idempotencyKey) {
      try {
        const { data: existingIdemp } = await db
          .from("leave_requests")
          .select("*")
          .eq("organization_id", orgId)
          .eq("employee_id", authCheck.userId)
          .eq("idempotency_key", idempotencyKey)
          .maybeSingle();
        if (existingIdemp) {
          return NextResponse.json({
            success: true,
            idempotent_replay: true,
            request_id: existingIdemp.id,
            request: existingIdemp,
          });
        }
      } catch {}
    }

    const [config, directLeaveTypeRes, holidaysRes, existingReqsRes] = await Promise.all([
      loadZenXeaPolicyConfig(db, orgId),
      db
        .from("leave_types")
        .select("id, code, name")
        .eq("id", leaveTypeId)
        .eq("organization_id", orgId)
        .maybeSingle(),
      db
        .from("holidays")
        .select("date, name")
        .eq("organization_id", orgId)
        .eq("is_active", true),
      db
        .from("leave_requests")
        .select("id, leave_type_id, start_date, end_date, day_part, total_days, status")
        .eq("organization_id", orgId)
        .eq("employee_id", authCheck.userId)
        .in("status", ["pending", "approved"]),
    ]);

    let leaveType = directLeaveTypeRes?.data || null;
    if (!leaveType) {
      const mockCodeById: Record<string, string> = {
        "00000000-0000-0000-0000-000000000001": "CL",
        "00000000-0000-0000-0000-000000000002": "SL",
        "00000000-0000-0000-0000-000000000003": "EL",
      };
      const requestedCode = String(body.leaveTypeCode || mockCodeById[leaveTypeId] || "")
        .trim()
        .toUpperCase();
      if (requestedCode) {
        const { data: byCode } = await db
          .from("leave_types")
          .select("id, code, name")
          .eq("organization_id", orgId)
          .ilike("code", requestedCode)
          .maybeSingle();
        leaveType = byCode || null;
        if (!leaveType) {
          const defaultNames: Record<string, string> = {
            CL: "Casual Leave",
            SL: "Sick Leave",
            EL: "Earned Leave",
          };
          const { data: insertedType } = await db
            .from("leave_types")
            .insert({
              organization_id: orgId,
              code: requestedCode,
              name: defaultNames[requestedCode] || `${requestedCode} Leave`,
              is_paid: true,
              is_active: true,
            })
            .select("id, code, name")
            .single();
          if (insertedType) leaveType = insertedType;
        }
      }
    }

    if (!leaveType) {
      return NextResponse.json({ error: "Selected leave type not found." }, { status: 404 });
    }

    const resolvedLeaveTypeId = leaveType.id || leaveTypeId;
    const balancesRes = await db
      .from("leave_balances")
      .select("*, leave_types:leave_type_id (code, name)")
      .eq("employee_id", authCheck.userId)
      .eq("leave_type_id", resolvedLeaveTypeId);

    const categoryCode = normalizeLeaveCategoryCode(leaveType.code);
    const existingRequests = (existingReqsRes?.data || []) as any[];

    // Reject overlapping leave dates on the same day / half-day slot
    for (const existing of existingRequests) {
      const overlapsDate = !(endDate < existing.start_date || startDate > existing.end_date);
      if (!overlapsDate) continue;
      const isSingleSameDay =
        startDate === endDate &&
        existing.start_date === existing.end_date &&
        startDate === existing.start_date;
      if (isSingleSameDay && dayPart !== "full" && existing.day_part !== "full" && dayPart !== existing.day_part) {
        continue; // First-half and second-half are compatible on the same date
      }
      return NextResponse.json(
        {
          error: `Leave dates overlap with an existing ${existing.status} request (${existing.start_date} to ${existing.end_date}).`,
        },
        { status: 409 }
      );
    }

    const dedupBalances = deduplicateLeaveBalances((balancesRes?.data || []) as any[]);
    const balanceRow = dedupBalances[0] || null;
    const pendingDaysForType = existingRequests
      .filter((r) => r.status === "pending" && r.leave_type_id === resolvedLeaveTypeId)
      .reduce((acc, r) => acc + Number(r.total_days || 0), 0);

    const existingYearElRequests = existingRequests.filter(
      (r) => r.leave_type_id === resolvedLeaveTypeId
    );

    const evaluation = evaluateLeaveApplication({
      categoryCode,
      startDate,
      endDate,
      dayPart,
      holidays: (holidaysRes?.data || []) as Array<{ date: string }>,
      joiningDate: employee?.joining_date || employee?.hire_date || null,
      referenceLocalDate,
      existingYearElRequests,
      balanceRow,
      pendingDays: pendingDaysForType,
      config,
    });

    if (!evaluation.allowed) {
      return NextResponse.json(
        { error: evaluation.blockingErrors[0], evaluation },
        { status: 400 }
      );
    }

    const insertPayload: Record<string, any> = {
      organization_id: orgId,
      employee_id: authCheck.userId,
      leave_type_id: resolvedLeaveTypeId,
      start_date: startDate,
      end_date: endDate,
      day_part: dayPart,
      total_days: evaluation.deductibleDays,
      reason,
      status: "pending",
      policy_flags: evaluation.flags,
      ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    };

    const userDb = (authCheck as any).supabase;
    let activeDb = db;
    let createdReq: any = null;
    let insertError: any = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await activeDb
        .from("leave_requests")
        .insert(insertPayload)
        .select()
        .single();
      createdReq = res.data;
      insertError = res.error;
      if (!insertError) break;

      const errCode = String(insertError.code || "");
      const errMsg = String(insertError.message || "");
      if (
        activeDb === db &&
        userDb &&
        (errCode === "42501" ||
          errCode === "SUPABASE_ADMIN_NOT_CONFIGURED" ||
          /permission denied|not properly configured/i.test(errMsg))
      ) {
        activeDb = userDb;
        continue;
      }

      if (!isMissingColumnError(insertError)) break;
      const colMatch =
        errMsg.match(/Could not find the '([^']+)' column/i) ||
        errMsg.match(/column (?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"? does not exist/i);
      const missingCol = colMatch?.[1];
      if (missingCol && missingCol in insertPayload && !["employee_id", "leave_type_id", "start_date", "end_date", "total_days"].includes(missingCol)) {
        delete insertPayload[missingCol];
        continue;
      }
      delete insertPayload.policy_flags;
    }

    // Ensure DB triggers or defaults never overwrite multi-day deductible day counts with 1
    if (
      !insertError &&
      createdReq?.id &&
      Number(createdReq.total_days) !== evaluation.deductibleDays
    ) {
      try {
        const { data: repaired } = await activeDb
          .from("leave_requests")
          .update({ total_days: evaluation.deductibleDays })
          .eq("id", createdReq.id)
          .select()
          .single();
        if (repaired) {
          createdReq = repaired;
        } else {
          createdReq = { ...createdReq, total_days: evaluation.deductibleDays };
        }
      } catch {
        createdReq = { ...createdReq, total_days: evaluation.deductibleDays };
      }
    }

    if (insertError || !createdReq) {
      return NextResponse.json(
        { error: insertError?.message || "Failed to submit leave request" },
        { status: 500 }
      );
    }

    // Preserve policy flags / audit entry reliably in audit_logs (never overwrites history)
    await insertAuditLogSafe(db, {
      organization_id: orgId,
      actor_id: authCheck.userId,
      action: "LEAVE_REQUEST_SUBMITTED",
      table_name: "leave_requests",
      record_id: createdReq.id,
      new_data: {
        request_id: createdReq.id,
        employee_id: authCheck.userId,
        category_code: categoryCode,
        start_date: startDate,
        end_date: endDate,
        day_part: dayPart,
        deductible_days: evaluation.deductibleDays,
        excluded_weekly_off_days: evaluation.excludedWeeklyOffDays,
        excluded_holiday_days: evaluation.excludedHolidayDays,
        is_retrospective: evaluation.isRetrospective,
        flags: evaluation.flags,
      },
    });

    // Notify manager/HR non-blockingly
    try {
      const { data: hrUsers } = await db
        .from("organization_members")
        .select("user_id")
        .in("role", ["hr", "admin"])
        .eq("status", "active");
      const targets = Array.from(
        new Set(
          [employee?.manager_id, ...(hrUsers || []).map((u: any) => u.user_id)].filter(
            (id) => id && id !== authCheck.userId
          )
        )
      ) as string[];
      if (targets.length > 0) {
        const empName = employee?.full_name || "Employee";
        await notify({
          userIds: targets,
          type: "leave_submitted",
          typeGroup: "leave",
          title: `New ${categoryCode} Request: ${empName}`,
          body: `${empName} applied for ${evaluation.deductibleDays}d ${categoryCode} (${startDate} to ${endDate}).`,
          link: "/hr/leave",
          entityType: "leave_requests",
          entityId: createdReq.id,
          actorId: authCheck.userId,
        });
      }
    } catch {}

    return NextResponse.json({
      success: true,
      request_id: createdReq.id,
      request: createdReq,
      evaluation,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to create leave request" },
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
    const body = await request.json().catch(() => ({}));
    const requestId = String(body.requestId || "").trim();
    const reason = String(body.reason || "Cancelled by employee").trim();

    if (!requestId) {
      return NextResponse.json({ error: "requestId is required" }, { status: 400 });
    }

    const [{ role, organizationId }, { data: leaveReq, error: reqErr }] = await Promise.all([
      resolveEmployeeContext(
        db,
        authCheck.userId,
        String((authCheck as any).role || "employee"),
        (authCheck as any).organizationId || null
      ),
      db
        .from("leave_requests")
        .select("*, leave_types:leave_type_id (code, name, is_paid)")
        .eq("id", requestId)
        .maybeSingle(),
    ]);

    if (reqErr || !leaveReq) {
      return NextResponse.json({ error: "Leave request not found" }, { status: 404 });
    }

    const callerOrgId = normalizeOrgRecordUuid(organizationId);
    if (leaveReq.organization_id && callerOrgId && leaveReq.organization_id !== callerOrgId) {
      return NextResponse.json(
        { error: "Forbidden: Leave request belongs to another organization." },
        { status: 403 }
      );
    }

    const isHrOrAdmin = role === "hr" || role === "admin";
    const isOwner = leaveReq.employee_id === authCheck.userId;
    if (!isOwner && !isHrOrAdmin) {
      return NextResponse.json(
        { error: "Forbidden: you cannot cancel another employee's leave request." },
        { status: 403 }
      );
    }

    if (leaveReq.status !== "pending" && leaveReq.status !== "approved") {
      return NextResponse.json(
        { error: `Cannot cancel a leave request that is already ${leaveReq.status}.` },
        { status: 409 }
      );
    }

    const orgId = normalizeOrgRecordUuid(leaveReq.organization_id || organizationId);
    const config = await loadZenXeaPolicyConfig(db, orgId);

    if (leaveReq.status === "approved") {
      if (config.postApprovalCancellationMode === "disallow") {
        return NextResponse.json(
          { error: "Post-approval leave cancellation is disabled by organization policy." },
          { status: 403 }
        );
      }
      if (config.postApprovalCancellationMode === "hr_only" && !isHrOrAdmin) {
        return NextResponse.json(
          { error: "Only HR/Admin can cancel an already-approved leave request under policy." },
          { status: 403 }
        );
      }
    }

    // Atomic state transition prevents concurrent double-reversals
    const priorStatus = leaveReq.status;
    const nowIso = new Date().toISOString();
    const updatePayload: Record<string, any> = {
      status: "cancelled",
      cancelled_at: nowIso,
      review_note: leaveReq.review_note
        ? `${leaveReq.review_note} | Cancelled: ${reason}`
        : `Cancelled: ${reason}`,
    };

    let claimedRows: any[] | null = null;
    let claimErr: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await db
        .from("leave_requests")
        .update(updatePayload)
        .eq("id", requestId)
        .eq("status", priorStatus)
        .select("id");
      claimedRows = res.data;
      claimErr = res.error;
      if (!claimErr) break;
      if (!isMissingColumnError(claimErr)) break;
      delete updatePayload.cancelled_at;
    }

    if (claimErr) {
      return NextResponse.json({ error: claimErr.message }, { status: 500 });
    }
    if (!claimedRows || claimedRows.length === 0) {
      return NextResponse.json(
        { error: "Leave request status changed concurrently. Please refresh." },
        { status: 409 }
      );
    }

    let reversedDays = 0;

    // Reverse approved deduction ONCE with idempotency key (paid leave only)
    if (priorStatus === "approved") {
      const reversalKey = `leave_cancel_reversal:${requestId}`;
      const categoryCode = normalizeLeaveCategoryCode(leaveReq.leave_types?.code);
      const isUnpaid = isUnpaidLeaveCategory(categoryCode, leaveReq.leave_types?.is_paid);

      if (!isUnpaid) {
        const { data: rawBalances } = await db
          .from("leave_balances")
          .select("id, allocated, carried_forward, adjusted, used, period_start, period_end")
          .eq("organization_id", orgId)
          .eq("employee_id", leaveReq.employee_id)
          .eq("leave_type_id", leaveReq.leave_type_id);

        const balList = deduplicateLeaveBalances((rawBalances || []) as any[], leaveReq.start_date);
        const balanceRow = balList[0];

        if (balanceRow) {
          const beforeAvail = Math.max(
            0,
            Number(balanceRow.allocated || 0) +
              Number(balanceRow.carried_forward || 0) +
              Number(balanceRow.adjusted || 0) -
              Number(balanceRow.used || 0)
          );
          const days = Number(leaveReq.total_days || 0);
          const ledgerRes = await recordLeaveLedgerEntry(db, {
            dedupeKey: reversalKey,
            organizationId: orgId,
            employeeId: leaveReq.employee_id,
            leaveBalanceId: balanceRow.id,
            leaveTypeId: leaveReq.leave_type_id,
            leaveTypeCode: categoryCode,
            entryType: "cancellation_reversal",
            canonicalType: "reversal",
            delta: days,
            balanceBefore: beforeAvail,
            balanceAfter: beforeAvail + days,
            requestId,
            leaveRequestId: requestId,
            actorId: authCheck.userId,
            fromDate: leaveReq.start_date || null,
            toDate: leaveReq.end_date || null,
            days,
            reasonCode: "LEAVE_CANCELLED",
            operationId: `leave:${requestId}`,
            effectiveDate: leaveReq.start_date || null,
            postedDate: nowIso.slice(0, 10),
            reason: reason || "Cancelled approved leave",
          });

          if (!ledgerRes.duplicate) {
            const nextUsed = Math.max(0, Number(balanceRow.used || 0) - days);
            await db
              .from("leave_balances")
              .update({ used: nextUsed, updated_at: nowIso })
              .eq("id", balanceRow.id);
            reversedDays = days;

            try {
              const adjPayload = {
                organization_id: orgId,
                employee_id: leaveReq.employee_id,
                leave_type_id: leaveReq.leave_type_id,
                leave_balance_id: balanceRow.id,
                amount: days,
                reason: reason || "Cancelled approved leave",
                adjusted_by: authCheck.userId,
                idempotency_key: reversalKey,
              };
              const { error: adjErr } = await db.from("leave_balance_adjustments").insert({
                ...adjPayload,
                entry_type: "reversal",
                leave_type_code: categoryCode,
                from_date: leaveReq.start_date || null,
                to_date: leaveReq.end_date || null,
                days,
                leave_request_id: requestId,
                actor_id: authCheck.userId,
                reason_code: "LEAVE_CANCELLED",
                operation_id: `leave:${requestId}`,
                effective_date: leaveReq.start_date || null,
                posted_date: nowIso.slice(0, 10),
              });
              if (adjErr && /column .* does not exist|schema cache/i.test(String(adjErr.message || ""))) {
                await db.from("leave_balance_adjustments").insert(adjPayload);
              }
            } catch {}
          }
        }
      }

      // Recalculate attendance days safely
      try {
        const cur = new Date(`${leaveReq.start_date}T00:00:00Z`);
        const end = new Date(`${leaveReq.end_date}T00:00:00Z`);
        while (cur <= end) {
          const dStr = cur.toISOString().slice(0, 10);
          await db.rpc("recalculate_day", {
            p_employee_id: leaveReq.employee_id,
            p_work_date: dStr,
          });
          cur.setUTCDate(cur.getUTCDate() + 1);
        }
      } catch {}
    }

    await insertAuditLogSafe(db, {
      organization_id: orgId,
      actor_id: authCheck.userId,
      action: "LEAVE_REQUEST_CANCELLED",
      table_name: "leave_requests",
      record_id: requestId,
      old_data: { status: priorStatus },
      new_data: {
        status: "cancelled",
        reversed_days: reversedDays,
        reason,
      },
    });

    return NextResponse.json({
      success: true,
      reversed_days: reversedDays,
      prior_status: priorStatus,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to cancel leave request" },
      { status: 500 }
    );
  }
}
