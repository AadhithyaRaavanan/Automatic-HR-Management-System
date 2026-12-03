// ============================================================================
// KPI Server API Authentication & Scoping Helper
// ============================================================================

import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { Database } from "@/types/database.types";
import { supabaseAdmin } from "@/lib/supabase/admin";

export interface CallerContext {
  userId: string;
  email: string;
  role: "admin" | "hr" | "manager" | "employee";
  departmentId: string | null;
  organizationId: string;
}

function normalizeKpiRole(raw?: unknown): CallerContext["role"] | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (cleaned === "superadmin" || cleaned === "admin") return "admin";
  if (cleaned === "hr") return "hr";
  if (cleaned === "manager" || cleaned === "teamlead") return "manager";
  if (cleaned === "employee") return "employee";
  return null;
}

export async function getKpiCallerContext(
  request: NextRequest
): Promise<{ caller: CallerContext | null; errorResponse: NextResponse | null }> {
  try {
    let response = NextResponse.next();
    const supabase = createServerClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL || "https://dummy-project.supabase.co",
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "dummy-anon-key",
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
            cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
            response = NextResponse.next();
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options)
            );
          },
        },
      }
    );

    // 1. Bearer Token Auth first
    const authHeader = request.headers.get("Authorization");
    let user = null;
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.substring(7);
      const { data: tokenUser } = await supabaseAdmin.auth.getUser(token);
      user = tokenUser?.user || null;
    }

    // 2. Fallback to session cookie
    if (!user) {
      const { data: cookieUser } = await supabase.auth.getUser();
      user = cookieUser?.user || null;
    }

    if (!user) {
      return {
        caller: null,
        errorResponse: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
      };
    }

    // Fetch caller employee & organization/role details safely (ignoring missing optional columns/tables)
    let empData: any = null;
    for (const client of [supabaseAdmin as any, supabase as any]) {
      try {
        const res = await client
          .from("employees")
          .select("*")
          .eq("id", user.id)
          .maybeSingle();
        if (!res?.error && res?.data) {
          empData = res.data;
          break;
        }
      } catch {}
    }

    let memberRole: CallerContext["role"] | null = null;
    let memberOrgId = "";
    try {
      const memberRes = await (supabaseAdmin.from("organization_members") as any)
        .select("role, organization_id, status")
        .eq("user_id", user.id)
        .eq("status", "active")
        .maybeSingle();
      if (!memberRes?.error && memberRes?.data) {
        memberRole = normalizeKpiRole(memberRes.data.role);
        memberOrgId = memberRes.data.organization_id || "";
      }
    } catch {}

    if (!memberRole) {
      try {
        const userRoleRes = await (supabaseAdmin.from("user_roles") as any)
          .select("role")
          .eq("user_id", user.id)
          .maybeSingle();
        if (!userRoleRes?.error && userRoleRes?.data?.role) {
          memberRole = normalizeKpiRole(userRoleRes.data.role);
        }
      } catch {}
    }

    const metaRole =
      normalizeKpiRole(user.app_metadata?.user_role) ||
      normalizeKpiRole(user.app_metadata?.role) ||
      normalizeKpiRole(user.user_metadata?.user_role) ||
      normalizeKpiRole(user.user_metadata?.role) ||
      normalizeKpiRole(empData?.role);

    const role: CallerContext["role"] = memberRole || metaRole || "employee";
    const orgId = memberOrgId || empData?.organization_id || "";

    // Onboarding Gate: Admin and HR retain access; active employees are permitted cleanly
    if (role !== "admin" && role !== "hr") {
      const isClaimApproved = user.app_metadata?.onboarding_approved === true;
      const isActiveEmployee = String(empData?.status || "").toLowerCase() === "active";
      if (!isClaimApproved && !isActiveEmployee) {
        const { data: onbProf, error: onbErr } = await (supabaseAdmin as any)
          .from("onboarding_profiles")
          .select("status")
          .eq("user_id", user.id)
          .maybeSingle();

        const onbMissingOrRestricted = Boolean(
          onbErr &&
            (onbErr.code === "PGRST205" ||
              onbErr.code === "42P01" ||
              onbErr.code === "42501" ||
              /permission denied|does not exist|schema cache|could not find the table/i.test(
                onbErr.message || ""
              ))
        );

        const isDbApproved = onbProf?.status === "approved";

        if (!isDbApproved && !onbMissingOrRestricted) {
          return {
            caller: null,
            errorResponse: NextResponse.json(
              {
                error: "Onboarding not approved. Wait until approval.",
                code: "ONBOARDING_NOT_APPROVED",
              },
              { status: 403 }
            ),
          };
        }
      }
    }

    const caller: CallerContext = {
      userId: user.id,
      email: user.email || "",
      role,
      departmentId: empData?.department_id || null,
      organizationId: orgId,
    };

    return { caller, errorResponse: null };
  } catch {
    return {
      caller: null,
      errorResponse: NextResponse.json({ error: "Internal Server Error" }, { status: 500 }),
    };
  }
}

export async function verifyEmployeeAccess(
  caller: CallerContext,
  targetEmployeeId: string
): Promise<boolean> {
  // Employee can only access themselves
  if (caller.role === "employee") {
    return caller.userId === targetEmployeeId;
  }

  // Admin and HR have org-wide access
  if (caller.role === "admin" || caller.role === "hr") {
    return true;
  }

  // Manager: self, direct reports, or same department
  if (caller.role === "manager") {
    if (caller.userId === targetEmployeeId) return true;

    const { data: targetEmp } = await (supabaseAdmin.from("employees") as any)
      .select("id, manager_id, department_id")
      .eq("id", targetEmployeeId)
      .maybeSingle();

    if (!targetEmp) return false;

    if (targetEmp.manager_id === caller.userId) return true;
    if (caller.departmentId && targetEmp.department_id === caller.departmentId) return true;

    return false;
  }

  return false;
}
