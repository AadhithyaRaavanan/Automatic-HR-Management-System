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
