import { NextRequest, NextResponse } from "next/server";
import { getNotificationCaller } from "@/features/notifications/auth";
import { getManagersOf } from "@/features/notifications/recipients";
import { notify } from "@/features/notifications/notify";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { requireApprovedUser } from "@/features/auth/require-approved-user";

export const dynamic = "force-dynamic";

async function filterOrgRecipients(orgId: string, candidateIds: string[]): Promise<string[]> {
  const unique = Array.from(new Set(candidateIds.filter(Boolean)));
  if (unique.length === 0) return [];
  const { data } = await (supabaseAdmin.from("organization_members") as any)
    .select("user_id")
    .eq("organization_id", orgId)
    .eq("is_active", true)
    .in("user_id", unique);
  if (!Array.isArray(data) || data.length === 0) return [];
  const allowed = new Set(data.map((r: any) => r.user_id));
  return unique.filter((id) => allowed.has(id));
}

export async function POST(request: NextRequest) {
  try {
    const approvedCheck = await requireApprovedUser(request);
    if ("response" in approvedCheck) {
      return approvedCheck.response;
    }

    const user = approvedCheck.user;
    const orgId = approvedCheck.organizationId;
    if (!orgId) {
      return NextResponse.json(
        { error: "Forbidden: Active organization required." },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { event, taskId, taskTitle, assigneeId, newStatus, newDueDate, commentText } = body;

    // Fetch task details scoped to caller's organization
    let task = null;
    if (taskId) {
      const { data } = await (supabaseAdmin.from("tasks") as any)
        .select("id, organization_id, title, creator_id, assignee_id, status, due_date")
        .eq("id", taskId)
        .eq("organization_id", orgId)
        .maybeSingle();
      if (!data) {
        return NextResponse.json(
          { error: "Task not found in your organization." },
          { status: 404 }
        );
      }
      task = data;
    }

    const title = taskTitle || task?.title || "Task";
    const creatorId = task?.creator_id;
    const targetAssigneeId = assigneeId || task?.assignee_id;

    if (event === "assigned" && targetAssigneeId) {
      const recipients = await filterOrgRecipients(orgId, [targetAssigneeId]);
      if (recipients.length > 0) {
        await notify({
          userIds: recipients,
          organizationId: orgId,
          type: "task_assigned",
          typeGroup: "tasks",
          title: "New Task Assigned",
          body: `You have been assigned to task: "${title}".`,
          link: "/tasks",
          entityType: "tasks",
          entityId: taskId,
          actorId: user.id,
        });
      }
      return NextResponse.json({ success: true });
    }

    if (event === "status_changed") {
      if (newStatus === "blocked") {
        const recipients = new Set<string>();
        if (creatorId) recipients.add(creatorId);
        if (task?.assignee_id) {
          const managers = await getManagersOf(task.assignee_id);
          managers.forEach((m) => recipients.add(m));
        }

        const scoped = await filterOrgRecipients(orgId, Array.from(recipients));
        if (scoped.length > 0) {
          await notify({
            userIds: scoped,
            organizationId: orgId,
            type: "task_blocked",
            typeGroup: "tasks",
            title: "Task Marked as Blocked",
            body: `Task "${title}" has been marked as blocked and requires attention.`,
            link: "/tasks",
            entityType: "tasks",
            entityId: taskId,
            actorId: user.id,
          });
        }
      } else if (newStatus === "done") {
        const recipients = new Set<string>();
        if (creatorId) recipients.add(creatorId);
        if (task?.assignee_id) {
          const managers = await getManagersOf(task.assignee_id);
          managers.forEach((m) => recipients.add(m));
        }

        const scoped = await filterOrgRecipients(orgId, Array.from(recipients));
        if (scoped.length > 0) {
          await notify({
            userIds: scoped,
            organizationId: orgId,
            type: "task_completed",
            typeGroup: "tasks",
            title: "Task Completed",
            body: `Task "${title}" was marked as completed.`,
            link: "/tasks",
            entityType: "tasks",
            entityId: taskId,
            actorId: user.id,
          });
        }
      }
      return NextResponse.json({ success: true });
    }

    if (event === "due_date_changed" && targetAssigneeId) {
      const recipients = await filterOrgRecipients(orgId, [targetAssigneeId]);
      if (recipients.length > 0) {
        await notify({
          userIds: recipients,
          organizationId: orgId,
          type: "task_due_date_changed",
          typeGroup: "tasks",
          title: "Task Due Date Changed",
          body: `The due date for "${title}" has been updated to ${newDueDate || "new date"}.`,
          link: "/tasks",
          entityType: "tasks",
          entityId: taskId,
          actorId: user.id,
        });
      }
      return NextResponse.json({ success: true });
    }

    if (event === "comment") {
      const recipients = new Set<string>();
      if (creatorId) recipients.add(creatorId);
      if (targetAssigneeId) recipients.add(targetAssigneeId);

      const scoped = await filterOrgRecipients(orgId, Array.from(recipients));
      if (scoped.length > 0) {
        await notify({
          userIds: scoped,
          organizationId: orgId,
          type: "task_comment",
          typeGroup: "tasks",
          title: "New Task Comment",
          body: `New comment on "${title}": "${commentText || "Comment added"}"`,
          link: "/tasks",
          entityType: "tasks",
          entityId: taskId,
          actorId: user.id,
        });
      }
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Internal server error" },
      { status: 500 }
    );
  }
}
