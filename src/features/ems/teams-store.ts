export interface FallbackTeamInput {
  id: string;
  organization_id: string;
  department_id: string | null;
  name: string;
  code: string | null;
  team_lead_id: string | null;
  description: string | null;
  member_ids: string[];
  created_at: string;
}

export function isMissingTeamsTableError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || "").toUpperCase();
  const message = String(error.message || "");
  return (
    code === "PGRST205" ||
    code === "42P01" ||
    /could not find the table|does not exist|schema cache/i.test(message)
  );
}

export async function resolveUserOrganizationId(
  adminClient: any,
  user: any,
  employee?: any
): Promise<string> {
  if (employee?.organization_id) {
    return employee.organization_id;
  }

  if (user?.id) {
    try {
      const [{ data: memberRow }, { data: empRow }] = await Promise.all([
        adminClient
          .from("organization_members")
          .select("organization_id")
          .eq("user_id", user.id)
          .eq("status", "active")
          .maybeSingle(),
        adminClient
          .from("employees")
          .select("organization_id")
          .eq("id", user.id)
          .maybeSingle(),
      ]);

      if (memberRow?.organization_id) return memberRow.organization_id;
      if (empRow?.organization_id) return empRow.organization_id;
    } catch {}
  }

  return (
    (user?.app_metadata as any)?.organization_id ||
    (user?.user_metadata as any)?.organization_id ||
    "00000000-0000-0000-0000-000000000001"
  );
}

export async function enrichTeamsList(
  adminClient: any,
  organizationId: string,
  rawTeams: any[]
): Promise<any[]> {
  if (!Array.isArray(rawTeams) || rawTeams.length === 0) return [];

  const [{ data: depts }, { data: emps }] = await Promise.all([
    adminClient
      .from("departments")
      .select("id, name, code")
      .eq("organization_id", organizationId),
    adminClient
      .from("employees")
      .select("id, full_name, email, employment_category")
      .eq("organization_id", organizationId),
  ]);

  const deptMap = new Map<string, any>();
  for (const d of depts || []) {
    if (d?.id) deptMap.set(d.id, d);
  }

  const empMap = new Map<string, any>();
  for (const e of emps || []) {
    if (e?.id) empMap.set(e.id, e);
  }

  return rawTeams.map((t) => {
    const dept = t.department_id ? deptMap.get(t.department_id) : null;
    const lead = t.team_lead_id ? empMap.get(t.team_lead_id) : null;
    const memberIds: string[] = Array.isArray(t.member_ids) ? t.member_ids : [];

    return {
      id: t.id,
      organization_id: t.organization_id,
      department_id: t.department_id || null,
      name: t.name,
      code: t.code || null,
      team_lead_id: t.team_lead_id || null,
      description: t.description || null,
      created_at: t.created_at,
      departments: dept ? { id: dept.id, name: dept.name, code: dept.code } : null,
      team_lead: lead
        ? { id: lead.id, full_name: lead.full_name, email: lead.email }
        : null,
      team_members: memberIds.map((mid) => {
        const mEmp = empMap.get(mid);
        return {
          id: mid,
          employee_id: mid,
          employees: mEmp
            ? {
                id: mEmp.id,
                full_name: mEmp.full_name,
                email: mEmp.email,
                employment_category: mEmp.employment_category || "full_time",
              }
            : null,
        };
      }),
    };
  });
}

export async function listFallbackTeamsFromAuditLogs(
  adminClient: any,
  organizationId: string
): Promise<any[]> {
  const { data: logs, error } = await adminClient
    .from("audit_logs")
    .select("record_id, action, new_data, created_at")
    .eq("organization_id", organizationId)
    .eq("table_name", "teams")
    .in("action", ["TEAM_CREATED", "TEAM_UPDATED", "TEAM_DELETED"])
    .order("created_at", { ascending: true });

  if (error || !Array.isArray(logs)) {
    return [];
  }

  const teamMap = new Map<string, any>();
  for (const row of logs) {
    const recordId = row?.record_id;
    if (!recordId) continue;

    if (row.action === "TEAM_DELETED") {
      teamMap.delete(recordId);
    } else if (row.action === "TEAM_CREATED" && row.new_data) {
      teamMap.set(recordId, {
        ...row.new_data,
        id: row.new_data.id || recordId,
        created_at: row.new_data.created_at || row.created_at,
      });
    } else if (row.action === "TEAM_UPDATED" && row.new_data) {
      const prev = teamMap.get(recordId) || {};
      teamMap.set(recordId, {
        ...prev,
        ...row.new_data,
        id: recordId,
      });
    }
  }

  const activeTeams = Array.from(teamMap.values()).sort((a, b) =>
    String(b.created_at || "").localeCompare(String(a.created_at || ""))
  );

  return enrichTeamsList(adminClient, organizationId, activeTeams);
}
