import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { getAdminClient } from "@/lib/supabase/admin";
import { getSupabaseAdminConfigError } from "@/lib/supabase/admin-config";

export const dynamic = "force-dynamic";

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

async function safeDbOp(promiseLike: PromiseLike<any>): Promise<any> {
  try {
    return await promiseLike;
  } catch {
    return null;
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> | { id: string } }
) {
  try {
    const authResult = await requireApprovedUser(request);
    if ("response" in authResult) {
      return authResult.response;
    }

    const adminConfigError = getSupabaseAdminConfigError();
    if (adminConfigError) {
      return NextResponse.json({ error: adminConfigError }, { status: 500 });
    }

    const { user, employee, role } = authResult;
    const adminClient = getAdminClient() as any;

    const [{ data: memberRows }, { data: empRow }] = await Promise.all([
      safeDbOp(
        adminClient
          .from("organization_members")
          .select("organization_id, role, status")
          .eq("user_id", user.id)
          .eq("status", "active")
          .limit(1)
      ),
      safeDbOp(
        adminClient
          .from("employees")
          .select("organization_id")
          .eq("id", user.id)
          .maybeSingle()
      ),
    ]);

    const memberRow = Array.isArray(memberRows) ? memberRows[0] : memberRows;
    const normalizedRole = String(
      memberRow?.role ||
        role ||
        (user?.app_metadata as any)?.user_role ||
        (user?.user_metadata as any)?.role ||
        "employee"
    )
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, "");

    const orgId =
      memberRow?.organization_id ||
      empRow?.organization_id ||
      employee?.organization_id ||
      (user?.app_metadata as any)?.organization_id ||
      (user?.user_metadata as any)?.organization_id ||
      "00000000-0000-0000-0000-000000000001";

    const { id } = await params;

    if (!id || typeof id !== "string") {
      return NextResponse.json({ error: "Project ID is required." }, { status: 400 });
    }

    let lookupRes = await adminClient
      .from("projects")
      .select("*")
      .eq("id", id)
      .eq("organization_id", orgId)
      .maybeSingle();

    if (lookupRes.error && isMissingColumnOrRel(lookupRes.error)) {
      lookupRes = await adminClient
        .from("projects")
        .select("*")
        .eq("id", id)
        .maybeSingle();
    }

    if (lookupRes.error) {
      return NextResponse.json(
        { error: lookupRes.error.message || "Failed to look up project." },
        { status: 500 }
      );
    }

    const existing = lookupRes.data;
    if (!existing) {
      return NextResponse.json(
        { error: "Project not found in your organization." },
        { status: 404 }
      );
    }

    const isPrivileged = ["admin", "superadmin", "hr", "manager"].includes(normalizedRole);
    if (!isPrivileged && existing.created_by !== user.id) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to delete this project." },
        { status: 403 }
      );
    }

    // Fetch tasks linked to this project so dependent FK rows can be cleanly detached/removed first
    let projectTasksRes = await adminClient
      .from("tasks")
      .select("id")
      .eq("project_id", id)
      .eq("organization_id", orgId);

    if (projectTasksRes.error && isMissingColumnOrRel(projectTasksRes.error)) {
      projectTasksRes = await adminClient
        .from("tasks")
        .select("id")
        .eq("project_id", id);
    }

    if (projectTasksRes.error) {
      return NextResponse.json(
        { error: projectTasksRes.error.message || "Failed to inspect project tasks." },
        { status: 500 }
      );
    }

    const projectTaskIds: string[] = (projectTasksRes.data || [])
      .map((t: any) => t?.id)
      .filter(Boolean);

    // Clean up recurrence & child-task FK constraints before deleting project tasks
    await safeDbOp(
      adminClient
        .from("task_recurrences")
        .update({ project_id: null, last_created_task_id: null })
        .eq("project_id", id)
    );

    if (projectTaskIds.length > 0) {
      await Promise.all([
        safeDbOp(
          adminClient
            .from("tasks")
            .update({ parent_task_id: null })
            .in("parent_task_id", projectTaskIds)
        ),
        safeDbOp(
          adminClient
            .from("task_recurrences")
            .update({ last_created_task_id: null })
            .in("last_created_task_id", projectTaskIds)
        ),
        safeDbOp(
          adminClient.from("task_comments").delete().in("task_id", projectTaskIds)
        ),
        safeDbOp(
          adminClient.from("task_time_logs").delete().in("task_id", projectTaskIds)
        ),
        safeDbOp(
          adminClient.from("task_events").delete().in("task_id", projectTaskIds)
        ),
      ]);
    }

    let deleteTasksRes = await adminClient
      .from("tasks")
      .delete()
      .eq("project_id", id)
      .eq("organization_id", orgId)
      .select("id");

    if (deleteTasksRes.error && isMissingColumnOrRel(deleteTasksRes.error)) {
      deleteTasksRes = await adminClient
        .from("tasks")
        .delete()
        .eq("project_id", id)
        .select("id");
    }

    if (deleteTasksRes.error) {
      return NextResponse.json(
        { error: deleteTasksRes.error.message || "Failed to delete project tasks." },
        { status: 500 }
      );
    }

    let deleteProjRes = await adminClient
      .from("projects")
      .delete()
      .eq("id", id)
      .eq("organization_id", orgId);

    if (deleteProjRes.error && isMissingColumnOrRel(deleteProjRes.error)) {
      deleteProjRes = await adminClient
        .from("projects")
        .delete()
        .eq("id", id);
    }

    if (deleteProjRes.error) {
      return NextResponse.json(
        { error: deleteProjRes.error.message || "Failed to delete project." },
        { status: 500 }
      );
    }

    const deletedTasksCount = Array.isArray(deleteTasksRes.data)
      ? deleteTasksRes.data.length
      : projectTaskIds.length;

    await safeDbOp(
      adminClient.from("audit_logs").insert({
        organization_id: orgId,
        actor_id: user.id,
        action: "PROJECT_DELETED",
        table_name: "projects",
        record_id: id,
        old_data: { ...existing, deleted_tasks_count: deletedTasksCount },
        new_data: null,
      })
    );

    revalidatePath("/tasks");
    revalidatePath("/");

    return NextResponse.json({
      success: true,
      deleted_project_id: id,
      deleted_tasks_count: deletedTasksCount,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Unexpected error deleting project." },
      { status: 500 }
    );
  }
}
