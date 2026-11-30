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

    const { user, employee } = authResult;
    const adminClient = getAdminClient() as any;
    const orgId =
      employee?.organization_id ||
      (user?.app_metadata as any)?.organization_id ||
      (user?.user_metadata as any)?.organization_id ||
      "00000000-0000-0000-0000-000000000001";
    const { id } = await params;

    if (!id || typeof id !== "string") {
      return NextResponse.json({ error: "Project ID is required." }, { status: 400 });
    }

    const { data: existing, error: fetchError } = await adminClient
      .from("projects")
      .select("*")
      .eq("id", id)
      .eq("organization_id", orgId)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json(
        { error: fetchError.message || "Failed to look up project." },
        { status: 500 }
      );
    }

    if (!existing) {
      return NextResponse.json(
        { error: "Project not found in your organization." },
        { status: 404 }
      );
    }

    const { data: deletedTasks, error: deleteTasksError } = await adminClient
      .from("tasks")
      .delete()
      .eq("project_id", id)
      .eq("organization_id", orgId)
      .select("id");

    if (deleteTasksError) {
      return NextResponse.json(
        { error: deleteTasksError.message || "Failed to delete project tasks." },
        { status: 500 }
      );
    }

    const { error: deleteError } = await adminClient
      .from("projects")
      .delete()
      .eq("id", id)
      .eq("organization_id", orgId);

    if (deleteError) {
      return NextResponse.json(
        { error: deleteError.message || "Failed to delete project." },
        { status: 500 }
      );
    }

    const deletedTasksCount = Array.isArray(deletedTasks) ? deletedTasks.length : 0;

    try {
      await adminClient.from("audit_logs").insert({
        organization_id: orgId,
        actor_id: user.id,
        action: "PROJECT_DELETED",
        table_name: "projects",
        record_id: id,
        old_data: { ...existing, deleted_tasks_count: deletedTasksCount },
        new_data: null,
      });
    } catch {}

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
