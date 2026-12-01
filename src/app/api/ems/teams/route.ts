import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { verifyAdminRouteCaller } from "@/features/auth/admin-guard";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import { getSupabaseAdminConfigError } from "@/lib/supabase/admin-config";
import { isDemoModeEnabled } from "@/lib/config/demo";
import {
  getStoredTeams,
  addStoredTeam,
  updateStoredTeam,
  deleteStoredTeam,
  getStoredUsers,
  getStoredDepartments,
} from "@/lib/storage/demo-store";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import {
  enrichTeamsList,
  isMissingTeamsTableError,
  listFallbackTeamsFromAuditLogs,
  resolveUserOrganizationId,
} from "@/features/ems/teams-store";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const approvedCheck = await requireApprovedUser(request);
  if ("response" in approvedCheck) {
    return approvedCheck.response;
  }
  if (!approvedCheck.organizationId) {
    return NextResponse.json({ error: "Forbidden: Active organization context required." }, { status: 403 });
  }
  try {
    const isDemo = isDemoModeEnabled();
    const adminClient = getAdminClient() as any;
    const orgId = await resolveUserOrganizationId(
      adminClient,
      approvedCheck.user,
      approvedCheck.employee
    );

    // Query real Supabase database strictly scoped to caller's organization
    const { data: dbTeams, error } = await adminClient
      .from("teams")
      .select(`
        *,
        departments:department_id(id, name, code),
        team_lead:team_lead_id(id, full_name, email),
        team_members(id, employee_id, employees:employee_id(id, full_name, email, employment_category))
      `)
      .eq("organization_id", approvedCheck.organizationId || orgId)
      .order("created_at", { ascending: false });

    let teamsList = dbTeams || [];
    if (error && isMissingTeamsTableError(error)) {
      teamsList = await listFallbackTeamsFromAuditLogs(adminClient, orgId);
    } else if (error && !isDemo) {
      return NextResponse.json(
        { error: error.message || "Failed to fetch teams" },
        { status: 500 }
      );
    }

    if ((!teamsList || teamsList.length === 0) && isDemo) {
      const stored = getStoredTeams();
      const users = getStoredUsers();
      const depts = getStoredDepartments();

      teamsList = stored.map((t: any) => {
        const lead = users.find((u) => u.id === (t.leadId || t.teamLeadId));
        const dept = depts.find((d) => d.id === (t.departmentId || t.deptId));
        return {
          id: t.id,
          name: t.name,
          code: t.code,
          department_id: t.departmentId || t.deptId,
          team_lead_id: t.leadId || t.teamLeadId,
          departments: dept ? { id: dept.id, name: dept.name, code: dept.code } : null,
          team_lead: lead ? { id: lead.id, full_name: lead.name, email: lead.email } : null,
          team_members: (t.memberIds || []).map((mid: string) => {
            const memberUser = users.find((u) => u.id === mid);
            return {
              id: mid,
              employee_id: mid,
              employees: memberUser
                ? {
                    id: mid,
                    full_name: memberUser.name,
                    email: memberUser.email,
                    employment_category: memberUser.employmentCategory || "full_time",
                  }
                : null,
            };
          }),
        };
      });
    }

    return NextResponse.json({ teams: teamsList });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to fetch teams" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const authResult = await verifyAdminRouteCaller(request, ["admin", "hr"]);
  if ("response" in authResult) {
    return authResult.response;
  }
  const { context } = authResult;

  const adminConfigError = getSupabaseAdminConfigError();
  if (adminConfigError && !isDemoModeEnabled()) {
    return NextResponse.json({ error: adminConfigError }, { status: 500 });
  }

  try {
    const body = await request.json();
    const { name, code, departmentId, teamLeadId, description, memberIds } = body;

    if (!name?.trim()) {
      return NextResponse.json({ error: "Team name is required" }, { status: 400 });
    }

    const adminClient = getAdminClient() as any;
    const trimmedName = name.trim();
    const trimmedCode = code?.trim() ? code.trim().toUpperCase() : null;
    const normalizedMemberIds = Array.isArray(memberIds)
      ? memberIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];

    const { data: team, error } = await adminClient
      .from("teams")
      .insert({
        organization_id: context.organizationId,
        department_id: departmentId || null,
        name: trimmedName,
        code: trimmedCode,
        team_lead_id: teamLeadId || null,
        description: description?.trim() || null,
      })
      .select()
      .single();

    if (error && isMissingTeamsTableError(error)) {
      const existingFallback = await listFallbackTeamsFromAuditLogs(
        adminClient,
        context.organizationId
      );
      if (
        trimmedCode &&
        existingFallback.some(
          (t) => String(t?.code || "").trim().toUpperCase() === trimmedCode
        )
      ) {
        return NextResponse.json(
          { error: "A team with this code already exists in your organization." },
          { status: 400 }
        );
      }

      const newTeamId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `00000000-0000-4000-8000-${String(Date.now()).padStart(12, "0").slice(-12)}`;
      const nowIso = new Date().toISOString();
      const fallbackTeamRecord = {
        id: newTeamId,
        organization_id: context.organizationId,
        department_id: departmentId || null,
        name: trimmedName,
        code: trimmedCode,
        team_lead_id: teamLeadId || null,
        description: description?.trim() || null,
        member_ids: normalizedMemberIds,
        created_at: nowIso,
      };

      const { error: auditErr } = await adminClient.from("audit_logs").insert({
        organization_id: context.organizationId,
        actor_id: context.userId,
        action: "TEAM_CREATED",
        table_name: "teams",
        record_id: newTeamId,
        old_data: null,
        new_data: fallbackTeamRecord,
      });

      if (auditErr && !isDemoModeEnabled()) {
        return NextResponse.json(
          { error: auditErr.message || "Failed to save team record" },
          { status: 500 }
        );
      }

      const [enriched] = await enrichTeamsList(adminClient, context.organizationId, [
        fallbackTeamRecord,
      ]);

      if (isDemoModeEnabled()) {
        addStoredTeam({
          name: trimmedName,
          code: trimmedCode || trimmedName.slice(0, 3).toUpperCase(),
          departmentId: departmentId || "",
          leadId: teamLeadId || "",
          memberIds: normalizedMemberIds,
        });
      }

      revalidatePath("/ems");
      revalidatePath("/ems/teams");
      revalidatePath("/ems/organization");

      return NextResponse.json({
        success: true,
        team: enriched || fallbackTeamRecord,
      });
    }

    if (error && !isDemoModeEnabled()) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    const newTeamId = team?.id || `team-${Date.now()}`;

    // Add members if provided
    if (normalizedMemberIds.length > 0) {
      const inserts = normalizedMemberIds.map((mid: string) => ({
        organization_id: context.organizationId,
        team_id: newTeamId,
        employee_id: mid,
      }));

      try {
        await adminClient.from("team_members").insert(inserts);
      } catch {}
    }

    if (isDemoModeEnabled()) {
      addStoredTeam({
        name: trimmedName,
        code: trimmedCode || trimmedName.slice(0, 3).toUpperCase(),
        departmentId: departmentId || "",
        leadId: teamLeadId || "",
        memberIds: normalizedMemberIds,
      });
    }

    revalidatePath("/ems");
    revalidatePath("/ems/teams");
    revalidatePath("/ems/organization");

    return NextResponse.json({ success: true, team });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to create team" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const authResult = await verifyAdminRouteCaller(request, ["admin", "hr"]);
  if ("response" in authResult) {
    return authResult.response;
  }
  const { context } = authResult;

  const adminConfigError = getSupabaseAdminConfigError();
  if (adminConfigError) {
    return NextResponse.json({ error: adminConfigError }, { status: 500 });
  }

  try {
    const { searchParams } = new URL(request.url);
    let id = searchParams.get("id")?.trim();
    if (!id) {
      const body = await request.json().catch(() => null);
      id = body?.id ? String(body.id).trim() : "";
    }

    if (!id) {
      return NextResponse.json({ error: "Validation Error: 'id' parameter is required." }, { status: 400 });
    }

    const adminClient = getAdminClient() as any;

    const { data: existing, error: findErr } = await adminClient
      .from("teams")
      .select("id, name, code, organization_id")
      .eq("id", id)
      .eq("organization_id", context.organizationId)
      .maybeSingle();

    if (findErr && isMissingTeamsTableError(findErr)) {
      const fallbackTeams = await listFallbackTeamsFromAuditLogs(
        adminClient,
        context.organizationId
      );
      const fallbackExisting = fallbackTeams.find((t) => t.id === id);

      if (!fallbackExisting) {
        if (isDemoModeEnabled()) {
          deleteStoredTeam(id);
          revalidatePath("/ems");
          revalidatePath("/ems/teams");
          return NextResponse.json({ success: true, deletedId: id });
        }
        return NextResponse.json({ error: "Team not found in your organization." }, { status: 404 });
      }

      const { error: auditDelErr } = await adminClient.from("audit_logs").insert({
        organization_id: context.organizationId,
        actor_id: context.userId,
        action: "TEAM_DELETED",
        table_name: "teams",
        record_id: id,
        old_data: fallbackExisting,
        new_data: null,
      });

      if (auditDelErr) {
        return NextResponse.json(
          { error: auditDelErr.message || "Failed to delete team" },
          { status: 500 }
        );
      }

      if (isDemoModeEnabled()) {
        deleteStoredTeam(id);
      }

      revalidatePath("/ems");
      revalidatePath("/ems/teams");
      revalidatePath("/ems/employees");
      revalidatePath("/ems/organization");
      revalidatePath("/employees");

      return NextResponse.json({ success: true, deletedId: id });
    }

    if (findErr && !isDemoModeEnabled()) {
      return NextResponse.json({ error: findErr.message }, { status: 400 });
    }

    if (!existing) {
      if (isDemoModeEnabled()) {
        deleteStoredTeam(id);
        revalidatePath("/ems");
        revalidatePath("/ems/teams");
        return NextResponse.json({ success: true, deletedId: id });
      }
      return NextResponse.json({ error: "Team not found in your organization." }, { status: 404 });
    }

    // 1. Delete team membership links cleanly before removing team record
    const { error: membersDelErr } = await adminClient
      .from("team_members")
      .delete()
      .eq("team_id", id);

    if (membersDelErr && !/does not exist|could not find the table/i.test(membersDelErr.message || "")) {
      return NextResponse.json(
        { error: `Failed to remove team memberships: ${membersDelErr.message}` },
        { status: 400 }
      );
    }

    // 2. Delete team row scoped to organization
    const { error: delErr } = await adminClient
      .from("teams")
      .delete()
      .eq("id", id)
      .eq("organization_id", context.organizationId);

    if (delErr) {
      return NextResponse.json({ error: delErr.message }, { status: 400 });
    }

    if (isDemoModeEnabled()) {
      deleteStoredTeam(id);
    }

    try {
      await adminClient.from("audit_logs").insert({
        organization_id: context.organizationId,
        actor_id: context.userId,
        action: "TEAM_DELETED",
        table_name: "teams",
        record_id: id,
        old_data: existing,
        new_data: null,
      });
    } catch {}

    revalidatePath("/ems");
    revalidatePath("/ems/teams");
    revalidatePath("/ems/employees");
    revalidatePath("/ems/organization");
    revalidatePath("/employees");

    return NextResponse.json({ success: true, deletedId: id });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to delete team" }, { status: 500 });
  }
}
