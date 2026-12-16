// ============================================================================
// KPI Server API Authentication & Scoping Helper
// Unified on resolveTenantCaller + strict organization isolation.
// ============================================================================

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { isKpiEnabledForUser } from "@/lib/features";
import { isDemoModeEnabled } from "@/lib/config/demo";
import { findExcelFixtureEmployee } from "@/features/kpi/excel-attendance-fixture";

export interface CallerContext {
  userId: string;
  email: string;
  role: "admin" | "hr" | "manager" | "team_lead" | "employee";
  departmentId: string | null;
  organizationId: string;
}

export async function getKpiCallerContext(
  request: NextRequest
): Promise<{ caller: CallerContext | null; errorResponse: NextResponse | null }> {
  try {
    const result = await resolveTenantCaller(request, {
      skipOnboardingCheck: false,
      requireAal2ForPrivileged: false,
    });

    if ("response" in result) {
      // In local dev / demo fallback mode, do not block /kpi when no active org membership row exists yet
      if (
        process.env.NODE_ENV !== "production" &&
        (process.env.NODE_ENV === "development" || isDemoModeEnabled()) &&
        result.response.status === 403
      ) {
        try {
          const body = await result.response.clone().json();
          if (/no active organization membership found/i.test(String(body?.error || ""))) {
            return {
              caller: {
                userId: "00000000-0000-0000-0000-000000000001",
                email: "aadhithya.raavanan@gmail.com",
                role: "admin",
                departmentId: null,
                organizationId: "00000000-0000-0000-0000-000000000001",
              },
              errorResponse: null,
            };
          }
        } catch {}
      }
      return { caller: null, errorResponse: result.response };
    }

    const mappedRole = result.context.role as CallerContext["role"];

    if (mappedRole !== "admin") {
      return {
        caller: null,
        errorResponse: NextResponse.json(
          { error: "Forbidden: KPI access is restricted to administrators." },
          { status: 403 }
        ),
      };
    }

    if (!isKpiEnabledForUser(result.context.email, mappedRole)) {
      return {
        caller: null,
        errorResponse: NextResponse.json({ error: "KPI feature disabled" }, { status: 404 }),
      };
    }

    return {
      caller: {
        userId: result.context.userId,
        email: result.context.email,
        role: mappedRole,
        departmentId: result.context.departmentId,
        organizationId: result.context.organizationId,
      },
      errorResponse: null,
    };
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
  if (!caller.organizationId || !targetEmployeeId) {
    return false;
  }

  if (caller.userId === targetEmployeeId) {
    return true;
  }

  if (caller.role === "employee") {
    return false;
  }

  // Strictly enforce organization isolation for every non-self access (including admin & HR)
  const { data: targetEmp } = await (supabaseAdmin.from("employees") as any)
    .select("id, manager_id, department_id, organization_id")
    .eq("id", targetEmployeeId)
    .maybeSingle();

  if (targetEmp?.organization_id && targetEmp.organization_id !== caller.organizationId) {
    return false;
  }

  // Locally (non-production), allow admins to view 7-employee dev fixture targets when DB employees table is empty/missing
  if (
    process.env.NODE_ENV !== "production" &&
    caller.role === "admin" &&
    !targetEmp &&
    findExcelFixtureEmployee({ employeeId: targetEmployeeId })
  ) {
    return true;
  }

  let orgMem: any = null;
  if (!targetEmp || !targetEmp.organization_id) {
    // Also check organization_members in case the target user is in the caller's org
    // without a backfilled employees.organization_id or employees row yet.
    const { data: memberRow } = await (supabaseAdmin.from("organization_members") as any)
      .select("user_id, organization_id, role, department_id, status")
      .eq("user_id", targetEmployeeId)
      .eq("organization_id", caller.organizationId)
      .maybeSingle();

    const memberStatus = String(memberRow?.status || "").toLowerCase();
    const hasActiveOrgMembership =
      Boolean(memberRow) && !["suspended", "inactive", "deactivated"].includes(memberStatus);

    // Locally (non-production), allow admins to view legacy employees rows with null organization_id
    // even if organization_members has not been backfilled yet, while still blocking any cross-org row.
    const allowLocalNullOrgAdmin =
      process.env.NODE_ENV !== "production" &&
      caller.role === "admin" &&
      Boolean(targetEmp) &&
      !targetEmp.organization_id;

    if (!hasActiveOrgMembership && !allowLocalNullOrgAdmin) {
      return false;
    }
    orgMem = memberRow;
  }

  if (caller.role === "admin" || caller.role === "hr") {
    return true;
  }

  if (caller.role === "manager") {
    if (targetEmp?.manager_id === caller.userId) return true;
    const targetDeptId = targetEmp?.department_id ?? orgMem?.department_id ?? null;
    if (caller.departmentId && targetDeptId === caller.departmentId) return true;
    return false;
  }

  if (caller.role === "team_lead") {
    if (targetEmp?.manager_id === caller.userId) return true;
    try {
      const { data: ledTeams } = await (supabaseAdmin as any)
        .from("teams")
        .select("id")
        .eq("organization_id", caller.organizationId)
        .eq("team_lead_id", caller.userId);
      const teamIds = (ledTeams || []).map((t: any) => t.id).filter(Boolean);
      if (teamIds.length > 0) {
        const { data: tmRow } = await (supabaseAdmin as any)
          .from("team_members")
          .select("team_id")
          .eq("employee_id", targetEmployeeId)
          .in("team_id", teamIds)
          .maybeSingle();
        if (tmRow?.team_id) return true;
      }
    } catch {}
    return false;
  }

  return false;
}

export type KpiNormalizedRole = "employee" | "team_lead" | "manager" | "hr" | "admin";

export function normalizeKpiRole(rawRole: string | null | undefined): KpiNormalizedRole {
  const r = String(rawRole || "employee").toLowerCase();
  if (r === "admin" || r === "hr" || r === "manager" || r === "team_lead") return r;
  return "employee";
}

export async function resolveTargetKpiRole(
  targetEmployeeId: string,
  organizationId: string | null
): Promise<KpiNormalizedRole> {
  if (organizationId) {
    try {
      const { data: member } = await (supabaseAdmin.from("organization_members") as any)
        .select("role")
        .eq("organization_id", organizationId)
        .eq("user_id", targetEmployeeId)
        .eq("status", "active")
        .maybeSingle();
      if (member?.role) {
        return normalizeKpiRole(member.role);
      }
    } catch {}
  }

  try {
    const { data: emp } = await (supabaseAdmin.from("employees") as any)
      .select("role")
      .eq("id", targetEmployeeId)
      .maybeSingle();
    if (emp?.role) {
      return normalizeKpiRole(emp.role);
    }
  } catch {}

  return "employee";
}

/**
 * Who can write a performance review for whom:
 * - Admin: everyone (except self-review via this endpoint)
 * - HR: everyone except Admin (can review employees, managers, and other HRs)
 * - Manager: only employees (within their scope)
 * - Employee: nobody
 */
export async function canWriteReviewForTarget(
  caller: CallerContext,
  targetEmployeeId: string
): Promise<{ allowed: boolean; targetRole: KpiNormalizedRole; reason?: string }> {
  if (caller.role === "employee") {
    return {
      allowed: false,
      targetRole: "employee",
      reason: "Forbidden: Employees cannot write performance reviews.",
    };
  }

  if (caller.userId === targetEmployeeId) {
    return {
      allowed: false,
      targetRole: caller.role,
      reason: "Self-review is not permitted here. Use Write self-review instead.",
    };
  }

  const inScope = await verifyEmployeeAccess(caller, targetEmployeeId);
  if (!inScope) {
    return {
      allowed: false,
      targetRole: "employee",
      reason: "Forbidden: Employee is outside your review scope.",
    };
  }

  const targetRole = await resolveTargetKpiRole(targetEmployeeId, caller.organizationId);

  if (caller.role === "admin") {
    return { allowed: true, targetRole };
  }

  if (caller.role === "hr") {
    if (targetRole === "admin") {
      return {
        allowed: false,
        targetRole,
        reason: "Forbidden: HR cannot write performance reviews for Admins.",
      };
    }
    return { allowed: true, targetRole };
  }

  if (caller.role === "manager" || caller.role === "team_lead") {
    if (targetRole !== "employee") {
      return {
        allowed: false,
        targetRole,
        reason: "Forbidden: Managers and Team Leads can only write performance reviews for employees.",
      };
    }
    return { allowed: true, targetRole };
  }

  return { allowed: false, targetRole, reason: "Forbidden" };
}

/**
 * Self-review visibility hierarchy:
 * - Own self-review: always visible to self
 * - Employee's self-review: visible to self, Manager (in scope), HR, Admin (not other employees)
 * - Manager's self-review: visible to self, HR, Admin (not other managers or employees)
 * - HR's self-review: visible to self, Admin (not other HRs, managers, or employees)
 * - Admin's self-review: visible only to Admins
 */
export async function canViewSelfReviewOfTarget(
  caller: CallerContext,
  targetEmployeeId: string
): Promise<boolean> {
  if (caller.userId === targetEmployeeId) return true;
  if (caller.role === "employee") return false;

  const inScope = await verifyEmployeeAccess(caller, targetEmployeeId);
  if (!inScope) return false;

  const targetRole = await resolveTargetKpiRole(targetEmployeeId, caller.organizationId);

  if (targetRole === "employee") {
    return caller.role === "team_lead" || caller.role === "manager" || caller.role === "hr" || caller.role === "admin";
  }
  if (targetRole === "team_lead") {
    return caller.role === "manager" || caller.role === "hr" || caller.role === "admin";
  }
  if (targetRole === "manager") {
    return caller.role === "hr" || caller.role === "admin";
  }
  if (targetRole === "hr") {
    return caller.role === "admin";
  }
  // targetRole === "admin"
  return caller.role === "admin";
}
