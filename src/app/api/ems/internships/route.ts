import { NextRequest, NextResponse } from "next/server";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { verifyAdminRouteCaller } from "@/features/auth/admin-guard";
import { resolveUserOrganizationId } from "@/features/ems/teams-store";

export const dynamic = "force-dynamic";

function resolveClient(): any {
  return (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
}

function calculateEndDate(startDateStr: string | null | undefined, months = 3): string {
  try {
    const d = startDateStr ? new Date(startDateStr) : new Date();
    d.setMonth(d.getMonth() + months);
    return d.toISOString().slice(0, 10);
  } catch {
    return "Ongoing";
  }
}

async function fetchOrganizationDepartments(adminClient: any, orgId: string) {
  try {
    let deptRes = await adminClient
      .from("departments")
      .select("id, name, code")
      .eq("organization_id", orgId)
      .order("name");

    if (deptRes.error) {
      deptRes = await adminClient
        .from("departments")
        .select("id, name")
        .eq("organization_id", orgId)
        .order("name");
    }

    if (deptRes.error || !Array.isArray(deptRes.data)) {
      return [];
    }

    return deptRes.data.filter((d: any) => {
      const name = String(d?.name || "").trim().toLowerCase();
      const code = String(d?.code || "").trim().toUpperCase();
      return Boolean(name) && name !== "zen xea root" && code !== "ROOT";
    });
  } catch {
    return [];
  }
}

export async function GET(request: NextRequest) {
  const approvedCheck = await requireApprovedUser(request);
  if ("response" in approvedCheck) {
    return approvedCheck.response;
  }

  const adminClient = resolveClient();
  const orgId = await resolveUserOrganizationId(
    adminClient,
    approvedCheck.user,
    approvedCheck.employee
  );

  try {
    const departments = await fetchOrganizationDepartments(adminClient, orgId);
    const deptById = new Map<string, { id: string; name: string }>(
      departments.map((d: any) => [d.id, { id: d.id, name: d.name }])
    );

    // 1. Query dedicated internships table scoped to caller's organization
    let tableInternships: any[] = [];
    try {
      let tableRes = await adminClient
        .from("internships")
        .select(`
          *,
          employee:employee_id(id, full_name, email, employee_number, work_mode, department_id, departments:department_id(name)),
          mentor:mentor_id(id, full_name, email)
        `)
        .eq("organization_id", orgId)
        .order("start_date", { ascending: false });

      if (tableRes.error) {
        tableRes = await adminClient
          .from("internships")
          .select(`
            *,
            employee:employee_id(id, full_name, email, work_mode, department_id, departments:department_id(name)),
            mentor:mentor_id(id, full_name, email)
          `)
          .eq("organization_id", orgId)
          .order("start_date", { ascending: false });
      }

      if (!tableRes.error && Array.isArray(tableRes.data)) {
        tableInternships = tableRes.data.map((item: any) => {
          const fallbackDept =
            !item?.employee?.departments && item?.employee?.department_id
              ? deptById.get(item.employee.department_id)
              : null;
          if (fallbackDept && item?.employee) {
            return {
              ...item,
              employee: { ...item.employee, departments: fallbackDept },
            };
          }
          return item;
        });
      }
    } catch {}

    const recordedEmployeeIds = new Set(tableInternships.map((i: any) => i.employee_id));

    // 2. Query job titles matching "intern" in caller's organization
    let internTitleIds: string[] = [];
    try {
      const { data: internTitles } = await adminClient
        .from("job_titles")
        .select("id, title_name")
        .eq("organization_id", orgId)
        .ilike("title_name", "%intern%");
      internTitleIds = (internTitles || []).map((t: any) => t.id);
    } catch {}

    // 3. Query employees provisioned as interns (by job title or employment category) in org
    const empById = new Map<string, any>();

    const buildEmpQuery = () => {
      let query = adminClient
        .from("employees")
        .select(`
          id,
          full_name,
          email,
          work_mode,
          status,
          joined_on,
          created_at,
          job_title_id,
          department_id,
          manager_id,
          departments:department_id(id, name),
          job_titles:job_title_id(id, title_name),
          manager:manager_id(id, full_name, email)
        `)
        .eq("organization_id", orgId);

      if (approvedCheck.role === "manager") {
        query = query.eq("manager_id", approvedCheck.userId);
      }
      return query;
    };

    if (internTitleIds.length > 0) {
      try {
        const { data: titleEmps, error: titleEmpErr } = await buildEmpQuery().in(
          "job_title_id",
          internTitleIds
        );
        if (!titleEmpErr && Array.isArray(titleEmps)) {
          for (const emp of titleEmps) {
            empById.set(emp.id, emp);
          }
        }
      } catch {}
    }

    try {
      const { data: categoryEmps, error: catErr } = await buildEmpQuery().eq(
        "employment_category",
        "intern"
      );
      if (!catErr && Array.isArray(categoryEmps)) {
        for (const emp of categoryEmps) {
          empById.set(emp.id, emp);
        }
      }
    } catch {}

    // 4. Transform employees into internship objects for those not in table
    const mappedInterns = Array.from(empById.values())
      .filter((emp: any) => !recordedEmployeeIds.has(emp.id))
      .map((emp: any) => {
        const startDate =
          emp.joined_on || emp.created_at?.slice(0, 10) || new Date().toISOString().slice(0, 10);
        const resolvedDept =
          emp.departments || (emp.department_id ? deptById.get(emp.department_id) : null) || null;
        return {
          id: `intern-${emp.id}`,
          organization_id: orgId,
          employee_id: emp.id,
          employee: {
            id: emp.id,
            full_name: emp.full_name,
            email: emp.email,
            employee_number: `ZX-INT-${emp.id.slice(0, 4).toUpperCase()}`,
            work_mode: emp.work_mode || "remote",
            departments: resolvedDept,
            job_title: emp.job_titles?.title_name || "Intern",
          },
          mentor: emp.manager
            ? {
                id: emp.manager.id,
                full_name: emp.manager.full_name,
                email: emp.manager.email,
              }
            : null,
          start_date: startDate,
          end_date: calculateEndDate(startDate, 3),
          duration_months: 3,
          status: emp.status === "active" ? "Active" : emp.status || "Active",
          certificate_issued: false,
          training_plan: `Standard ${emp.job_titles?.title_name || "Internship"} Training Curriculum`,
          assigned_skills: ["Core Competencies", "Workplace Communication"],
          job_title: emp.job_titles?.title_name || "Intern",
        };
      });

    const allInternships = [...tableInternships, ...mappedInterns];

    return NextResponse.json({ internships: allInternships, departments, organizationId: orgId });
  } catch (err: any) {
    console.error("[api/ems/internships] Failed to fetch internships:", err);
    return NextResponse.json({ internships: [], departments: [], organizationId: orgId });
  }
}

export async function POST(request: NextRequest) {
  const authResult = await verifyAdminRouteCaller(request, ["admin", "hr"]);
  if ("response" in authResult) {
    return authResult.response;
  }
  const orgId = authResult.context.organizationId;
  const adminClient = resolveClient();

  try {
    const body = await request.json();
    const { employeeId, mentorId, startDate, endDate, durationMonths, trainingPlan, assignedSkills } =
      body;

    if (!employeeId || !startDate || !endDate) {
      return NextResponse.json({ error: "Missing required internship dates" }, { status: 400 });
    }

    const { data: targetEmp } = await adminClient
      .from("employees")
      .select("id")
      .eq("id", employeeId)
      .eq("organization_id", orgId)
      .maybeSingle();

    if (!targetEmp) {
      return NextResponse.json(
        { error: "Forbidden: Employee does not belong to your organization." },
        { status: 403 }
      );
    }

    if (mentorId) {
      const { data: targetMentor } = await adminClient
        .from("employees")
        .select("id")
        .eq("id", mentorId)
        .eq("organization_id", orgId)
        .maybeSingle();

      if (!targetMentor) {
        return NextResponse.json(
          { error: "Forbidden: Mentor does not belong to your organization." },
          { status: 403 }
        );
      }
    }

    try {
      const { data, error } = await adminClient
        .from("internships")
        .upsert(
          {
            organization_id: orgId,
            employee_id: employeeId,
            mentor_id: mentorId || null,
            start_date: startDate,
            end_date: endDate,
            duration_months: Number(durationMonths) || 3,
            training_plan: trainingPlan || null,
            assigned_skills: assignedSkills || [],
            status: "Active",
            updated_at: new Date().toISOString(),
          },
          { onConflict: "employee_id" }
        )
        .select()
        .single();

      if (!error && data) {
        return NextResponse.json({ success: true, internship: data });
      }
    } catch {}

    // Fallback if internships table not yet migrated: update manager_id on employee record
    if (mentorId) {
      await adminClient
        .from("employees")
        .update({ manager_id: mentorId })
        .eq("id", employeeId)
        .eq("organization_id", orgId);
    }

    return NextResponse.json({
      success: true,
      internship: {
        id: `intern-${employeeId}`,
        employee_id: employeeId,
        mentor_id: mentorId || null,
        start_date: startDate,
        end_date: endDate,
        duration_months: Number(durationMonths) || 3,
        status: "Active",
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to update internship" }, { status: 500 });
  }
}
