import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRouteCaller } from "@/features/auth/admin-guard";
import { resolveTaskCallerContext } from "@/features/tasks/server-access";
import { getAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> | { id: string } }
) {
  try {
    const ctx = await resolveTaskCallerContext(request);
    if ("response" in ctx) {
      return ctx.response;
    }

    const { userId, role, orgId, dbClient, headedDeptIds, isDepartmentHead } = ctx;
    if (!orgId) {
      return NextResponse.json(
        { error: "Forbidden: Active organization context is required." },
        { status: 403 }
      );
    }

    const { id } = await params;
    if (!id || typeof id !== "string") {
      return NextResponse.json({ error: "Task ID is required." }, { status: 400 });
    }

    const { data: existing, error: fetchError } = await dbClient
      .from("tasks")
      .select(
        "id, organization_id, title, description, due_date, estimated_minutes, priority, creator_id, assignee_id, project_id, department_id"
      )
      .eq("id", id)
      .eq("organization_id", orgId)
      .maybeSingle();

    if (fetchError || !existing) {
      return NextResponse.json(
        { error: "Task not found in your organization." },
        { status: 404 }
      );
    }

    let allowed = ["admin", "hr"].includes(role) || existing.creator_id === userId;

    if (!allowed && existing.project_id) {
      try {
        const { data: projectRow } = await dbClient
          .from("projects")
          .select("id, department_id, department_ids, incharge_id")
          .eq("id", existing.project_id)
          .eq("organization_id", orgId)
          .maybeSingle();
        if (projectRow) {
          if (projectRow.incharge_id === userId) allowed = true;
          if (!allowed && isDepartmentHead) {
            const pDeptIds = Array.isArray(projectRow.department_ids)
              ? projectRow.department_ids
              : projectRow.department_id
              ? [projectRow.department_id]
              : [];
            if (pDeptIds.some((did: string) => headedDeptIds.includes(did))) {
              allowed = true;
            }
          }
        }
      } catch {}
    }

    if (!allowed && isDepartmentHead && existing.department_id) {
      if (headedDeptIds.includes(existing.department_id)) {
        allowed = true;
      }
    }

    if (!allowed && role === "manager") {
      if (!existing.assignee_id) {
        allowed = true;
      } else {
        try {
          const { data: callerEmp } = await dbClient
            .from("employees")
            .select("department_id")
            .eq("id", userId)
            .eq("organization_id", orgId)
            .maybeSingle();
          const { data: assigneeEmp } = await dbClient
            .from("employees")
            .select("manager_id, department_id")
            .eq("id", existing.assignee_id)
            .eq("organization_id", orgId)
            .maybeSingle();
          if (
            assigneeEmp &&
            (assigneeEmp.manager_id === userId ||
              (callerEmp?.department_id && assigneeEmp.department_id === callerEmp.department_id))
          ) {
            allowed = true;
          }
        } catch {}
      }
    }

    if (!allowed) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to edit this task." },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const updates: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };

    if ("due_date" in body) {
      updates.due_date = body.due_date || null;
    }
    if ("estimated_minutes" in body) {
      updates.estimated_minutes =
        typeof body.estimated_minutes === "number" ? body.estimated_minutes : null;
    }
    if ("title" in body && typeof body.title === "string") {
      const trimmed = body.title.trim();
      if (trimmed.length < 2) {
        return NextResponse.json(
          { error: "Task title must be at least 2 characters." },
          { status: 400 }
        );
      }
      updates.title = trimmed;
    }
    if ("description" in body) {
      updates.description = body.description ? String(body.description).trim() : null;
    }
    if (
      "priority" in body &&
      ["low", "medium", "high", "urgent"].includes(String(body.priority || ""))
    ) {
      updates.priority = body.priority;
    }

    const { data: updated, error: updateError } = await dbClient
      .from("tasks")
      .update(updates)
      .eq("id", id)
      .eq("organization_id", orgId)
      .select()
      .single();

    if (updateError) {
      return NextResponse.json(
        { error: updateError.message || "Failed to update task." },
        { status: 400 }
      );
    }

    if ("due_date" in body && updates.due_date !== existing.due_date) {
      try {
        await dbClient.from("task_events").insert({
          organization_id: orgId,
          task_id: id,
          actor_id: userId,
          event_type: "due_date_changed",
          payload: { old_due_date: existing.due_date, new_due_date: updates.due_date },
        });
      } catch {}
    }

    try {
      await dbClient.from("audit_logs").insert({
        organization_id: orgId,
        actor_id: userId,
        action: "TASK_UPDATED",
        table_name: "tasks",
        record_id: id,
        old_data: existing,
        new_data: updated,
      });
    } catch {}

    return NextResponse.json({ success: true, task: updated });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Unexpected error updating task." },
      { status: 500 }
    );
  }
}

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
