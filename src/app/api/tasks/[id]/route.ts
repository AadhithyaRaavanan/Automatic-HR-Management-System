import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRouteCaller } from "@/features/auth/admin-guard";
import { getAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> | { id: string } }
) {
  try {
    const authResult = await verifyAdminRouteCaller(request, ["admin"]);
    if ("response" in authResult) {
      return authResult.response;
    }

    const { organizationId: orgId, userId } = authResult.context;
    const { id } = await params;

    if (!id || typeof id !== "string") {
      return NextResponse.json({ error: "Task ID is required." }, { status: 400 });
    }

    const { data, error } = await (authResult.supabase as any).rpc("delete_task", { p_task_id: id });
    if (!error) {
      return NextResponse.json(data);
    }

    const errMsg = String(error.message || "");
    const errCode = String(error.code || "").toUpperCase();
    const isMissingRpc =
      errCode === "PGRST202" ||
      errCode === "42883" ||
      errMsg.includes("Could not find the function") ||
      errMsg.includes("schema cache") ||
      errMsg.includes("does not exist") ||
      errMsg.includes("delete_task");

    if (!isMissingRpc) {
      const status = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : error.code === "22P02" ? 400 : 500;
      return NextResponse.json({ error: error.message }, { status });
    }

    const adminClient = getAdminClient() as any;
    const { data: existing } = await adminClient
      .from("tasks")
      .select("id, title, organization_id")
      .eq("id", id)
      .eq("organization_id", orgId)
      .maybeSingle();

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
        actor_id: userId,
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
