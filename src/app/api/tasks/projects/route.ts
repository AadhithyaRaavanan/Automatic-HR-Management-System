import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { getAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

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
    res = await runProjectsQuery("*", false);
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

/**
 * POST /api/tasks/projects
 * Server-side fallback for project creation when `public.create_project` is absent from schema cache.
 */
export async function POST(request: NextRequest) {
  const approvedCheck = await requireApprovedUser(request);
  if ("response" in approvedCheck) {
    return approvedCheck.response;
  }

  const { user, supabase: callerSupabase, role: approvedRole } = approvedCheck;
  const dbClient: any = isSupabaseAdminConfigured()
    ? getAdminClient()
    : callerSupabase;

  const { orgId } = await resolveCallerOrgAndRole(dbClient, user, approvedRole);
  const body = await request.json().catch(() => ({}));
  const name = String(body?.name || "").trim();
  const code = body?.code ? String(body.code).trim() || null : null;
  const description = body?.description ? String(body.description).trim() || null : null;
  const departmentId = body?.departmentId ? String(body.departmentId).trim() || null : null;

  if (!name) {
    return NextResponse.json({ error: "Project name is required." }, { status: 400 });
  }

  const effectiveOrgId = orgId || "00000000-0000-0000-0000-000000000001";
  const payload: Record<string, any> = {
    organization_id: effectiveOrgId,
    department_id: departmentId,
    name,
    code,
    description,
    status: "active",
    created_by: user.id,
  };

  let createdData: any = null;
  let lastError: any = null;
  const maxAttempts = Object.keys(payload).length + 1;
  for (let i = 0; i < maxAttempts; i++) {
    const insertRes = await dbClient
      .from("projects")
      .insert(payload)
      .select()
      .single();
    if (!insertRes?.error) {
      createdData = insertRes.data;
      lastError = null;
      break;
    }
    lastError = insertRes.error;
    if (!isMissingColumnOrRel(insertRes.error) || isMissingRelation(insertRes.error)) {
      break;
    }
    const missingCol = extractMissingColumnName(insertRes.error);
    if (missingCol && missingCol in payload && missingCol !== "name") {
      delete payload[missingCol];
      continue;
    }
    break;
  }

  if (lastError) {
    const status = /duplicate|unique/i.test(String(lastError.message || "")) ? 409 : 400;
    return NextResponse.json(
      { error: lastError.message || "Failed to create project." },
      { status }
    );
  }

  try {
    revalidatePath("/tasks");
  } catch {}

  const project = {
    id: createdData?.id,
    organization_id: createdData?.organization_id || effectiveOrgId,
    department_id: createdData?.department_id ?? departmentId,
    name: createdData?.name || name,
    code: createdData?.code ?? code,
    description: createdData?.description ?? description,
    status: createdData?.status || "active",
    created_by: createdData?.created_by || user.id,
    created_at: createdData?.created_at || new Date().toISOString(),
  };

  return NextResponse.json({
    success: true,
    project,
    projectId: project.id,
  });
}
