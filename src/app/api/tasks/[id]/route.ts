import { NextRequest, NextResponse } from "next/server";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { getAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> | { id: string } }
) {
  try {
    const authResult = await requireApprovedUser(request);
    if ("response" in authResult) {
      return authResult.response;
    }

    const { user, employee, role } = authResult;
    const adminClient = getAdminClient() as any;

    // Resolve authoritative organization_id and role for the caller (admin exempts employee lookup in requireApprovedUser)
    const [{ data: memberRow }, { data: empRow }] = await Promise.all([
      adminClient
        .from("organization_members")
        .select("organization_id, role, status")
        .eq("user_id", user.id)
        .eq("status", "active")
        .maybeSingle(),
      adminClient
        .from("employees")
        .select("organization_id")
        .eq("id", user.id)
        .maybeSingle(),
    ]);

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

    if (normalizedRole !== "admin" && normalizedRole !== "superadmin") {
      return NextResponse.json(
        { error: "Forbidden: Only administrators can delete tasks." },
        { status: 403 }
      );
    }

    const orgId =
      memberRow?.organization_id ||
      empRow?.organization_id ||
      employee?.organization_id ||
      (user?.app_metadata as any)?.organization_id ||
      (user?.user_metadata as any)?.organization_id ||
      "00000000-0000-0000-0000-000000000001";
    const { id } = await params;

    if (!id || typeof id !== "string") {
      return NextResponse.json({ error: "Task ID is required." }, { status: 400 });
    }

    const { data: existing, error: fetchError } = await adminClient
      .from("tasks")
      .select("*")
      .eq("id", id)
      .eq("organization_id", orgId)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message || "Failed to look up task." },
        { status: 500 }
      );
    }

    if (!existing) {
      return NextResponse.json(
        { error: "Task not found in your organization." },
        { status: 404 }
      );
    }

    // Safely detach or remove dependent rows before deleting the task
    try {
      await adminClient
        .from("tasks")
        .update({ parent_task_id: null })
        .eq("parent_task_id", id)
        .eq("organization_id", orgId);
    } catch {}
    try {
      await adminClient
        .from("task_recurrences")
        .update({ last_created_task_id: null })
        .eq("last_created_task_id", id);
    } catch {}
    try {
      await adminClient.from("task_comments").delete().eq("task_id", id);
    } catch {}
    try {
      await adminClient.from("task_time_logs").delete().eq("task_id", id);
    } catch {}
    try {
      await adminClient.from("task_events").delete().eq("task_id", id);
    } catch {}

    const { error: deleteError } = await adminClient
      .from("tasks")
      .delete()
      .eq("id", id)
      .eq("organization_id", orgId);

    if (deleteError) {
      return NextResponse.json(
        { error: deleteError.message || "Failed to delete task." },
        { status: 500 }
      );
    }

    try {
      await adminClient.from("audit_logs").insert({
        organization_id: orgId,
        actor_id: user.id,
        action: "TASK_DELETED",
        table_name: "tasks",
        record_id: id,
        old_data: existing,
        new_data: null,
      });
    } catch {}

    return NextResponse.json({
      success: true,
      deleted_task_id: id,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Unexpected error deleting task." },
      { status: 500 }
    );
  }
}
