import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import { isDemoModeEnabled } from "@/lib/config/demo";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { verifyAdminRouteCaller } from "@/features/auth/admin-guard";
import { getSignedUrl } from "@/features/onboarding/storage";
import { getSupabaseAdminConfigError } from "@/lib/supabase/admin-config";
import { permanentlyDeleteEmployee } from "@/features/admin/delete-employee";
import {
  clearStaleDepartmentHeadReferences,
  resilientUpdate,
} from "@/features/admin/department-members";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const approvedCheck = await requireApprovedUser(request);
  if ("response" in approvedCheck) {
    return approvedCheck.response;
  }
  const callerOrgId = approvedCheck.organizationId;
  const callerRole = approvedCheck.role;
  const callerUserId = approvedCheck.user.id;
  if (!callerOrgId) {
    return NextResponse.json({ error: "Forbidden: Active organization context required." }, { status: 403 });
  }

  const rawId = params?.id || "";
  const cleanId = decodeURIComponent(rawId).trim().replace(/\s+/g, "-");
  if (!cleanId) {
    return NextResponse.json({ error: "Missing employee ID" }, { status: 400 });
  }

  try {
    // 1. Employee Core Details strictly within caller's organization
    let emp: any = null;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId);
    if (isUuid) {
      const { data, error: empErr } = await (supabaseAdmin as any)
        .from("employees")
        .select(`
          *,
          departments:department_id(id, name, code, parent_department_id),
          job_titles:job_title_id(id, title_name),
          manager:manager_id(id, full_name, email)
        `)
        .eq("id", cleanId)
        .eq("organization_id", callerOrgId)
        .maybeSingle();
      if (!empErr) {
        emp = data;
      } else {
        const { data: baseEmp } = await (supabaseAdmin as any)
          .from("employees")
          .select("*")
          .eq("id", cleanId)
          .eq("organization_id", callerOrgId)
          .maybeSingle();
        emp = baseEmp;
      }
    } else {
      const { data, error: empErr } = await (supabaseAdmin as any)
        .from("employees")
        .select(`
          *,
          departments:department_id(id, name, code, parent_department_id),
          job_titles:job_title_id(id, title_name),
          manager:manager_id(id, full_name, email)
        `)
        .eq("organization_id", callerOrgId)
        .ilike("id", `${cleanId}%`)
        .maybeSingle();
      if (!empErr) {
        emp = data;
      } else {
        const { data: baseEmp } = await (supabaseAdmin as any)
          .from("employees")
          .select("*")
          .eq("organization_id", callerOrgId)
          .ilike("id", `${cleanId}%`)
          .maybeSingle();
        emp = baseEmp;
      }
    }

    if (!emp) {
      return NextResponse.json({ error: "Employee not found in your organization." }, { status: 404 });
    }

    const isSelf = emp.id === callerUserId;
    const isPrivileged = callerRole === "admin" || callerRole === "hr";
    let isScopedManager = callerRole === "manager" && emp.manager_id === callerUserId;
    if (callerRole === "manager" && !isSelf && !isScopedManager && emp.department_id) {
      const { data: headedDept } = await (supabaseAdmin as any)
        .from("departments")
        .select("id")
        .eq("organization_id", callerOrgId)
        .eq("id", emp.department_id)
        .eq("department_head_id", callerUserId)
        .maybeSingle();
      isScopedManager = Boolean(headedDept?.id);
    }

    if (!isSelf && !isPrivileged && !isScopedManager) {
      return NextResponse.json(
        { error: "Forbidden: You do not have permission to view this employee profile." },
        { status: 403 }
      );
    }

    const canViewSensitivePii = isSelf || isPrivileged;
    const targetUserId = emp.id;

    // 2. Onboarding profile & documents scoped to caller's org
    let { data: onb } = await (supabaseAdmin as any)
      .from("onboarding_profiles")
      .select("*")
      .eq("user_id", targetUserId)
      .eq("organization_id", callerOrgId)
      .maybeSingle();

    if (!onb && emp?.email) {
      const { data: onbByEmail } = await (supabaseAdmin as any)
        .from("onboarding_profiles")
        .select("*")
        .eq("organization_id", callerOrgId)
        .eq("personal_email", emp.email)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      onb = onbByEmail;
    }

    if (onb) {
      const edu = onb.education_details || {};
      if (!onb.pan_number && (edu.pan_number || edu.pan)) {
        onb.pan_number = edu.pan_number || edu.pan;
      }
      if (!onb.bank_account_number && (edu.bank_account_number || edu.accountNumber || edu.account_number)) {
        onb.bank_account_number = edu.bank_account_number || edu.accountNumber || edu.account_number;
      }
      if (!onb.bank_name && (edu.bank_name || edu.bankName)) {
        onb.bank_name = edu.bank_name || edu.bankName;
      }
      if (!onb.bank_ifsc && (edu.bank_ifsc || edu.ifsc)) {
        onb.bank_ifsc = edu.bank_ifsc || edu.ifsc;
      }
    }

    const actualUserId = onb?.user_id || targetUserId;

    const { data: rawDocs } = await (supabaseAdmin as any)
      .from("onboarding_documents")
      .select("*")
      .eq("organization_id", callerOrgId)
      .eq("user_id", actualUserId)
      .order("uploaded_at", { ascending: true });

    const verifiedDocsMap = onb?.education_details?.verified_docs || {};

    const docs = await Promise.all(
      (rawDocs || []).map(async (d: any) => {
        let signedUrl = "";
        try {
          signedUrl = await getSignedUrl(d.storage_path, 3600);
        } catch {}
        const review = verifiedDocsMap[d.id];
        let status = "VERIFIED";
        if (review) {
          if (review.status === "approved") status = "VERIFIED";
          else if (review.status === "rejected") status = "REJECTED";
          else if (review.status === "pending") status = "PENDING REVIEW";
        } else if (d.status === "pending" || d.document_status === "pending") {
          status = "PENDING REVIEW";
        }
        return {
          ...d,
          doc_label: review?.doc_label || d.doc_label || d.doc_type,
          document_status: status,
          rejection_reason: review?.rejection_reason || null,
          signedUrl,
        };
      })
    );

    // 3. Internship details if any
    let internship: any = null;
    try {
      const { data } = await (supabaseAdmin as any)
        .from("internships")
        .select("*, mentor:mentor_id(id, full_name, email)")
        .eq("organization_id", callerOrgId)
        .eq("employee_id", targetUserId)
        .maybeSingle();
      internship = data;
    } catch {}

    if (!internship && emp && /intern/i.test(emp.job_titles?.title_name || "")) {
      internship = {
        id: `intern-${emp.id}`,
        employee_id: emp.id,
        mentor: emp.manager
          ? { id: emp.manager.id, full_name: emp.manager.full_name, email: emp.manager.email }
          : null,
        start_date: emp.joined_on || emp.created_at?.slice(0, 10),
        end_date: null,
        duration_months: 3,
        status: emp.status === "active" ? "Active" : emp.status || "Active",
        certificate_issued: false,
        job_title: emp.job_titles?.title_name || "Intern",
      };
    }

    // 4. Career History (from table if available, otherwise from education_details.career_timeline)
    let careerHistory: any[] = [];
    try {
      const { data: ch, error: chErr } = await (supabaseAdmin as any)
        .from("employee_career_history")
        .select(`
          *,
          previous_department:previous_department_id(name),
          new_department:new_department_id(name),
          previous_job_title:previous_job_title_id(title_name),
          new_job_title:new_job_title_id(title_name)
        `)
        .eq("organization_id", callerOrgId)
        .eq("employee_id", targetUserId)
        .order("effective_date", { ascending: false });
      if (!chErr && Array.isArray(ch) && ch.length > 0) {
        careerHistory = ch;
      }
    } catch {}

    if (careerHistory.length === 0 && Array.isArray(onb?.education_details?.career_timeline)) {
      careerHistory = onb.education_details.career_timeline;
    }

    if (careerHistory.length === 0 && emp) {
      careerHistory = [
        {
          id: `initial-${emp.id}`,
          effective_date: emp.joined_on || "2026-11-02",
          event_type: "Joined Zenxea",
          notes: `Provisioned as ${emp.job_titles?.title_name || "Specialist"} in ${emp.departments?.name || "Management"} department.`,
        },
      ];
      if (onb?.status === "approved") {
        careerHistory.unshift({
          id: `onb-${emp.id}`,
          effective_date: onb.updated_at ? onb.updated_at.slice(0, 10) : "2026-11-19",
          event_type: "Onboarding Verification Complete",
          notes: "Mandatory identity, banking, and academic credentials verified.",
        });
      }
    }

    // 5. Attendance Summary (attendance_days)
    const { data: recentAttendance } = await (supabaseAdmin as any)
      .from("attendance_days")
      .select("*")
      .eq("organization_id", callerOrgId)
      .eq("employee_id", targetUserId)
      .order("work_date", { ascending: false })
      .limit(60);

    // 6. Attendance Sessions
    const { data: recentSessions } = await (supabaseAdmin as any)
      .from("attendance_sessions")
      .select("*")
      .eq("organization_id", callerOrgId)
      .eq("employee_id", targetUserId)
      .order("work_date", { ascending: false })
      .limit(60);

    // 7. Permissions (from table or education_details.hourly_permissions)
    let permissions: any[] = [];
    try {
      const { data: pr, error: prErr } = await (supabaseAdmin as any)
        .from("permission_requests")
        .select("*")
        .eq("organization_id", callerOrgId)
        .eq("employee_id", targetUserId)
        .order("permission_date", { ascending: false });
      if (!prErr && Array.isArray(pr) && pr.length > 0) {
        permissions = pr;
      }
    } catch {}

    if (permissions.length === 0 && Array.isArray(onb?.education_details?.hourly_permissions)) {
      permissions = onb.education_details.hourly_permissions;
    }

    // 8. Tasks scoped to caller's org
    let tasks: any[] = [];
    try {
      const { data: t } = await (supabaseAdmin as any)
        .from("tasks")
        .select("*")
        .eq("organization_id", callerOrgId)
        .eq("assignee_id", targetUserId)
        .order("created_at", { ascending: false });
      tasks = t || [];
    } catch {}

    // 9. Department and Job Title Lists for Edit Form scoped to caller's org
    const { data: allDepartments } = await (supabaseAdmin as any)
      .from("departments")
      .select("id, name, code, parent_department_id")
      .eq("organization_id", callerOrgId)
      .order("name", { ascending: true });

    const { data: allJobTitles } = await (supabaseAdmin as any)
      .from("job_titles")
      .select("id, title_name, department_id")
      .eq("organization_id", callerOrgId)
      .order("title_name", { ascending: true });

    const { data: allManagers } = await (supabaseAdmin as any)
      .from("employees")
      .select("id, full_name, email")
      .eq("organization_id", callerOrgId)
      .eq("status", "active")
      .order("full_name", { ascending: true });

    const resolvedCategory = onb?.education_details?.employment_category || (internship ? "intern" : "full_time");
    const enhancedEmp = emp
      ? {
          ...emp,
          emergency_contact: canViewSensitivePii ? emp.emergency_contact : null,
          ...(canViewSensitivePii ? {} : { monthly_salary: null }),
          employment_category: emp.employment_category || resolvedCategory,
        }
      : null;

    return NextResponse.json({
      employee: enhancedEmp,
      onboarding: canViewSensitivePii ? onb : null,
      documents: canViewSensitivePii ? (docs || []) : [],
      internship: internship || null,
      careerHistory: careerHistory || [],
      recentAttendance: recentAttendance || [],
      recentSessions: recentSessions || [],
      permissions: permissions || [],
      tasks: tasks || [],
      departments: allDepartments || [],
      jobTitles: allJobTitles || [],
      managers: (allManagers || []).filter((m: any) => m.id !== targetUserId),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to fetch 360 profile" }, { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  // Allow Admin and HR to update profile parameters
  const authResult = await verifyAdminRouteCaller(request, ["admin", "hr"]);
  if ("response" in authResult) {
    return authResult.response;
  }

  const rawId = params?.id || "";
  const cleanId = decodeURIComponent(rawId).trim().replace(/\s+/g, "-");
  if (!cleanId) {
    return NextResponse.json({ error: "Missing employee ID" }, { status: 400 });
  }

  try {
    const adminConfigError = getSupabaseAdminConfigError();
    if (adminConfigError) {
      return NextResponse.json({ error: adminConfigError }, { status: 500 });
    }
    const adminClient = getAdminClient() as any;

    const body = await request.json();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId);
    let emp: any = null;
    if (isUuid) {
      const { data } = await adminClient
        .from("employees")
        .select("*, job_titles:job_title_id(title_name), departments:department_id(name)")
        .eq("id", cleanId)
        .eq("organization_id", authResult.context.organizationId)
        .maybeSingle();
      emp = data;
    } else {
      const { data } = await adminClient
        .from("employees")
        .select("*, job_titles:job_title_id(title_name), departments:department_id(name)")
        .eq("organization_id", authResult.context.organizationId)
        .ilike("id", `${cleanId}%`)
        .maybeSingle();
      emp = data;
    }

    if (!emp) {
      return NextResponse.json({ error: "Employee record not found" }, { status: 404 });
    }

    const targetUserId = emp.id;

    // Handle adding a custom career event
    if (body.action === "add_career_event") {
      const { event_type, effective_date, notes } = body;
      if (!event_type || !effective_date) {
        return NextResponse.json({ error: "Event type and effective date are required." }, { status: 400 });
      }

      const { data: onb } = await adminClient
        .from("onboarding_profiles")
        .select("*")
        .eq("organization_id", authResult.context.organizationId)
        .eq("user_id", targetUserId)
        .maybeSingle();

      const edu = onb?.education_details || {};
      const timeline = Array.isArray(edu.career_timeline) ? [...edu.career_timeline] : [];
      timeline.unshift({
        id: `car-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        effective_date,
        event_type,
        notes: notes || "Career milestone logged by HR.",
        created_at: new Date().toISOString(),
      });
      edu.career_timeline = timeline;

      await adminClient
        .from("onboarding_profiles")
        .update({ education_details: edu, updated_at: new Date().toISOString() })
        .eq("organization_id", authResult.context.organizationId)
        .eq("user_id", targetUserId);

      return NextResponse.json({ success: true, career_timeline: timeline });
    }

    // Prepare Employee updates
    const nowIso = new Date().toISOString();
    const empUpdates: any = {
      updated_at: nowIso,
    };
    const memberUpdates: any = {
      updated_at: nowIso,
    };
    let shouldSyncMembership = false;

    const effectiveDeptInput =
      body.department_id !== undefined ? body.department_id : body.departmentId;
    const effectiveJobTitleInput =
      body.job_title_id !== undefined ? body.job_title_id : body.jobTitleId;

    const ALLOWED_ROLES = new Set(["employee", "team_lead", "manager", "hr", "admin"]);
    let resolvedNextRole: string | null = null;
    if (body.role !== undefined) {
      const normalizedRole = String(body.role || "").trim().toLowerCase();
      if (!ALLOWED_ROLES.has(normalizedRole)) {
        return NextResponse.json({ error: "Invalid role value." }, { status: 400 });
      }
      if (normalizedRole !== String(emp.role || "employee").toLowerCase()) {
        if (authResult.context.role !== "admin") {
          return NextResponse.json(
            { error: "Forbidden: Only Admins can change employee roles." },
            { status: 403 }
          );
        }
        if (targetUserId === authResult.context.userId && normalizedRole !== "admin") {
          return NextResponse.json(
            { error: "You cannot demote your own Admin role." },
            { status: 400 }
          );
        }
        empUpdates.role = normalizedRole;
        memberUpdates.role = normalizedRole;
        shouldSyncMembership = true;
        resolvedNextRole = normalizedRole;
      }
    }

    if (body.full_name !== undefined) empUpdates.full_name = body.full_name.trim();
    if (effectiveDeptInput !== undefined) {
      empUpdates.department_id = effectiveDeptInput || null;
      memberUpdates.department_id = effectiveDeptInput || null;
      shouldSyncMembership = true;
    }
    if (effectiveJobTitleInput !== undefined) {
      empUpdates.job_title_id = effectiveJobTitleInput || null;
      memberUpdates.job_title_id = effectiveJobTitleInput || null;
      shouldSyncMembership = true;
    }
    if (body.work_mode !== undefined) empUpdates.work_mode = body.work_mode;
    // Note: employment_category is persisted via onboarding_profiles.education_details (employees table does not have an employment_category column)
    if (body.manager_id !== undefined) empUpdates.manager_id = body.manager_id || null;
    if (body.shift_start_time !== undefined) {
      empUpdates.shift_start_time = body.shift_start_time;
      memberUpdates.shift_start_time = body.shift_start_time;
      shouldSyncMembership = true;
    }
    if (body.shift_end_time !== undefined) {
      empUpdates.shift_end_time = body.shift_end_time;
      memberUpdates.shift_end_time = body.shift_end_time;
      shouldSyncMembership = true;
    }
    if (body.timezone !== undefined) empUpdates.timezone = body.timezone;
    if (body.work_target_minutes !== undefined) empUpdates.work_target_minutes = Number(body.work_target_minutes) || 480;
    if (body.status !== undefined) {
      empUpdates.status = body.status;
      memberUpdates.status = body.status;
      shouldSyncMembership = true;
    }
    if (body.phone !== undefined) empUpdates.phone = body.phone;
    if (body.emergency_contact !== undefined) empUpdates.emergency_contact = body.emergency_contact;

    const orgId = authResult.context.organizationId || emp.organization_id;

    const empUpdateRes = await resilientUpdate({
      adminClient,
      table: "employees",
      updates: empUpdates,
      filters: [
        { column: "id", value: targetUserId },
        ...(orgId ? [{ column: "organization_id", value: orgId }] : []),
      ],
    });

    if (empUpdateRes.error) {
      return NextResponse.json({ error: empUpdateRes.error.message }, { status: 400 });
    }

    if (shouldSyncMembership) {
      const memUpdateRes = await resilientUpdate({
        adminClient,
        table: "organization_members",
        updates: memberUpdates,
        filters: [
          { column: "user_id", value: targetUserId },
          ...(orgId ? [{ column: "organization_id", value: orgId }] : []),
        ],
        allowMissingTable: true,
      });
      if (memUpdateRes.error) {
        return NextResponse.json({ error: memUpdateRes.error.message }, { status: 500 });
      }
    }

    if (resolvedNextRole) {
      try {
        const { data: authUserRes } = await adminClient.auth.admin.getUserById(targetUserId);
        const existingAppMeta = authUserRes?.user?.app_metadata || {};
        const existingUserMeta = authUserRes?.user?.user_metadata || {};
        await adminClient.auth.admin.updateUserById(targetUserId, {
          app_metadata: {
            ...existingAppMeta,
            role: resolvedNextRole,
            user_role: resolvedNextRole,
          },
          user_metadata: {
            ...existingUserMeta,
            role: resolvedNextRole,
            user_role: resolvedNextRole,
          },
        });
      } catch (metaErr) {
        console.warn("[PATCH /api/employees/[id]] Auth metadata role sync warning:", metaErr);
      }
    }

    if (effectiveDeptInput !== undefined) {
      await clearStaleDepartmentHeadReferences({
        adminClient,
        organizationId: orgId || "",
        employeeId: targetUserId,
        keepDepartmentId: effectiveDeptInput || null,
      });
    }

    // Fetch existing onboarding profile to update or insert (org-scoped)
    const { data: onb } = await adminClient
      .from("onboarding_profiles")
      .select("*")
      .eq("organization_id", orgId)
      .eq("user_id", targetUserId)
      .maybeSingle();

    const edu = onb?.education_details || {};
    const onbUpdates: any = {
      updated_at: new Date().toISOString(),
    };

    if (body.employment_category !== undefined) {
      edu.employment_category = body.employment_category;
    }
    if (body.bank_name !== undefined) onbUpdates.bank_name = body.bank_name;
    if (body.bank_account_number !== undefined) onbUpdates.bank_account_number = body.bank_account_number;
    if (body.bank_ifsc !== undefined) onbUpdates.bank_ifsc = body.bank_ifsc;
    if (body.pan_number !== undefined) onbUpdates.pan_number = body.pan_number;
    if (body.phone !== undefined) onbUpdates.phone = body.phone;
    if (body.highest_qualification !== undefined) {
      onbUpdates.highest_qualification = body.highest_qualification;
      edu.highest_qualification = body.highest_qualification;
    }
    if (Array.isArray(body.all_qualifications)) {
      edu.all_qualifications = body.all_qualifications;
    }

    // Check for designation or department change to automatically append to Career Timeline
    if (
      resolvedNextRole ||
      (body.job_title_id && body.job_title_id !== emp.job_title_id) ||
      (body.department_id && body.department_id !== emp.department_id)
    ) {
      const timeline = Array.isArray(edu.career_timeline) ? [...edu.career_timeline] : [];
      timeline.unshift({
        id: `car-${Date.now()}`,
        effective_date: new Date().toISOString().slice(0, 10),
        event_type: resolvedNextRole ? "System Role Updated" : "Role / Department Updated",
        notes: resolvedNextRole
          ? `Role changed from ${emp.role || "employee"} to ${resolvedNextRole} by ${authResult.context.email || "Admin"}.`
          : `Parameters adjusted by HR Admin (${authResult.context.email || "Admin"}).`,
        created_at: new Date().toISOString(),
      });
      edu.career_timeline = timeline;
    }

    onbUpdates.education_details = edu;

    if (onb) {
      await adminClient
        .from("onboarding_profiles")
        .update(onbUpdates)
        .eq("organization_id", orgId)
        .eq("user_id", targetUserId);
    } else {
      await adminClient
        .from("onboarding_profiles")
        .insert({
          organization_id: orgId,
          user_id: targetUserId,
          full_name: empUpdates.full_name || emp.full_name,
          personal_email: emp.email,
          candidate_type: body.employment_category === "intern" ? "STUDENT_INTERN" : "EXPERIENCED",
          status: "approved",
          ...onbUpdates,
        });
    }

    revalidatePath("/ems");
    revalidatePath("/ems/departments");
    revalidatePath("/ems/employees");
    revalidatePath("/ems/organization");
    revalidatePath("/employees");
    revalidatePath("/admin/departments");
    revalidatePath("/admin/users");

    return NextResponse.json({ success: true, message: "Profile parameters updated successfully." });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to update employee" }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> | { id: string } }
) {
  const authResult = await verifyAdminRouteCaller(request, ["admin"]);
  if ("response" in authResult) {
    return authResult.response;
  }

  const adminConfigError = getSupabaseAdminConfigError();
  if (adminConfigError) {
    return NextResponse.json({ success: false, error: adminConfigError }, { status: 500 });
  }

  const resolvedParams = await Promise.resolve(params);
  const rawId = resolvedParams?.id || "";

  try {
    const result = await permanentlyDeleteEmployee(authResult.context, rawId);
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error || "Failed to delete employee." },
        { status: result.status }
      );
    }

    revalidatePath("/employees");
    revalidatePath("/ems/employees");
    revalidatePath("/admin/users");
    revalidatePath("/tasks");

    return NextResponse.json({
      success: true,
      deletedUserId: result.deletedUserId,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to delete employee." },
      { status: 500 }
    );
  }
}
