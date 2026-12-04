import "server-only";

import { supabaseAdmin } from "@/lib/supabase/admin";
import { isDemoModeEnabled } from "@/lib/config/demo";

export type OnboardingGateResult =
  | "ALLOWED"
  | "MUST_CHANGE_PASSWORD"
  | "ONBOARDING_REQUIRED"
  | "PENDING_APPROVAL"
  | "CHANGES_REQUESTED";

/**
 * Single source of truth for employee onboarding access control.
 *
 * Flow order:
 * 1. Admin & HR roles are exempt -> ALLOWED
 * 2. Password change enforcement -> MUST_CHANGE_PASSWORD
 * 3. Onboarding review & document status:
 *    - Document rejected or status changes_requested -> CHANGES_REQUESTED
 *    - Approved & employee active -> ALLOWED
 *    - Submitted & awaiting review -> PENDING_APPROVAL
 *    - Draft / not started -> ONBOARDING_REQUIRED
 */
export async function getOnboardingGate(
  userId: string,
  options?: {
    userRole?: string;
    organizationId?: string;
    mustChangePassword?: boolean;
    appMetadata?: Record<string, any>;
  }
): Promise<OnboardingGateResult> {
  if (!userId) {
    return "ONBOARDING_REQUIRED";
  }

  // 1. Resolve role and must_change_password
  let role = options?.userRole;
  let mustChange = options?.mustChangePassword;

  if (role === undefined || mustChange === undefined) {
    try {
      const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(userId);
      if (authUser?.user) {
        const u = authUser.user;
        role = (u.app_metadata?.user_role || "employee") as string;
        mustChange = Boolean(
          u.app_metadata?.must_change_password ||
            u.user_metadata?.must_change_password
        );
      }
      if (!role || role === "employee") {
        let memQ = (supabaseAdmin as any)
          .from("organization_members")
          .select("role, organization_id")
          .eq("user_id", userId)
          .eq("status", "active");
        if (options?.organizationId) {
          memQ = memQ.eq("organization_id", options.organizationId);
        }
        const { data: memRows } = await memQ;
        if (Array.isArray(memRows) && memRows.length === 1 && memRows[0]?.role) {
          role = String(memRows[0].role);
        }
      }
    } catch (err) {
      console.warn("[getOnboardingGate] Error loading auth user:", err);
    }
  }

  // Exemption: Only Super Admin account retains permanent bypass. HR, Manager, and Employee must onboard.
  const normalizedRole = (role || "employee").toLowerCase();
  if (normalizedRole === "admin") {
    return "ALLOWED";
  }

  if (mustChange) return "MUST_CHANGE_PASSWORD";

  // 2. Fetch onboarding profile and employee record (scoped cleanly to active org when provided)
  try {
    let profQ = (supabaseAdmin as any)
      .from("onboarding_profiles")
      .select("status, education_details")
      .eq("user_id", userId);
    let empQ = (supabaseAdmin as any)
      .from("employees")
      .select("status, onboarding_completed")
      .eq("id", userId);
    if (options?.organizationId) {
      profQ = profQ.eq("organization_id", options.organizationId);
      empQ = empQ.eq("organization_id", options.organizationId);
    }
    const [profRes, empRes] = await Promise.all([profQ.maybeSingle(), empQ.maybeSingle()]);

    const onbProf = profRes.data;
    const emp = empRes.data;

    const statusLower = (onbProf?.status || "").toLowerCase();

    // Any rejected document in verified_docs
    const verifiedDocs = (onbProf?.education_details?.verified_docs) || {};
    const hasRejectedDoc = Object.values(verifiedDocs).some(
      (d: any) => d?.status === "rejected"
    );

    if (
      statusLower === "changes_requested" ||
      statusLower === "rejected" ||
      hasRejectedDoc
    ) {
      return "CHANGES_REQUESTED";
    }

    // ALLOWED when onboarding_profiles.status = 'approved' AND employees.status = 'active',
    // or active employee with onboarding_completed = true when no pending/rejected profile exists,
    // or demo mode without an explicit unapproved onboarding profile.
    if (
      (emp?.status === "active" &&
        (statusLower === "approved" || (!statusLower && emp?.onboarding_completed === true))) ||
      (isDemoModeEnabled() &&
        !["draft", "submitted", "under_review", "resubmitted", "changes_requested", "rejected"].includes(statusLower))
    ) {
      return "ALLOWED";
    }

    // Submitted, awaiting HR review
    if (
      statusLower === "submitted" ||
      statusLower === "under_review" ||
      statusLower === "resubmitted"
    ) {
      return "PENDING_APPROVAL";
    }

    // Not submitted or draft
    return "ONBOARDING_REQUIRED";
  } catch (err) {
    console.error("[getOnboardingGate] Database lookup error:", err);
    return "ONBOARDING_REQUIRED";
  }
}
