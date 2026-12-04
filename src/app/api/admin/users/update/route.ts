import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { verifyAdminRouteCaller } from "@/features/auth/admin-guard";
import { verifyTargetEmployeeInOrg } from "@/features/auth/tenant-context";
import { getAdminClient, getSupabaseAdminConfigError } from "@/lib/supabase/admin";
import { notify } from "@/features/notifications/notify";
import {
  clearStaleDepartmentHeadReferences,
  resilientUpdate,
} from "@/features/admin/department-members";

export const dynamic = "force-dynamic";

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
  const adminClient = getAdminClient() as any;

  try {
    const body = await request.json();
    const {
      userId,
      role,
      workMode,
      timezone,
      status,
      shiftStartTime,
      shiftEndTime,
    } = body;
    const departmentId =
      body.departmentId !== undefined ? body.departmentId : body.department_id;
    const jobTitleId =
      body.jobTitleId !== undefined ? body.jobTitleId : body.job_title_id;

    if (!userId) {
      return NextResponse.json(
        { error: "Validation Error: 'userId' is required." },
        { status: 400 }
      );
    }

    const targetCheck = await verifyTargetEmployeeInOrg(context, userId, { allowSelf: true });
    if (!targetCheck.allowed) {
      return NextResponse.json(
        { error: "Forbidden: Target user does not belong to your organization." },
        { status: 403 }
      );
    }

    const nowIso = new Date().toISOString();
    const employeeUpdates: Record<string, any> = {
      updated_at: nowIso,
    };
    const memberUpdates: Record<string, any> = {
      updated_at: nowIso,
    };

    if (departmentId !== undefined) {
      employeeUpdates.department_id = departmentId || null;
      memberUpdates.department_id = departmentId || null;
    }

    if (jobTitleId !== undefined) {
      employeeUpdates.job_title_id = jobTitleId || null;
      memberUpdates.job_title_id = jobTitleId || null;
    }

    if (workMode !== undefined) {
      employeeUpdates.work_mode = workMode;
    }

    if (timezone !== undefined) {
      employeeUpdates.timezone = timezone;
    }

    if (status !== undefined) {
      const validStatus = status === "active" ? "active" : "inactive";
      employeeUpdates.status = validStatus;
      memberUpdates.status = validStatus;
    }

    if (shiftStartTime !== undefined && shiftEndTime !== undefined) {
      const startVal = shiftStartTime.length === 5 ? `${shiftStartTime}:00` : shiftStartTime;
      const endVal = shiftEndTime.length === 5 ? `${shiftEndTime}:00` : shiftEndTime;
      employeeUpdates.shift_start_time = startVal;
      employeeUpdates.shift_end_time = endVal;
      memberUpdates.shift_start_time = startVal;
      memberUpdates.shift_end_time = endVal;
    }

    if (role !== undefined && ["employee", "team_lead", "manager", "hr", "admin"].includes(role)) {
      memberUpdates.role = role;
    }

    // 1. Authoritative update to employees (retries without missing optional columns, never silently fails)
    const empRes = await resilientUpdate({
      adminClient,
      table: "employees",
      updates: employeeUpdates,
      filters: [
        { column: "id", value: userId },
        ...(context.organizationId ? [{ column: "organization_id", value: context.organizationId }] : []),
      ],
    });

    if (empRes.error) {
      console.error("Failed to update employees:", empRes.error.message);
      return NextResponse.json({ error: empRes.error.message }, { status: 500 });
    }

    // 2. Authoritative update to organization_members
    const memRes = await resilientUpdate({
      adminClient,
      table: "organization_members",
      updates: memberUpdates,
      filters: [
        { column: "user_id", value: userId },
        ...(context.organizationId ? [{ column: "organization_id", value: context.organizationId }] : []),
      ],
      allowMissingTable: true,
    });

    if (memRes.error) {
      console.error("Failed to update organization_members:", memRes.error.message);
      return NextResponse.json({ error: memRes.error.message }, { status: 500 });
    }

    // Clear stale department_head_id if user was unassigned or moved to another department
    if (departmentId !== undefined) {
      await clearStaleDepartmentHeadReferences({
        adminClient,
        organizationId: context.organizationId,
        employeeId: userId,
        keepDepartmentId: departmentId || null,
      });
    }

    // 3. Audit Log
    try {
      await adminClient.from("audit_logs").insert({
        organization_id: context.organizationId,
        actor_id: context.userId,
        action: "USER_GOVERNANCE_UPDATED",
        table_name: "employees",
        record_id: userId,
        old_data: null,
        new_data: { ...employeeUpdates, ...memberUpdates },
      });
    } catch {}

    // Notify user if role or status was modified
    try {
      if (role !== undefined) {
        await notify({
          userIds: [userId],
          organizationId: context.organizationId,
          type: "security_role_changed",
          typeGroup: "security",
          title: "Workplace Role Updated",
          body: `Your access role has been updated to "${role}". Log out and back in to apply updated permissions.`,
          link: "/profile",
          entityType: "users",
          entityId: userId,
          actorId: context.userId,
          forceEmail: true,
        });
      } else if (status !== undefined) {
        await notify({
          userIds: [userId],
          organizationId: context.organizationId,
          type: "security_status_changed",
          typeGroup: "security",
          title: `Account Status Changed: ${status}`,
          body: `Your employee profile status has been marked as ${status}.`,
          link: "/profile",
          entityType: "users",
          entityId: userId,
          actorId: context.userId,
          forceEmail: true,
        });
      }
    } catch {}

    revalidatePath("/ems");
    revalidatePath("/ems/departments");
    revalidatePath("/ems/employees");
    revalidatePath("/ems/organization");
    revalidatePath("/employees");
    revalidatePath("/admin/departments");
    revalidatePath("/admin/users");

    return NextResponse.json({
      success: true,
      message: "User governance updated successfully.",
      updated: { ...employeeUpdates, ...memberUpdates },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Internal server error updating user." },
      { status: 500 }
    );
  }
}
