import { NextRequest, NextResponse } from "next/server";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import { isDemoModeEnabled } from "@/lib/config/demo";
import { getVerifiedEmployeeBirthdays } from "@/features/notifications/birthdays";
import { resolveSessionDateKey } from "@/features/attendance/session-intervals";
import { getEmployeeWorkDate } from "@/lib/date/timezone";
import { DEFAULT_MAX_BREAK_MINUTES, parseNoteBreaks } from "@/features/attendance/break-note";
import { resolveOrgMaxBreakMinutes } from "@/features/attendance/break-timeout";
import {
  getStoredAttendanceSessions,
  getStoredAttendanceDays,
  getStoredUsers,
} from "@/lib/storage/demo-store";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const authResult = await resolveTenantCaller(request, { requireAal2ForPrivileged: false });
    if ("response" in authResult) {
      return authResult.response;
    }

    const { user, context } = authResult;
    const callerRole = context.role;
    const orgId = context.organizationId;
    const adminClient = (getAdminClient() || supabaseAdmin) as any;

    // 3. Parse query parameters
    const { searchParams } = new URL(request.url);
    const now = new Date();
    const month = parseInt(searchParams.get("month") || String(now.getMonth() + 1), 10);
    const year = parseInt(searchParams.get("year") || String(now.getFullYear()), 10);
    const requestedEmpId = searchParams.get("employeeId") || user.id;

    // Verify target employee belongs to caller's organization
    const { data: targetEmp } = await adminClient
      .from("employees")
      .select("id, email, organization_id, department_id, manager_id")
      .eq("id", requestedEmpId)
      .eq("organization_id", orgId)
      .maybeSingle();

    if (!targetEmp) {
      return NextResponse.json({ error: "Employee not found in your organization." }, { status: 404 });
    }

    // 4. Resolve manager's department or reports within organization
    let managerDeptId: string | null = null;
    let managerReportIds: string[] = [];

    if (callerRole === "manager") {
      const { data: callerEmp } = await adminClient
        .from("employees")
        .select("id, department_id")
        .eq("id", user.id)
        .eq("organization_id", orgId)
        .maybeSingle();

      managerDeptId = callerEmp?.department_id || null;

      const { data: directReports } = await adminClient
        .from("employees")
        .select("id")
        .eq("organization_id", orgId)
        .eq("manager_id", user.id);

      managerReportIds = (directReports || []).map((r: any) => r.id);
    }

    // 5. Access control for requested employee's attendance
    const isSelf = requestedEmpId === user.id;
    const isPrivileged = callerRole === "admin" || callerRole === "hr";
    const isManagerAuthorized =
      callerRole === "manager" &&
      (isSelf ||
        managerReportIds.includes(requestedEmpId) ||
        (managerDeptId && targetEmp.department_id === managerDeptId));

    if (!isSelf && !isPrivileged && !isManagerAuthorized) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to view this employee's attendance." },
        { status: 403 }
      );
    }

    const targetEmpId = requestedEmpId;

    // 4b. Resolve auth users & active organization members to link employees.id <-> auth.users.id (user_id)
    let { data: allOrgMembers, error: orgMembersErr } = await adminClient
      .from("organization_members")
      .select("user_id, role, status")
      .eq("organization_id", orgId);

    if (orgMembersErr) {
      const fallbackRoles = await adminClient
        .from("organization_members")
        .select("user_id, role")
        .eq("organization_id", orgId);
      allOrgMembers = fallbackRoles.data;
    }

    const emailToAuthId = new Map<string, string>();
    const authIdToEmail = new Map<string, string>();
    try {
      const { data: authUsersData } = await adminClient.auth.admin.listUsers({
        page: 1,
        perPage: 1000,
      });
      for (const au of authUsersData?.users || []) {
        if (au?.id && au?.email) {
          const em = String(au.email).trim().toLowerCase();
          emailToAuthId.set(em, au.id);
          authIdToEmail.set(au.id, em);
        }
      }
    } catch {
      // non-fatal if auth admin list is unavailable
    }

    const roleLookup = new Map<string, string>();
    const activeMemberById = new Map<string, { user_id: string; role: string }>();
    const activeMemberByEmail = new Map<string, { user_id: string; role: string }>();
    const excludedMemberIds = new Set<string>();

    for (const m of allOrgMembers || []) {
      if (!m?.user_id) continue;
      const roleStr = String(m.role || "employee").toLowerCase();
      const st = String(m.status || "").toLowerCase();
      roleLookup.set(m.user_id, roleStr);
      if (st === "inactive" || st === "suspended" || st === "removed" || st === "terminated") {
        excludedMemberIds.add(m.user_id);
        continue;
      }
      activeMemberById.set(m.user_id, { user_id: m.user_id, role: roleStr });
      const em = authIdToEmail.get(m.user_id);
      if (em) {
        activeMemberByEmail.set(em, { user_id: m.user_id, role: roleStr });
      }
    }

    // Resolve all possible employee_id values (employees.id and linked auth user_id) for targetEmpId
    const targetCandidateIdSet = new Set<string>([targetEmpId]);
    const targetEmailFromRow = String((targetEmp as any).email || "").trim().toLowerCase();
    if (targetEmailFromRow && emailToAuthId.has(targetEmailFromRow)) {
      targetCandidateIdSet.add(emailToAuthId.get(targetEmailFromRow)!);
    }
    const targetAuthEmail = authIdToEmail.get(targetEmpId);
    if (targetAuthEmail) {
      const { data: empByEmail } = await adminClient
        .from("employees")
        .select("id")
        .eq("organization_id", orgId)
        .ilike("email", targetAuthEmail)
        .maybeSingle();
      if (empByEmail?.id) targetCandidateIdSet.add(empByEmail.id);
    }
    const targetCandidateIds = Array.from(targetCandidateIdSet);

    // 6. Build date range for the month (pad +/- 1 day on raw work_date query to avoid UTC boundary misses)
    const daysInMonth = new Date(year, month, 0).getDate();
    const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
    const endDate = `${year}-${String(month).padStart(2, "0")}-${String(daysInMonth).padStart(2, "0")}`;
    const paddedStart = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
    const paddedEnd = new Date(Date.UTC(year, month - 1, daysInMonth + 1)).toISOString().slice(0, 10);

    // 7. Fetch holidays, days, month sessions, open sessions, and target employee info in parallel
    const [holRes, daysRes, sessRes, openSessRes, targetEmpRes, policyRes] = await Promise.all([
      adminClient
        .from("holidays")
        .select("date, name, local_name, region")
        .eq("organization_id", orgId)
        .eq("is_active", true)
        .gte("date", startDate)
        .lte("date", endDate),
      adminClient
        .from("attendance_days")
        .select("work_date, status, total_minutes, is_late, locked")
        .eq("organization_id", orgId)
        .in("employee_id", targetCandidateIds)
        .gte("work_date", startDate)
        .lte("work_date", endDate),
      adminClient
        .from("attendance_sessions")
        .select("id, employee_id, work_date, check_in_at, check_out_at, source, note")
        .in("employee_id", targetCandidateIds)
        .gte("work_date", paddedStart)
        .lte("work_date", paddedEnd)
        .order("check_in_at", { ascending: true }),
      adminClient
        .from("attendance_sessions")
        .select("id, employee_id, work_date, check_in_at, check_out_at, source, note")
        .in("employee_id", targetCandidateIds)
        .is("check_out_at", null)
        .order("check_in_at", { ascending: true }),
      (async () => {
        const ext = await adminClient
          .from("employees")
          .select(`
            id,
            full_name,
            email,
            avatar_url,
            timezone,
            shift_start_time,
            shift_end_time,
            work_mode,
            work_target_minutes,
            department_id,
            job_title_id,
            departments:department_id(name),
            job_titles:job_title_id(title_name)
          `)
          .eq("id", targetEmpId)
          .maybeSingle();
        if (!ext.error && ext.data) return ext;

        const mid = await adminClient
          .from("employees")
          .select(`
            id,
            full_name,
            email,
            status,
            timezone,
            departments:department_id(name),
            job_titles:job_title_id(title_name)
          `)
          .eq("id", targetEmpId)
          .maybeSingle();
        if (!mid.error && mid.data) return mid;

        return await adminClient
          .from("employees")
          .select(`
            id,
            full_name,
            email,
            status,
            departments:department_id(name),
            job_titles:job_title_id(title_name)
          `)
          .eq("id", targetEmpId)
          .maybeSingle();
      })(),
      adminClient
        .from("attendance_policies")
        .select("half_day_minutes")
        .eq("organization_id", orgId)
        .eq("is_active", true)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    // 8. Fetch list of accessible employees for the selector dropdown
    let accessibleEmployees: Array<{
      id: string;
      user_id?: string;
      full_name: string;
      email: string;
      role: string;
      department: string;
      job_title: string;
    }> = [];

    if (callerRole === "admin" || callerRole === "hr") {
      // Admin and HR can see everyone in their active organization only
      const { data: allEmps } = await adminClient
        .from("employees")
        .select(`
          id,
          full_name,
          email,
          status,
          departments:department_id(name),
          job_titles:job_title_id(title_name)
        `)
        .eq("organization_id", orgId)
        .eq("status", "active")
        .order("full_name", { ascending: true });

      const hasOrgMembers = activeMemberById.size > 0;
      accessibleEmployees = (allEmps || [])
        .filter((e: any) => {
          const em = String(e.email || "").trim().toLowerCase();
          if (excludedMemberIds.has(e.id)) return false;
          const linkedByEmail = em ? activeMemberByEmail.get(em) : undefined;
          if (linkedByEmail && excludedMemberIds.has(linkedByEmail.user_id)) return false;
          if (!hasOrgMembers) return true;
          return activeMemberById.has(e.id) || Boolean(linkedByEmail);
        })
        .map((e: any) => {
          const em = String(e.email || "").trim().toLowerCase();
          const memberMatch =
            activeMemberById.get(e.id) || (em ? activeMemberByEmail.get(em) : undefined);
          return {
            id: e.id,
            user_id: memberMatch?.user_id || (em ? emailToAuthId.get(em) : undefined) || e.id,
            full_name: e.full_name || e.email,
            email: e.email,
            role: memberMatch?.role || roleLookup.get(e.id) || "employee",
            department: e.departments?.name || "General",
            job_title: e.job_titles?.title_name || "Employee",
          };
        });
    } else if (callerRole === "manager") {
      // Manager can see their team members (reports / department) + themselves within org
      let managerQuery = adminClient
        .from("employees")
        .select(`
          id,
          full_name,
          email,
          status,
          departments:department_id(name),
          job_titles:job_title_id(title_name)
        `)
        .eq("organization_id", orgId)
        .eq("status", "active");

      if (managerDeptId) {
        managerQuery = managerQuery.or(`manager_id.eq.${user.id},department_id.eq.${managerDeptId},id.eq.${user.id}`);
      } else {
        managerQuery = managerQuery.or(`manager_id.eq.${user.id},id.eq.${user.id}`);
      }

      const { data: teamEmps } = await managerQuery.order("full_name", { ascending: true });

      accessibleEmployees = (teamEmps || []).map((e: any) => ({
        id: e.id,
        full_name: e.full_name || e.email,
        email: e.email,
        role: e.id === user.id ? "manager" : "employee",
        department: e.departments?.name || "Department",
        job_title: e.job_titles?.title_name || "Specialist",
      }));
    }

    const matchedAccessible = accessibleEmployees.find((e) => e.id === targetEmpId);
    const targetEmpData = targetEmpRes.data || (
      matchedAccessible
        ? {
            id: matchedAccessible.id,
            full_name: matchedAccessible.full_name,
            email: matchedAccessible.email,
            department: matchedAccessible.department,
            job_title: matchedAccessible.job_title,
            timezone: "Asia/Kolkata",
          }
        : {
            id: targetEmpId,
            full_name: isSelf ? user.user_metadata?.full_name || user.email || "Employee" : "Employee",
            email: isSelf ? user.email || "" : "",
            department: "General",
            job_title: "Employee",
            timezone: "Asia/Kolkata",
          }
    );

    const effectiveTimezone =
      targetEmpData.timezone && targetEmpData.timezone !== "UTC"
        ? targetEmpData.timezone
        : "Asia/Kolkata";

    const serverNow = new Date();
    const serverTodayKey = getEmployeeWorkDate(
      effectiveTimezone,
      serverNow,
      (targetEmpData as any).shift_start_time,
      (targetEmpData as any).shift_end_time
    );

    // If the requested calendar month doesn't include serverTodayKey (e.g. browsing another month or client clock skew),
    // also fetch today's sessions for the Live Activity & Break Timeline.
    let extraTodaySessions: any[] = [];
    if (serverTodayKey < startDate || serverTodayKey > endDate) {
      const todayDateUtc = new Date(`${serverTodayKey}T00:00:00Z`);
      const todayPaddedStart = new Date(todayDateUtc.getTime() - 86_400_000).toISOString().slice(0, 10);
      const todayPaddedEnd = new Date(todayDateUtc.getTime() + 86_400_000).toISOString().slice(0, 10);
      const { data: todaySessData } = await adminClient
        .from("attendance_sessions")
        .select("id, employee_id, work_date, check_in_at, check_out_at, source, note")
        .in("employee_id", targetCandidateIds)
        .gte("work_date", todayPaddedStart)
        .lte("work_date", todayPaddedEnd)
        .order("check_in_at", { ascending: true });
      extraTodaySessions = todaySessData || [];
    }

    // Merge month sessions + open sessions, normalize date key in target timezone, deduplicate by id
    const seenSessionIds = new Set<string>();
    const rawSessions = [...(sessRes.data || []), ...(openSessRes.data || [])];
    let days = daysRes.data || [];
    let sessions: any[] = [];
    for (const s of rawSessions) {
      if (!s?.id || seenSessionIds.has(s.id)) continue;
      seenSessionIds.add(s.id);
      const resolvedDateKey = resolveSessionDateKey(
        s,
        effectiveTimezone,
        (targetEmpData as any).shift_start_time,
        (targetEmpData as any).shift_end_time
      );
      if (resolvedDateKey >= startDate && resolvedDateKey <= endDate) {
        sessions.push({
          ...s,
          work_date: resolvedDateKey,
          breaks: parseNoteBreaks(s.note).breaks,
        });
      }
    }

    // Build liveSessions for serverTodayKey + any open session regardless of selected calendar month
    const seenLiveIds = new Set<string>();
    const liveSessions: any[] = [];
    for (const s of [...rawSessions, ...extraTodaySessions]) {
      if (!s?.id || seenLiveIds.has(s.id)) continue;
      const resolvedDateKey = resolveSessionDateKey(
        s,
        effectiveTimezone,
        (targetEmpData as any).shift_start_time,
        (targetEmpData as any).shift_end_time
      );
      if (!s.check_out_at || resolvedDateKey === serverTodayKey) {
        seenLiveIds.add(s.id);
        liveSessions.push({
          ...s,
          work_date: resolvedDateKey,
          breaks: parseNoteBreaks(s.note).breaks,
        });
      }
    }
    let holidays = holRes.data || [];

    if (isDemoModeEnabled()) {
      if (days.length === 0) days = getStoredAttendanceDays() as any[];
      if (sessions.length === 0) sessions = getStoredAttendanceSessions() as any[];
      if (accessibleEmployees.length === 0) {
        const storedUsers = getStoredUsers();
        accessibleEmployees = storedUsers.map((u) => ({
          id: u.id,
          full_name: (u as any).fullName || u.name,
          email: u.email,
          role: u.role,
          department: u.department || "Engineering",
          job_title: u.jobTitle || "Specialist",
        }));
      }
    }

    // 10. Fetch birthdays of verified employees for this month (scoped to org)
    const [allBirthdays, maxBreakMinutes] = await Promise.all([
      getVerifiedEmployeeBirthdays(orgId),
      resolveOrgMaxBreakMinutes(adminClient, orgId).catch(() => DEFAULT_MAX_BREAK_MINUTES),
    ]);
    const birthdays = allBirthdays.filter((b: any) => b.birthMonth === month);

    return NextResponse.json({
      targetEmployee: {
        id: targetEmpData.id,
        full_name: targetEmpData.full_name,
        email: targetEmpData.email,
        department: targetEmpData.departments?.name || targetEmpData.department || "General",
        job_title: targetEmpData.job_titles?.title_name || targetEmpData.job_title || "Employee",
        timezone: effectiveTimezone,
        shift_start_time: (targetEmpData as any).shift_start_time || "09:00:00",
        shift_end_time: (targetEmpData as any).shift_end_time || "17:00:00",
      },
      days,
      sessions,
      liveSessions,
      serverNowIso: serverNow.toISOString(),
      serverTodayKey,
      holidays,
      birthdays,
      accessibleEmployees,
      callerRole,
      policy: {
        targetMinutes: Number((targetEmpRes.data as any)?.work_target_minutes) || 480,
        halfDayMinutes: Number((policyRes.data as any)?.half_day_minutes) || 240,
        maxBreakMinutes,
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || "Failed to fetch attendance calendar" },
      { status: 500 }
    );
  }
}
