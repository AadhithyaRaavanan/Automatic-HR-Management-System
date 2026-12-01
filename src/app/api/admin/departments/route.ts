import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { verifyAdminRouteCaller } from "@/features/auth/admin-guard";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import { getSupabaseAdminConfigError } from "@/lib/supabase/admin-config";
import { createClient } from "@/lib/supabase/server";
import { isMissingColumnError } from "@/features/admin/department-members";

async function safeDbOp(op: PromiseLike<{ error?: any }>): Promise<{ error?: any }> {
  try {
    return (await op) || {};
  } catch (err: any) {
    return { error: err };
  }
}

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const adminConfigError = getSupabaseAdminConfigError();
    if (adminConfigError) {
      return NextResponse.json({ departments: [], error: adminConfigError }, { status: 500 });
    }

    const adminReader = getAdminClient() as any;
    const authHeader = request.headers.get("Authorization");
    let user = null;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.replace("Bearer ", "").trim();
      const { data: userData } = await adminReader.auth.getUser(token);
      user = userData?.user || null;
    }
    if (!user) {
      const supabase = await createClient();
      const {
        data: { user: cookieUser },
      } = await supabase.auth.getUser();
      user = cookieUser || null;
    }

    let orgId: string | null = null;
    let userRole = "employee";
    if (user) {
      const { data: memberRows } = await adminReader
        .from("organization_members")
        .select("organization_id, role, status")
        .eq("user_id", user.id)
        .eq("status", "active")
        .limit(1);
      const member = Array.isArray(memberRows) ? memberRows[0] : memberRows;
      if (member?.organization_id) orgId = member.organization_id;
      let rawRole =
        member?.role ||
        (user.app_metadata as any)?.user_role ||
        (user.app_metadata as any)?.role ||
        (user.user_metadata as any)?.role ||
        (user.user_metadata as any)?.user_role ||
        "employee";

      if (String(rawRole).toLowerCase() === "employee") {
        try {
          const { data: urRow } = await adminReader
            .from("user_roles")
            .select("role")
            .eq("user_id", user.id)
            .limit(1)
            .maybeSingle();
          if (urRow?.role) rawRole = urRow.role;
        } catch {}
      }

      if (!orgId) {
        try {
          const { data: empOrgRow } = await adminReader
            .from("employees")
            .select("organization_id")
            .eq("id", user.id)
            .maybeSingle();
          if (empOrgRow?.organization_id) orgId = empOrgRow.organization_id;
        } catch {}
      }

      const compactRole = String(rawRole).trim().toLowerCase().replace(/[\s_-]+/g, "");
      userRole = compactRole === "superadmin" || compactRole === "admin" ? "admin" : String(rawRole).trim().toLowerCase();
    }

    if (userRole === "employee") {
      return NextResponse.json({ error: "Forbidden: Employee access denied." }, { status: 403 });
    }

    let managerDeptId: string | null = null;
    if (userRole === "manager" && user) {
      const { data: empRecord } = await adminReader
        .from("employees")
        .select("department_id")
        .eq("id", user.id)
        .maybeSingle();
      managerDeptId = empRecord?.department_id || null;
    }

    if (!orgId) {
      orgId = "00000000-0000-0000-0000-000000000001";
    }

    // 1. Fetch departments scoped to org
    let deptsQuery = adminReader
      .from("departments")
      .select("id, name, code, parent_department_id, department_head_id, created_at")
      .eq("organization_id", orgId)
      .order("name");

    if (managerDeptId) {
      deptsQuery = deptsQuery.eq("id", managerDeptId);
    }

    const { data: depts, error: deptsErr } = await deptsQuery;

    if (deptsErr) {
      return NextResponse.json({ departments: [], error: deptsErr.message }, { status: 500 });
    }

    // 2. Fetch active employees scoped to org for accurate headcount, head names, and member list
    let empsRes = await adminReader
      .from("employees")
      .select("id, full_name, email, department_id, job_titles:job_title_id(title_name)")
      .eq("organization_id", orgId)
      .eq("status", "active");

    if (empsRes.error && isMissingColumnError(empsRes.error)) {
      empsRes = await adminReader
        .from("employees")
        .select("id, full_name, email, department_id")
        .eq("organization_id", orgId)
        .eq("status", "active");

      if (empsRes.error && isMissingColumnError(empsRes.error)) {
        empsRes = await adminReader
          .from("employees")
          .select("id, full_name, email, department_id")
          .eq("status", "active");
      }
    }

    if (empsRes.error) {
      return NextResponse.json({ departments: [], error: empsRes.error.message }, { status: 500 });
    }

    const emps = empsRes.data || [];

    // 3. Fetch roles/job_titles count per department
    const { data: titles } = await adminReader
      .from("job_titles")
      .select("id, title_name, department_id")
      .eq("organization_id", orgId);

    const empMap = new Map<string, { id: string; full_name: string; email: string; designation: string }>();
    const deptMembersMap = new Map<
      string,
      Array<{ id: string; full_name: string; email: string; designation: string | null }>
    >();

    for (const e of emps) {
      const designation = e.job_titles?.title_name || null;
      empMap.set(e.id, {
        id: e.id,
        full_name: e.full_name,
        email: e.email,
        designation: designation || "Department Head",
      });
      if (e.department_id) {
        const list = deptMembersMap.get(e.department_id) || [];
        list.push({
          id: e.id,
          full_name: e.full_name,
          email: e.email,
          designation,
        });
        deptMembersMap.set(e.department_id, list);
      }
    }

    const roleCounts = new Map<string, number>();
    (titles || []).forEach((t: any) => {
      if (t.department_id) {
        roleCounts.set(t.department_id, (roleCounts.get(t.department_id) || 0) + 1);
      }
    });

    const deptNameMap = new Map<string, string>((depts || []).map((d: any) => [d.id, d.name]));

    const mapped = (depts || []).map((d: any) => {
      const headEmp = d.department_head_id ? empMap.get(d.department_head_id) : null;
      const parentName = d.parent_department_id ? deptNameMap.get(d.parent_department_id) || null : null;
      const rawMembers = deptMembersMap.get(d.id) || [];
      const members = rawMembers
        .map((m) => ({
          ...m,
          isHead: Boolean(d.department_head_id && d.department_head_id === m.id),
        }))
        .sort((a, b) => String(a.full_name || "").localeCompare(String(b.full_name || "")));

      return {
        id: d.id,
        name: d.name,
        code: d.code,
        headId: d.department_head_id || null,
        headName: headEmp?.full_name || null,
        headDesignation: headEmp?.designation || null,
        headEmail: headEmp?.email || null,
        head: headEmp
          ? {
              id: headEmp.id,
              full_name: headEmp.full_name,
              designation: headEmp.designation,
              email: headEmp.email,
            }
          : null,
        parentId: d.parent_department_id || null,
        parentName: parentName,
        parent_department_id: d.parent_department_id || null,
        parent: parentName ? { id: d.parent_department_id, name: parentName } : null,
        memberCount: members.length,
        members,
        rolesCount: roleCounts.get(d.id) || 0,
        createdAt: d.created_at,
      };
    });

    return NextResponse.json({
      departments: mapped,
      callerRole: userRole,
      canDelete: userRole === "admin",
    });
  } catch (err: any) {
    return NextResponse.json({ departments: [], error: err.message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const authResult = await verifyAdminRouteCaller(request, ["admin", "hr"]);
  if ("response" in authResult) {
    return authResult.response;
  }
  const { context } = authResult;

  try {
    const body = await request.json();
    const { name, code, parentId, headId } = body;

    const trimmedName = String(name || "").trim();
    const trimmedCode = String(code || "").trim().toUpperCase();

    if (!trimmedName || !trimmedCode) {
      return NextResponse.json(
        { error: "Department name and code are required." },
        { status: 400 }
      );
    }

    const { data: created, error: insertErr } = await (supabaseAdmin as any)
      .from("departments")
      .insert({
        organization_id: context.organizationId,
        name: trimmedName,
        code: trimmedCode,
        parent_department_id: parentId || null,
        department_head_id: headId || null,
      })
      .select("id, name, code, parent_department_id, department_head_id")
      .single();

    if (insertErr) {
      if (insertErr.code === "23505" || insertErr.message?.includes("unique")) {
        return NextResponse.json(
          { error: `Department '${trimmedName}' or code '${trimmedCode}' already exists.` },
          { status: 409 }
        );
      }
      return NextResponse.json({ error: insertErr.message }, { status: 400 });
    }

    return NextResponse.json({ success: true, department: created }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to create department" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const authResult = await verifyAdminRouteCaller(request, ["admin", "hr"]);
  if ("response" in authResult) {
    return authResult.response;
  }
  const { context } = authResult;

  try {
    const body = await request.json();
    const { id, name, code, parentId, headId } = body;

    if (!id) {
      return NextResponse.json({ error: "Department ID is required." }, { status: 400 });
    }

    const trimmedName = String(name || "").trim();
    const trimmedCode = String(code || "").trim().toUpperCase();

    const { data: updated, error: updateErr } = await (supabaseAdmin as any)
      .from("departments")
      .update({
        name: trimmedName,
        code: trimmedCode,
        parent_department_id: parentId || null,
        department_head_id: headId || null,
      })
      .eq("id", id)
      .eq("organization_id", context.organizationId)
      .select("id, name, code, parent_department_id, department_head_id")
      .single();

    if (updateErr) {
      return NextResponse.json({ error: updateErr.message }, { status: 400 });
    }

    return NextResponse.json({ success: true, department: updated });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to update department" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const authResult = await verifyAdminRouteCaller(request, ["admin"]);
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
    const id = searchParams.get("id")?.trim();

    if (!id) {
      return NextResponse.json({ error: "Department ID is required." }, { status: 400 });
    }

    const adminClient = getAdminClient() as any;

    const { data: existing, error: findErr } = await adminClient
      .from("departments")
      .select("id, name, code, organization_id")
      .eq("id", id)
      .eq("organization_id", context.organizationId)
      .maybeSingle();

    if (findErr) {
      return NextResponse.json({ error: findErr.message }, { status: 400 });
    }

    if (!existing) {
      return NextResponse.json({ error: "Department not found in your organization." }, { status: 404 });
    }

    const normalizedName = String(existing.name || "").trim().toLowerCase();
    const normalizedCode = String(existing.code || "").trim().toUpperCase();
    if (normalizedName === "zen xea root" || normalizedCode === "ROOT") {
      return NextResponse.json(
        { error: "The core root department cannot be deleted." },
        { status: 400 }
      );
    }

    // Check for active dependencies before deleting so admins get a clear actionable 400 error
    const [empBlockersRes, subDeptBlockersRes, roleBlockersRes] = await Promise.all([
      adminClient
        .from("employees")
        .select("id", { count: "exact", head: true })
        .eq("department_id", id)
        .eq("organization_id", context.organizationId)
        .eq("status", "active"),
      adminClient
        .from("departments")
        .select("id", { count: "exact", head: true })
        .eq("parent_department_id", id)
        .eq("organization_id", context.organizationId),
      adminClient
        .from("job_titles")
        .select("id", { count: "exact", head: true })
        .eq("department_id", id)
        .eq("organization_id", context.organizationId),
    ]);

    const blockerQueryError =
      empBlockersRes?.error || subDeptBlockersRes?.error || roleBlockersRes?.error;
    if (blockerQueryError) {
      return NextResponse.json(
        { error: `Failed to verify department dependencies: ${blockerQueryError.message}` },
        { status: 500 }
      );
    }

    const assignedMembersCount =
      empBlockersRes?.count ??
      (Array.isArray(empBlockersRes?.data) ? empBlockersRes.data.length : 0);
    const childSubdeptsCount =
      subDeptBlockersRes?.count ??
      (Array.isArray(subDeptBlockersRes?.data) ? subDeptBlockersRes.data.length : 0);
    const linkedRolesCount =
      roleBlockersRes?.count ??
      (Array.isArray(roleBlockersRes?.data) ? roleBlockersRes.data.length : 0);

    const blockers: string[] = [];
    if (assignedMembersCount > 0) {
      blockers.push(
        `${assignedMembersCount} assigned ${assignedMembersCount === 1 ? "member" : "members"}`
      );
    }
    if (childSubdeptsCount > 0) {
      blockers.push(
        `${childSubdeptsCount} child ${childSubdeptsCount === 1 ? "subdepartment" : "subdepartments"}`
      );
    }
    if (linkedRolesCount > 0) {
      blockers.push(
        `${linkedRolesCount} linked ${linkedRolesCount === 1 ? "role" : "roles"}`
      );
    }

    if (blockers.length > 0) {
      return NextResponse.json(
        {
          error: `Cannot delete department '${existing.name}': it still has ${blockers.join(", ")}. Please reassign or remove them first.`,
          blockers: {
            members: assignedMembersCount,
            subdepartments: childSubdeptsCount,
            roles: linkedRolesCount,
          },
        },
        { status: 400 }
      );
    }

    // Safely clean up non-blocking references before deleting the department
    await Promise.all([
      safeDbOp(
        adminClient
          .from("employees")
          .update({ department_id: null })
          .eq("department_id", id)
          .eq("organization_id", context.organizationId)
      ),
      safeDbOp(
        adminClient
          .from("organization_members")
          .update({ department_id: null })
          .eq("department_id", id)
          .eq("organization_id", context.organizationId)
      ),
      safeDbOp(
        adminClient
          .from("teams")
          .update({ department_id: null })
          .eq("department_id", id)
          .eq("organization_id", context.organizationId)
      ),
      safeDbOp(
        adminClient
          .from("projects")
          .update({ department_id: null })
          .eq("department_id", id)
          .eq("organization_id", context.organizationId)
      ),
      safeDbOp(
        adminClient
          .from("department_head_assignments")
          .delete()
          .eq("department_id", id)
      ),
    ]);

    const { error: delErr } = await adminClient
      .from("departments")
      .delete()
      .eq("id", id)
      .eq("organization_id", context.organizationId);

    if (delErr) {
      return NextResponse.json({ error: delErr.message }, { status: 400 });
    }

    await safeDbOp(
      adminClient.from("audit_logs").insert({
        organization_id: context.organizationId,
        actor_id: context.userId,
        action: "DEPARTMENT_DELETED",
        table_name: "departments",
        record_id: id,
        old_data: existing,
        new_data: null,
      })
    );

    revalidatePath("/ems");
    revalidatePath("/ems/departments");
    revalidatePath("/ems/employees");
    revalidatePath("/ems/organization");
    revalidatePath("/employees");
    revalidatePath("/admin/departments");
    revalidatePath("/admin/users");

    return NextResponse.json({ success: true, deletedId: id });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to delete department" }, { status: 500 });
  }
}
