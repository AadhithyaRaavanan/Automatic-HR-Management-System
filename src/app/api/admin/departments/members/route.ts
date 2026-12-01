import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { verifyAdminRouteCaller } from "@/features/auth/admin-guard";
import { getAdminClient, getSupabaseAdminConfigError } from "@/lib/supabase/admin";
import {
  isMissingColumnError,
  updateMemberDepartmentAssignment,
} from "@/features/admin/department-members";

export const dynamic = "force-dynamic";

function revalidateDepartmentPaths() {
  revalidatePath("/ems");
  revalidatePath("/ems/departments");
  revalidatePath("/ems/employees");
  revalidatePath("/ems/organization");
  revalidatePath("/employees");
  revalidatePath("/admin/departments");
  revalidatePath("/admin/users");
}

/**
 * POST /api/admin/departments/members
 * Assigns an active employee to a department within the caller's organization.
 */
export async function POST(request: NextRequest) {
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
    const body = await request.json();
    const departmentId = String(body?.departmentId || "").trim();
    const employeeId = String(body?.employeeId || "").trim();

    if (!departmentId || !employeeId) {
      return NextResponse.json(
        { error: "Both departmentId and employeeId are required." },
        { status: 400 }
      );
    }

    const adminClient = getAdminClient() as any;

    const [{ data: dept, error: deptErr }, { data: emp, error: empErr }] = await Promise.all([
      adminClient
        .from("departments")
        .select("id, name, organization_id")
        .eq("id", departmentId)
        .eq("organization_id", context.organizationId)
        .maybeSingle(),
      adminClient
        .from("employees")
        .select("id, full_name, email, status, organization_id")
        .eq("id", employeeId)
        .eq("organization_id", context.organizationId)
        .maybeSingle(),
    ]);

    if (deptErr || !dept) {
      return NextResponse.json({ error: "Department not found in your organization." }, { status: 404 });
    }
    if (empErr || !emp) {
      return NextResponse.json({ error: "Employee not found in your organization." }, { status: 404 });
    }

    const res = await updateMemberDepartmentAssignment({
      adminClient,
      organizationId: context.organizationId,
      employeeId,
      departmentId,
    });

    if (!res.ok) {
      return NextResponse.json({ error: res.error || "Failed to assign member." }, { status: res.status });
    }

    try {
      await adminClient.from("audit_logs").insert({
        organization_id: context.organizationId,
        actor_id: context.userId,
        action: "DEPARTMENT_MEMBER_ASSIGNED",
        table_name: "employees",
        record_id: employeeId,
        old_data: null,
        new_data: { department_id: departmentId, department_name: dept.name },
      });
    } catch {}

    revalidateDepartmentPaths();

    return NextResponse.json({
      success: true,
      message: `${emp.full_name} assigned to ${dept.name}.`,
      departmentId,
      employeeId,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to assign department member." },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/admin/departments/members?departmentId=<id>&employeeId=<id>
 * Unassigns an employee from a department across `employees`, `organization_members`,
 * and clears `departments.department_head_id` if they were the active head of that department.
 */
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
    const departmentId = String(searchParams.get("departmentId") || "").trim();
    const employeeId = String(searchParams.get("employeeId") || "").trim();

    if (!departmentId || !employeeId) {
      return NextResponse.json(
        { error: "Both departmentId and employeeId query parameters are required." },
        { status: 400 }
      );
    }

    const adminClient = getAdminClient() as any;

    const [{ data: dept, error: deptErr }, { data: emp, error: empErr }] = await Promise.all([
      adminClient
        .from("departments")
        .select("id, name, department_head_id")
        .eq("id", departmentId)
        .eq("organization_id", context.organizationId)
        .maybeSingle(),
      adminClient
        .from("employees")
        .select("id, full_name, email, department_id")
        .eq("id", employeeId)
        .eq("organization_id", context.organizationId)
        .maybeSingle(),
    ]);

    if (deptErr || !dept) {
      return NextResponse.json({ error: "Department not found in your organization." }, { status: 404 });
    }
    if (empErr || !emp) {
      return NextResponse.json({ error: "Employee not found in your organization." }, { status: 404 });
    }

    const unassignRes = await updateMemberDepartmentAssignment({
      adminClient,
      organizationId: context.organizationId,
      employeeId,
      departmentId: null,
      onlyIfCurrentDepartmentId: departmentId,
    });

    if (!unassignRes.ok) {
      return NextResponse.json(
        { error: unassignRes.error || "Failed to unassign member from department." },
        { status: unassignRes.status }
      );
    }

    // Recompute remaining active members in this department cleanly from the database
    let remainingRes = await adminClient
      .from("employees")
      .select("id, full_name, email, department_id, job_titles:job_title_id(title_name)")
      .eq("department_id", departmentId)
      .eq("organization_id", context.organizationId)
      .eq("status", "active");

    if (remainingRes.error && isMissingColumnError(remainingRes.error)) {
      remainingRes = await adminClient
        .from("employees")
        .select("id, full_name, email, department_id")
        .eq("department_id", departmentId)
        .eq("organization_id", context.organizationId)
        .eq("status", "active");
    }

    if (remainingRes.error) {
      return NextResponse.json(
        { error: `Member unassigned, but failed to recompute members: ${remainingRes.error.message}` },
        { status: 500 }
      );
    }

    const remainingMembers = (remainingRes.data || []).map((m: any) => ({
      id: m.id,
      full_name: m.full_name,
      email: m.email,
      designation: m.job_titles?.title_name || null,
      isHead: dept.department_head_id === m.id && m.id !== employeeId,
    }));

    try {
      await adminClient.from("audit_logs").insert({
        organization_id: context.organizationId,
        actor_id: context.userId,
        action: "DEPARTMENT_MEMBER_UNASSIGNED",
        table_name: "employees",
        record_id: employeeId,
        old_data: { department_id: departmentId, department_name: dept.name },
        new_data: { department_id: null },
      });
    } catch {}

    revalidateDepartmentPaths();

    return NextResponse.json({
      success: true,
      message: `${emp.full_name} removed from ${dept.name}.`,
      departmentId,
      employeeId,
      memberCount: remainingMembers.length,
      members: remainingMembers,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to remove member from department." },
      { status: 500 }
    );
  }
}
