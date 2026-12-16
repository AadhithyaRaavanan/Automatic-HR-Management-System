import { NextRequest, NextResponse } from "next/server";
import { verifyCallerAal2IfPrivileged } from "@/features/tasks/server-access";
import {
  ProjectAssignmentType,
  resolveDepartmentInchargeLock,
} from "@/features/tasks/project-access";
import {
  isMissingColumnOrRelationError,
  resolveTaskCallerContext,
} from "@/features/tasks/server-access";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { getAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

/**
 * POST /api/tasks/projects
 * Creates a company-wide, department-scoped (1 or more departments), or
 * individual-incharge project. Automatically locks Incharge to the department
 * head when a selected department already has an assigned head.
 */
export async function POST(request: NextRequest) {
  const ctx = await resolveTaskCallerContext(request);
  if ("response" in ctx) {
    return ctx.response;
  }

  const { userId, role, orgId, dbClient, callerSupabase, departments } = ctx;

  if (!["manager", "hr", "admin"].includes(role)) {
    return NextResponse.json(
      { error: "Forbidden: Only managers, HR, or administrators can create projects." },
      { status: 403 }
    );
  }

  const {
    data: { user },
  } = await callerSupabase.auth.getUser();
  const aalOk = await verifyCallerAal2IfPrivileged(callerSupabase, user, role);
  if (!aalOk) {
    return NextResponse.json(
      { error: "MFA AAL2 verification required for HR/Admin project creation." },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const name = String(body?.name || "").trim();
  const code = body?.code ? String(body.code).trim() || null : null;
  const description = body?.description ? String(body.description).trim() || null : null;

  if (name.length < 2) {
    return NextResponse.json(
      { error: "Project name must be at least 2 characters." },
      { status: 400 }
    );
  }

  const rawType = String(body?.assignmentType || "").toLowerCase();
  const rawDeptIds: string[] = Array.isArray(body?.departmentIds)
    ? Array.from(new Set(body.departmentIds.map((d: any) => String(d || "").trim()).filter(Boolean)))
    : body?.departmentId
    ? [String(body.departmentId).trim()]
    : [];
  const assignmentType: ProjectAssignmentType =
    rawType === "individual"
      ? "individual"
      : rawType === "department" || rawDeptIds.length > 0
      ? "department"
      : "company";

  let resolvedDeptIds: string[] = [];
  let resolvedPrimaryDeptId: string | null = null;
  let resolvedInchargeId: string | null = body?.inchargeId ? String(body.inchargeId).trim() || null : null;

  if (assignmentType === "department") {
    if (rawDeptIds.length === 0) {
      return NextResponse.json(
        { error: "Select at least one department for a department project." },
        { status: 400 }
      );
    }

    const deptSet = new Set(departments.map((d) => d.id));
    for (const id of rawDeptIds) {
      if (!deptSet.has(id)) {
        return NextResponse.json(
          { error: "Selected department does not belong to your organization." },
          { status: 403 }
        );
      }
    }

    resolvedDeptIds = rawDeptIds;
    resolvedPrimaryDeptId = rawDeptIds[0];

    const lockInfo = resolveDepartmentInchargeLock(resolvedDeptIds, departments);
    if (lockInfo.isLocked && lockInfo.lockedInchargeId) {
      // Automatically enforce the department head as locked Incharge
      resolvedInchargeId = lockInfo.lockedInchargeId;
    } else if (lockInfo.headIds.length > 1) {
      if (!resolvedInchargeId || !lockInfo.headIds.includes(resolvedInchargeId)) {
        resolvedInchargeId = lockInfo.headIds[0];
      }
    }
  } else if (assignmentType === "individual") {
    resolvedDeptIds = [];
    resolvedPrimaryDeptId = null;
    if (!resolvedInchargeId) {
      return NextResponse.json(
        { error: "Select an individual Incharge for an individual project." },
        { status: 400 }
      );
    }
  } else {
    resolvedDeptIds = [];
    resolvedPrimaryDeptId = null;
  }

  // Verify chosen Incharge is an active member of caller organization
  if (resolvedInchargeId) {
    let empCheck = dbClient
      .from("employees")
      .select("id")
      .eq("id", resolvedInchargeId)
      .eq("status", "active");
    if (orgId) empCheck = empCheck.eq("organization_id", orgId);
    const { data: empRow } = await empCheck.maybeSingle();
    if (!empRow) {
      return NextResponse.json(
        { error: "Selected Incharge must be an active member of your organization." },
        { status: 400 }
      );
    }
  }

  if (!orgId) {
    return NextResponse.json(
      { error: "Forbidden: Active organization context is required." },
      { status: 403 }
    );
  }
  const effectiveOrgId = orgId;

  const fullInsertPayload: Record<string, any> = {
    organization_id: effectiveOrgId,
    department_id: resolvedPrimaryDeptId,
    department_ids: resolvedDeptIds,
    incharge_id: resolvedInchargeId,
    assignment_type: assignmentType,
    name,
    code,
    description,
    created_by: userId,
  };

  let insertRes = await dbClient
    .from("projects")
    .insert(fullInsertPayload)
    .select("*")
    .single();

  const optionalInsertCols = new Set([
    "department_id",
    "department_ids",
    "incharge_id",
    "assignment_type",
    "code",
    "description",
  ]);
  const currentPayload: Record<string, any> = { ...fullInsertPayload };
  for (let attempt = 0; attempt < 6 && insertRes?.error && isMissingColumnOrRelationError(insertRes.error); attempt++) {
    const missingCol = extractMissingColumnName(insertRes.error);
    if (missingCol && optionalInsertCols.has(missingCol) && missingCol in currentPayload) {
      delete currentPayload[missingCol];
    } else if (missingCol === null) {
      insertRes = await dbClient
        .from("projects")
        .insert({
          organization_id: effectiveOrgId,
          name,
          created_by: userId,
        })
        .select("*")
        .single();
      break;
    } else {
      break;
    }
    insertRes = await dbClient
      .from("projects")
      .insert({ ...currentPayload })
      .select("*")
      .single();
  }

  if (insertRes?.error) {
    const status = /duplicate|unique/i.test(insertRes.error.message || "") ? 409 : 400;
    return NextResponse.json(
      { error: insertRes.error.message || "Failed to create project." },
      { status }
    );
  }

  const createdRow = {
    ...insertRes.data,
    department_ids: resolvedDeptIds,
    incharge_id: resolvedInchargeId,
    assignment_type: assignmentType,
  };

  try {
    await dbClient.from("audit_logs").insert({
      organization_id: effectiveOrgId,
      actor_id: userId,
      action: "PROJECT_CREATED",
      table_name: "projects",
      record_id: createdRow.id,
      old_data: null,
      new_data: createdRow,
    });
  } catch {}

  return NextResponse.json({
    success: true,
    project: createdRow,
    projectId: createdRow.id,
  });
}

async function safeQuery<T = any>(promiseLike: PromiseLike<T>): Promise<T | null> {
  try {
    return await promiseLike;
  } catch {
    return null;
  }
}

function isMissingColumnOrRel(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  const msg = String(err.message || "");
  return (
    code === "PGRST204" ||
    code === "PGRST205" ||
    code === "42703" ||
    code === "42P01" ||
    /column .* does not exist|could not find|relationship|schema cache|does not exist/i.test(
      msg
    )
  );
}

function isMissingRelation(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  const msg = String(err.message || "");
  return (
    code === "PGRST205" ||
    code === "42P01" ||
    /could not find the table|relation .* does not exist/i.test(msg)
  );
}

function extractMissingColumnName(err: any): string | null {
  const msg = String(err?.message || "");
  const pgrstMatch = msg.match(/Could not find the '([^']+)' column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];

  const pgMatch = msg.match(
    /column (?:"?[a-zA-Z0-9_]+"?\.)?"?([a-zA-Z0-9_]+)"? (?:of relation "[^"]+" )?does not exist/i
  );
  if (pgMatch?.[1]) return pgMatch[1];

  return null;
}

async function resolveCallerOrgAndRole(
  dbClient: any,
  user: any,
  fallbackRole?: string
): Promise<{ orgId: string | null; role: string }> {
  let orgId: string | null =
    (user?.app_metadata as any)?.organization_id ||
    (user?.user_metadata as any)?.organization_id ||
    null;
  let role = fallbackRole || "employee";

  if (user?.id) {
    const [memberRes, empRes] = await Promise.all([
      safeQuery(
        dbClient
          .from("organization_members")
          .select("organization_id, role")
          .eq("user_id", user.id)
          .eq("status", "active")
          .limit(1)
      ),
      safeQuery(
        dbClient
          .from("employees")
          .select("organization_id")
          .eq("id", user.id)
          .limit(1)
      ),
    ]);

    const memberRow = Array.isArray(memberRes?.data)
      ? memberRes.data[0]
      : memberRes?.data;
    const empRow = Array.isArray(empRes?.data) ? empRes.data[0] : empRes?.data;

    if (memberRow?.organization_id) {
      orgId = memberRow.organization_id;
    } else if (empRow?.organization_id) {
      orgId = empRow.organization_id;
    }

    if (memberRow?.role) {
      role = String(memberRow.role).trim().toLowerCase();
    }
  }

  return { orgId, role };
}

/**
 * GET /api/tasks/projects
 * Returns organization-scoped projects for /tasks (with progressive column fallbacks
 * so missing optional columns or schema-cache mismatches never hide the project section).
 */
export async function GET(request: NextRequest) {
  const approvedCheck = await requireApprovedUser(request);
  if ("response" in approvedCheck) {
    return approvedCheck.response;
  }

  const { user, supabase: callerSupabase, role: approvedRole } = approvedCheck;
  const dbClient: any = isSupabaseAdminConfigured()
    ? getAdminClient()
    : callerSupabase;

  const { orgId } = await resolveCallerOrgAndRole(dbClient, user, approvedRole);

  const runProjectsQuery = async (columns: string, scopeByOrg: boolean) => {
    let q = dbClient.from("projects").select(columns).order("name", { ascending: true });
    if (scopeByOrg && orgId) {
      q = q.eq("organization_id", orgId);
    }
    return await safeQuery(q);
  };

  let res = await runProjectsQuery(
    "id, organization_id, department_id, name, code, description, status, created_by, created_at",
    true
  );

  if (res?.error && isMissingColumnOrRel(res.error) && !isMissingRelation(res.error)) {
    res = await runProjectsQuery("*", true);
  }

  if (res?.error && isMissingColumnOrRel(res.error) && !isMissingRelation(res.error)) {
    res = await runProjectsQuery("id, organization_id, name, code, status, created_at", true);
  }

  if (res?.error && isMissingColumnOrRel(res.error) && !isMissingRelation(res.error)) {
    res = await runProjectsQuery("id, organization_id, name, status", true);
  }

  if (res?.error && isMissingRelation(res.error)) {
    return NextResponse.json({ projects: [] });
  }

  if (res?.error) {
    return NextResponse.json(
      { error: res.error.message || "Failed to load projects", projects: [] },
      { status: 500 }
    );
  }

  const normalized = (Array.isArray(res?.data) ? res.data : []).map((p: any) => ({
    id: p.id,
    organization_id: p.organization_id || orgId || "",
    department_id: p.department_id ?? null,
    name: p.name,
    code: p.code ?? null,
    description: p.description ?? null,
    status: p.status || "active",
    created_by: p.created_by || "",
    created_at: p.created_at || new Date().toISOString(),
  }));

  return NextResponse.json({ projects: normalized });
}
