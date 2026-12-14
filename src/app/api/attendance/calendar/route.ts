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
} from "@/lib/storage/demo-store";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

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

    const identityColumns = "id, email, organization_id, department_id, manager_id";
    const profile = await adminClient.from("employees").select(identityColumns)
      .eq("organization_id", orgId).eq("id", requestedEmpId).maybeSingle();
    if (profile.error) throw new Error("Unable to load employee details.");

    let targetEmp = profile.data;
    if (!targetEmp) {
      // Older profiles can have a different primary key from their sign-in account.
      const member = await adminClient.from("organization_members")
        .select("user_id, department_id").eq("organization_id", orgId)
        .eq("user_id", requestedEmpId).eq("status", "active").maybeSingle();
      if (member.error) throw new Error("Unable to verify organization membership.");
      if (!member.data) {
        return NextResponse.json({ error: "Employee not found in this workspace." }, { status: 404 });
      }
      const account = requestedEmpId === user.id
        ? user
        : (await adminClient.auth.admin.getUserById(requestedEmpId)).data?.user;
      if (account?.email) {
        const linked = await adminClient.from("employees").select(identityColumns)
          .eq("organization_id", orgId).ilike("email", account.email.replace(/[\\%_]/g, "\\$&"))
          .maybeSingle();
        if (linked.error) throw new Error("Unable to resolve employee profile.");
        targetEmp = linked.data;
      }
      targetEmp ??= { id: requestedEmpId, department_id: member.data.department_id, email: account?.email, full_name: account?.user_metadata?.full_name || account?.user_metadata?.name };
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
    } else if (callerRole === "team_lead") {
      try {
        const { data: ledTeams } = await adminClient
          .from("teams")
          .select("id")
          .eq("organization_id", orgId)
          .eq("team_lead_id", user.id);
        const ledTeamIds = (ledTeams || []).map((t: any) => t.id).filter(Boolean);
        if (ledTeamIds.length > 0) {
          const { data: teamRows } = await adminClient
            .from("team_members")
            .select("employee_id")
            .in("team_id", ledTeamIds);
          managerReportIds = (teamRows || []).map((r: any) => r.employee_id).filter(Boolean);
        }
      } catch {}
    }

    // 5. Access control for requested employee's attendance
    const isSelf = requestedEmpId === user.id;
    const isPrivileged = callerRole === "admin" || callerRole === "hr";
    const isManagerAuthorized =
      (callerRole === "manager" || callerRole === "team_lead") &&
      (isSelf ||
        managerReportIds.includes(targetEmp.id) ||
        (callerRole === "manager" && managerDeptId && targetEmp.department_id === managerDeptId));

    if (!isSelf && !isPrivileged && !isManagerAuthorized) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to view this employee's attendance." },
        { status: 403 }
      );
    }

    const targetEmpId = targetEmp.id;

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
      if (fallbackRoles.error) throw new Error("Unable to load workspace memberships.");
      allOrgMembers = fallbackRoles.data;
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
      if (st && st !== "active") {
        excludedMemberIds.add(m.user_id);
        continue;
      }
      activeMemberById.set(m.user_id, { user_id: m.user_id, role: roleStr });
    }

    // Most memberships use the employee primary key. Resolve legacy account IDs
    // only inside this workspace, without scanning the global Auth directory.
    if (activeMemberById.size && ((isPrivileged && searchParams.get("roster") !== "directory") || !activeMemberById.has(targetEmpId))) {
      const profiles = await adminClient.from("employees").select("id").eq("organization_id", orgId);
      if (profiles.error) throw new Error("Unable to load workspace employees.");
      const profileIds = new Set((profiles.data || []).map((e: any) => e.id));
      const unmatched = Array.from(activeMemberById.values()).filter(m => !profileIds.has(m.user_id));
      for (let i = 0; i < unmatched.length; i += 10) {
        await Promise.all(unmatched.slice(i, i + 10).map(async member => {
          const result = await adminClient.auth.admin.getUserById(member.user_id);
          if (result.error) throw new Error("Unable to resolve workspace accounts.");
          const email = result.data?.user?.email?.trim().toLowerCase();
          if (email) activeMemberByEmail.set(email, member);
        }));
      }
    }

    // Resolve all possible employee_id values (employees.id and linked auth user_id) for targetEmpId
    const targetCandidateIdSet = new Set<string>([targetEmpId, requestedEmpId]);
    const linkedMember = activeMemberByEmail.get(String(targetEmp.email || "").trim().toLowerCase());
    if (linkedMember) targetCandidateIdSet.add(linkedMember.user_id);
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
        .order("date", { ascending: true })
        // Unique workspace/date: at most 31 this month plus the next holiday.
        .limit(32),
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
        .eq("organization_id", orgId)
        .in("employee_id", targetCandidateIds)
        .gte("work_date", paddedStart)
        .lte("work_date", paddedEnd)
        .order("check_in_at", { ascending: true }),
      adminClient
        .from("attendance_sessions")
        .select("id, employee_id, work_date, check_in_at, check_out_at, source, note")
        .eq("organization_id", orgId)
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
            joined_on,
            department_id,
            job_title_id,
            departments:department_id(name),
            job_titles:job_title_id(title_name)
          `)
          .eq("id", targetEmpId)
          .eq("organization_id", orgId)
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
          .eq("organization_id", orgId)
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
          .eq("organization_id", orgId)
          .maybeSingle();
      })(),
      adminClient
        .from("attendance_policies")
        .select("half_day_minutes, grace_minutes, shift_start_time")
        .eq("organization_id", orgId)
        .eq("is_active", true)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    if (daysRes.error || sessRes.error || openSessRes.error || holRes.error) {
      throw new Error("Unable to load attendance records. Please retry.");
    }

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

    if (isPrivileged && searchParams.get("roster") !== "directory") {
      // Admin and HR can see everyone in their active organization only
      const { data: allEmps, error: rosterError } = await adminClient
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

      if (rosterError) throw new Error("Unable to load the attendance employee list.");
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
            user_id: memberMatch?.user_id || e.id,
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

      const { data: teamEmps, error: teamError } = await managerQuery.order("full_name", { ascending: true });

      if (teamError) throw new Error("Unable to load team employees.");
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
            full_name: targetEmp.full_name || targetEmp.email || (isSelf ? user.user_metadata?.full_name || user.email : null) || "Employee",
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
      const { data: todaySessData, error: todayError } = await adminClient
        .from("attendance_sessions")
        .select("id, employee_id, work_date, check_in_at, check_out_at, source, note")
        .eq("organization_id", orgId)
        .in("employee_id", targetCandidateIds)
        .gte("work_date", todayPaddedStart)
        .lte("work_date", todayPaddedEnd)
        .order("check_in_at", { ascending: true });
      if (todayError) throw new Error("Unable to load today's attendance.");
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
    const holidayRows = holRes.data || [];
    const holidays = holidayRows.filter((h: { date: string }) => h.date <= endDate);
    const nextHoliday = holidayRows.find((h: { date: string }) => h.date > endDate) ?? null;

    if (isDemoModeEnabled()) {
      if (days.length === 0) days = getStoredAttendanceDays().filter(d => targetCandidateIdSet.has(d.employee_id));
      if (sessions.length === 0) sessions = getStoredAttendanceSessions().filter(s => targetCandidateIdSet.has(s.employee_id));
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
        joined_on: (targetEmpData as any).joined_on || null,
      },
      days,
      sessions,
      liveSessions,
      serverNowIso: serverNow.toISOString(),
      serverTodayKey,
      holidays,
      nextHoliday,
      birthdays,
      accessibleEmployees,
      callerRole,
      policy: {
        targetMinutes: Number((targetEmpRes.data as any)?.work_target_minutes) || 480,
        halfDayMinutes: Number((policyRes.data as any)?.half_day_minutes) || 240,
        graceMinutes: Number((policyRes.data as any)?.grace_minutes ?? 15),
        shiftStartTime: (policyRes.data as any)?.shift_start_time || "09:00:00",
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
