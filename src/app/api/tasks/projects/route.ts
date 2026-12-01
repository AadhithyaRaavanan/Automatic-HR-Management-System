import { NextRequest, NextResponse } from "next/server";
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

  const { user, supabase: callerSupabase } = approvedCheck;
  const dbClient: any = isSupabaseAdminConfigured()
    ? getAdminClient()
    : callerSupabase;

  let orgId: string | null =
    (user?.app_metadata as any)?.organization_id ||
    (user?.user_metadata as any)?.organization_id ||
    null;

  if (user?.id) {
    const [memberRes, empRes] = await Promise.all([
      safeQuery(
        dbClient
          .from("organization_members")
          .select("organization_id")
          .eq("user_id", user.id)
          .eq("status", "active")
          .maybeSingle()
      ),
      safeQuery(
        dbClient
          .from("employees")
          .select("organization_id")
          .eq("id", user.id)
          .maybeSingle()
      ),
    ]);

    if (memberRes?.data?.organization_id) {
      orgId = memberRes.data.organization_id;
    } else if (empRes?.data?.organization_id) {
      orgId = empRes.data.organization_id;
    }
  }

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
    res = await runProjectsQuery("id, organization_id, name, code, status, created_at", true);
  }

  if (res?.error && isMissingColumnOrRel(res.error) && !isMissingRelation(res.error)) {
    res = await runProjectsQuery("id, name, code, status, created_at", false);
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
