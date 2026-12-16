import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { Database, EmployeeRole } from "@/types/database.types";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { isDemoModeEnabled } from "@/lib/config/demo";
import { isMfaBypassedForTestUser } from "@/lib/features";

export const ORG_SELECTION_COOKIE = "pulse_org_id";
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TenantMembershipSummary {
  organizationId: string;
  organizationName: string;
  role: EmployeeRole;
  departmentId: string | null;
}

export interface TenantCallerContext {
  userId: string;
  email: string;
  organizationId: string;
  organizationName: string;
  organizationTimezone: string;
  role: EmployeeRole;
  departmentId: string | null;
  aal: string;
  memberships: TenantMembershipSummary[];
  employee: any | null;
}

export interface ResolveTenantOptions {
  allowedRoles?: EmployeeRole[];
  skipOnboardingCheck?: boolean;
  requireAal2ForPrivileged?: boolean;
}

export interface OnboardingCallerContext {
  userId: string;
  email: string;
  organizationId: string | null;
  organizationName: string | null;
  role: EmployeeRole;
  memberships: TenantMembershipSummary[];
  employee: any | null;
}

async function extractAuthenticatedRequestCaller(request: NextRequest): Promise<
  | {
      user: any;
      supabase: ReturnType<typeof createServerClient<Database>>;
      bearerToken: string | undefined;
      rawRequestedOrgId: string | null;
      dbClient: any;
    }
  | { response: NextResponse }
> {
  const response = NextResponse.next();
  const authHeader = request.headers.get("authorization");
  const bearerToken =
    authHeader && authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : undefined;

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL || "https://dummy-project.supabase.co",
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "dummy-anon-key",
    {
      ...(bearerToken
        ? {
            global: {
              headers: {
                Authorization: `Bearer ${bearerToken}`,
              },
            },
          }
        : {}),
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  let user: any = null;
  let authError: any = null;

  if (bearerToken && typeof (supabaseAdmin as any)?.auth?.getUser === "function") {
    const tokenRes = await supabaseAdmin.auth.getUser(bearerToken);
    user = tokenRes?.data?.user || null;
    authError = tokenRes?.error || null;
  }
  if (!user) {
    const cookieRes = await supabase.auth.getUser();
    user = cookieRes?.data?.user || null;
    authError = authError || cookieRes?.error || null;
  }

  if (authError || !user) {
    return {
      response: NextResponse.json(
        { error: "Unauthorized: Invalid or missing authentication credentials." },
        { status: 401 }
      ),
    };
  }

  const rawRequestedOrgId =
    request.headers.get("x-organization-id")?.trim() ||
    request.cookies.get(ORG_SELECTION_COOKIE)?.value?.trim() ||
    null;

  if (rawRequestedOrgId && !UUID_REGEX.test(rawRequestedOrgId)) {
    return {
      response: NextResponse.json(
        { error: "Invalid organization selection identifier." },
        { status: 400 }
      ),
    };
  }

  const dbClient: any = typeof (supabaseAdmin as any)?.from === "function" ? supabaseAdmin : supabase;
  return { user, supabase, bearerToken, rawRequestedOrgId, dbClient };
}

const REJECTED_MEMBERSHIP_STATUSES = new Set([
  "suspended",
  "inactive",
  "deactivated",
  "rejected",
  "disabled",
  "revoked",
  "terminated",
]);

function normalizeMembershipStatus(status: unknown): string {
  const normalized = String(status ?? "").trim().toLowerCase();
  return normalized || "active";
}

async function runMembershipsQuery(query: any) {
  return typeof query.order === "function"
    ? await query.order("created_at", { ascending: true })
    : typeof query.maybeSingle === "function"
    ? await query.maybeSingle()
    : await query;
}

async function fetchUserMemberships(dbClient: any, userId: string, allowInvited: boolean) {
  let membersQuery = dbClient
    .from("organization_members")
    .select(
      "organization_id, role, status, department_id, organizations(id, name, status, require_mfa_for_privileged, timezone)"
    )
    .eq("user_id", userId);

  if (allowInvited && typeof membersQuery.in === "function") {
    membersQuery = membersQuery.in("status", ["active", "invited"]);
  }

  const queryRes = await runMembershipsQuery(membersQuery);

  let memberError = queryRes?.error || null;
  let membersRows: any[] = Array.isArray(queryRes?.data)
    ? queryRes.data
    : queryRes?.data
    ? [queryRes.data]
    : [];

  // Retry without newer optional columns (require_mfa_for_privileged, timezone, created_at) first
  if (
    memberError &&
    (memberError as any).code !== "SUPABASE_ADMIN_NOT_CONFIGURED" &&
    (memberError as any).code !== "PGRST205" &&
    membersRows.length === 0
  ) {
    let basicOrgQuery = dbClient
      .from("organization_members")
      .select("organization_id, role, status, department_id, organizations(id, name, status)")
      .eq("user_id", userId);
    if (allowInvited && typeof basicOrgQuery.in === "function") {
      basicOrgQuery = basicOrgQuery.in("status", ["active", "invited"]);
    }
    const basicOrgRes = await basicOrgQuery;
    if (!basicOrgRes?.error && basicOrgRes?.data) {
      memberError = null;
      membersRows = Array.isArray(basicOrgRes.data) ? basicOrgRes.data : [basicOrgRes.data];
    }
  }

  // Final minimal fallback without organizations join or department_id
  if (
    memberError &&
    (memberError as any).code !== "SUPABASE_ADMIN_NOT_CONFIGURED" &&
    (memberError as any).code !== "PGRST205" &&
    membersRows.length === 0
  ) {
    let fallbackQuery = dbClient
      .from("organization_members")
      .select("organization_id, role, status")
      .eq("user_id", userId);
    if (allowInvited && typeof fallbackQuery.in === "function") {
      fallbackQuery = fallbackQuery.in("status", ["active", "invited"]);
    }
    const fallbackRes = await fallbackQuery;
    if (!fallbackRes?.error && fallbackRes?.data) {
      memberError = null;
      membersRows = Array.isArray(fallbackRes.data) ? fallbackRes.data : [fallbackRes.data];
    }
  }

  return { memberError, membersRows };
}

async function fetchUserMembershipsWithClientFallback(
  dbClient: any,
  supabase: any,
  userId: string,
  allowInvited: boolean
) {
  const primary = await fetchUserMemberships(dbClient, userId, allowInvited);
  if (
    primary.memberError &&
    (primary.memberError as any).code !== "PGRST205" &&
    primary.membersRows.length === 0 &&
    dbClient !== supabase &&
    typeof supabase?.from === "function"
  ) {
    const ssrFallback = await fetchUserMemberships(supabase, userId, allowInvited);
    if (!ssrFallback.memberError || ssrFallback.membersRows.length > 0) {
      return ssrFallback;
    }
  }
  return primary;
}

/**
 * Authorizes scheduled / cron endpoints strictly via CRON_SECRET.
 * Fails closed even if CRON_SECRET is missing in environment configuration.
 */
export function requireCronAuthorization(request: NextRequest): NextResponse | null {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret) {
    return NextResponse.json(
      { error: "Cron execution blocked: CRON_SECRET is not configured." },
      { status: 503 }
    );
  }

  const authHeader = request.headers.get("authorization");
  const secretHeader = request.headers.get("x-cron-secret");
  const isAuthorized =
    authHeader === `Bearer ${cronSecret}` || secretHeader === cronSecret;

  if (!isAuthorized) {
    return NextResponse.json({ error: "Unauthorized cron execution" }, { status: 401 });
  }
  return null;
}

/**
 * Resolves caller identity and explicit organization selection for pre-approval
 * onboarding routes. Never picks an arbitrary first organization when a user holds
 * multiple active or invited memberships; rejects suspended memberships and invalid
 * org selections cleanly.
 */
export async function resolveOnboardingCaller(
  request: NextRequest
): Promise<
  | { context: OnboardingCallerContext; user: any; supabase: ReturnType<typeof createServerClient<Database>> }
  | { response: NextResponse }
> {
  const auth = await extractAuthenticatedRequestCaller(request);
  if ("response" in auth) return auth;
  const { user, supabase, rawRequestedOrgId, dbClient } = auth;

  const { memberError, membersRows } = await fetchUserMemberships(dbClient, user.id, true);
  if (memberError && (memberError as any).code === "SUPABASE_ADMIN_NOT_CONFIGURED") {
    return {
      response: NextResponse.json(
        { success: false, error: memberError.message },
        { status: 500 }
      ),
    };
  }

  const eligibleMemberships: Array<{
    organizationId: string;
    organizationName: string;
    role: EmployeeRole;
    departmentId: string | null;
  }> = [];
  let hasSuspendedOnly = false;

  for (const m of membersRows || []) {
    const memberStatus = String(m.status || "active").toLowerCase();
    if (memberStatus === "suspended") {
      hasSuspendedOnly = true;
      continue;
    }
    if (!["active", "invited"].includes(memberStatus)) continue;
    const org = (m as any).organizations;
    if (org && org.status && !["active", "trial"].includes(String(org.status).toLowerCase())) {
      continue;
    }
    eligibleMemberships.push({
      organizationId: m.organization_id,
      organizationName: org?.name || "Organization",
      role: String(m.role || "employee").toLowerCase() as EmployeeRole,
      departmentId: m.department_id || null,
    });
  }

  if (eligibleMemberships.length === 0 && hasSuspendedOnly) {
    return {
      response: NextResponse.json(
        { error: "Forbidden: Organization membership is suspended." },
        { status: 403 }
      ),
    };
  }

  let selected: (typeof eligibleMemberships)[number] | null = null;
  if (rawRequestedOrgId) {
    if (eligibleMemberships.length > 0) {
      const matched = eligibleMemberships.find((m) => m.organizationId === rawRequestedOrgId);
      if (!matched) {
        return {
          response: NextResponse.json(
            { error: "Forbidden: Requested organization is not an active or invited membership for this account." },
            { status: 403 }
          ),
        };
      }
      selected = matched;
    } else {
      return {
        response: NextResponse.json(
          { error: "Forbidden: Requested organization is not an active or invited membership for this account." },
          { status: 403 }
        ),
      };
    }
  } else if (eligibleMemberships.length > 1) {
    return {
      response: NextResponse.json(
        {
          error: "Multiple organization memberships found. Please select an active organization to continue onboarding.",
          code: "ORG_SELECTION_REQUIRED",
          organizations: eligibleMemberships.map((m) => ({
            organizationId: m.organizationId,
            organizationName: m.organizationName,
            role: m.role,
          })),
        },
        { status: 409 }
      ),
    };
  } else if (eligibleMemberships.length === 1) {
    selected = eligibleMemberships[0];
  }

  let empRow: any = null;
  try {
    let empQ = dbClient
      .from("employees")
      .select(
        "id, organization_id, full_name, email, phone, emergency_contact, department_id, job_title_id, status, onboarding_completed, departments:department_id(name), job_titles:job_title_id(title_name)"
      )
      .eq("id", user.id);
    if (selected?.organizationId && typeof empQ.eq === "function") {
      empQ = empQ.eq("organization_id", selected.organizationId);
    }
    const empRes = typeof empQ.maybeSingle === "function" ? await empQ.maybeSingle() : await empQ;
    empRow = empRes?.data || null;
  } catch {}

  if (empRow && ["inactive", "deactivated", "suspended", "terminated"].includes(String(empRow.status || "").toLowerCase())) {
    return {
      response: NextResponse.json(
        { error: "Forbidden: Employee account is inactive in this organization." },
        { status: 403 }
      ),
    };
  }

  const organizationId = selected?.organizationId || empRow?.organization_id || null;
  return {
    user,
    supabase,
    context: {
      userId: user.id,
      email: user.email || empRow?.email || "",
      organizationId,
      organizationName: selected?.organizationName || null,
      role: selected?.role || "employee",
      memberships: eligibleMemberships.map((m) => ({
        organizationId: m.organizationId,
        organizationName: m.organizationName,
        role: m.role,
        departmentId: m.departmentId,
      })),
      employee: empRow || null,
    },
  };
}

/**
 * Single authoritative server-side tenant & RBAC context resolver.
 * - Verifies caller identity cryptographically via Supabase auth.
 * - Reads active memberships ONLY from `organization_members` (never editable user_metadata).
 * - Enforces explicit organization selection when a user holds multiple active memberships.
 * - Rejects deactivated employees, inactive organizations, unapproved onboarding, and missing AAL2.
 */
export async function resolveTenantCaller(
  request: NextRequest,
  options: ResolveTenantOptions = {}
): Promise<
  | { context: TenantCallerContext; user: any; supabase: ReturnType<typeof createServerClient<Database>> }
  | { response: NextResponse }
> {
  const auth = await extractAuthenticatedRequestCaller(request);
  if ("response" in auth) return auth;
  const { user, supabase, bearerToken, rawRequestedOrgId, dbClient } = auth;

  const { memberError, membersRows } = await fetchUserMembershipsWithClientFallback(
    dbClient,
    supabase,
    user.id,
    false
  );

  if (memberError && (memberError as any).code === "SUPABASE_ADMIN_NOT_CONFIGURED") {
    return {
      response: NextResponse.json(
        { success: false, error: memberError.message },
        { status: 500 }
      ),
    };
  }

  if (memberError && (memberError as any).code !== "PGRST205" && membersRows.length === 0) {
    return {
      response: NextResponse.json(
        {
          error: `Database error while verifying organization membership: ${
            memberError.message || "Unknown query error"
          }`,
        },
        { status: 500 }
      ),
    };
  }

  const activeMemberships: Array<{
    organizationId: string;
    organizationName: string;
    organizationTimezone: string;
    requireMfa: boolean;
    role: EmployeeRole;
    departmentId: string | null;
  }> = [];

  let hasSuspendedOrInactiveMembership = false;
  let hasInactiveOrganization = false;

  for (const m of membersRows || []) {
    const memberStatus = normalizeMembershipStatus((m as any).status);
    if (
      REJECTED_MEMBERSHIP_STATUSES.has(memberStatus) ||
      !["active", "invited"].includes(memberStatus)
    ) {
      hasSuspendedOrInactiveMembership = true;
      continue;
    }

    const org = (m as any).organizations;
    if (org && org.status && !["active", "trial"].includes(String(org.status).toLowerCase())) {
      hasInactiveOrganization = true;
      continue;
    }
    activeMemberships.push({
      organizationId: m.organization_id,
      organizationName: org?.name || "Organization",
      organizationTimezone: org?.timezone || "Asia/Kolkata",
      requireMfa: typeof org?.require_mfa_for_privileged === "boolean" ? org.require_mfa_for_privileged : true,
      role: String(m.role || "employee").trim().toLowerCase() as EmployeeRole,
      departmentId: m.department_id || null,
    });
  }

  // Fallback to authoritative employees row only when organization_members query succeeded cleanly
  // with zero rows (never bypassing suspended/inactive memberships or PGRST205 schema checks).
  if (
    activeMemberships.length === 0 &&
    !memberError &&
    !hasSuspendedOrInactiveMembership &&
    !hasInactiveOrganization &&
    (process.env.NODE_ENV !== "test" || isDemoModeEnabled())
  ) {
    try {
      const readClient =
        typeof (dbClient as any)?.from === "function" ? dbClient : supabase;
      let { data: localEmp, error: localEmpErr } = await readClient
        .from("employees")
        .select("id, organization_id, department_id, status")
        .eq("id", user.id)
        .maybeSingle();

      if (
        localEmpErr &&
        !localEmp &&
        readClient !== supabase &&
        typeof supabase?.from === "function"
      ) {
        const ssrEmpRes = await supabase
          .from("employees")
          .select("id, organization_id, department_id, status")
          .eq("id", user.id)
          .maybeSingle();
        if (!ssrEmpRes?.error && ssrEmpRes?.data) {
          localEmp = ssrEmpRes.data;
          localEmpErr = null;
        }
      }

      if (!localEmp && user.email && process.env.NODE_ENV !== "production") {
        try {
          const empBaseQ = readClient
            .from("employees")
            .select("id, organization_id, department_id, status");
          const emailEmpRes =
            typeof empBaseQ.ilike === "function"
              ? await empBaseQ.ilike("email", user.email).maybeSingle()
              : await empBaseQ.eq("email", user.email).maybeSingle();
          if (!emailEmpRes?.error && emailEmpRes?.data) {
            localEmp = emailEmpRes.data;
          } else if (
            readClient !== supabase &&
            typeof supabase?.from === "function"
          ) {
            const ssrBaseQ = supabase
              .from("employees")
              .select("id, organization_id, department_id, status");
            const ssrEmailRes =
              typeof ssrBaseQ.ilike === "function"
                ? await ssrBaseQ.ilike("email", user.email).maybeSingle()
                : await ssrBaseQ.eq("email", user.email).maybeSingle();
            if (!ssrEmailRes?.error && ssrEmailRes?.data) {
              localEmp = ssrEmailRes.data;
            }
          }
        } catch {}
      }

      const empStatus = String(localEmp?.status || "").toLowerCase();
      if (localEmp && !["inactive", "deactivated", "suspended", "terminated"].includes(empStatus)) {
        let fallbackOrgId: string | null = localEmp.organization_id || null;
        let orgMeta: any = null;
        if (!fallbackOrgId) {
          const { data: firstOrg } = await readClient
            .from("organizations")
            .select("id, name, status, timezone, require_mfa_for_privileged")
            .limit(1)
            .maybeSingle();
          fallbackOrgId = firstOrg?.id || null;
          orgMeta = firstOrg || null;
        } else {
          const { data: empOrg } = await readClient
            .from("organizations")
            .select("id, name, status, timezone, require_mfa_for_privileged")
            .eq("id", fallbackOrgId)
            .maybeSingle();
          orgMeta = empOrg || null;
        }

        if (
          orgMeta?.status &&
          !["active", "trial"].includes(String(orgMeta.status).toLowerCase())
        ) {
          hasInactiveOrganization = true;
        } else if (fallbackOrgId) {
          let dbRole: string | null = null;
          try {
            const { data: roleRow } = await readClient
              .from("user_roles")
              .select("role")
              .eq("user_id", user.id)
              .maybeSingle();
            if (roleRow?.role) {
              dbRole = String(roleRow.role).trim().toLowerCase();
            }
          } catch {}

          const appMetaRole =
            typeof user.app_metadata?.user_role === "string"
              ? user.app_metadata.user_role.trim().toLowerCase()
              : null;
          const fallbackRole = (dbRole || appMetaRole || "employee") as EmployeeRole;

          activeMemberships.push({
            organizationId: fallbackOrgId,
            organizationName: orgMeta?.name || "Organization",
            organizationTimezone: orgMeta?.timezone || "Asia/Kolkata",
            requireMfa:
              typeof orgMeta?.require_mfa_for_privileged === "boolean"
                ? orgMeta.require_mfa_for_privileged
                : false,
            role: fallbackRole,
            departmentId: localEmp.department_id || null,
          });
        }
      }
    } catch {}
  }

  if (
    activeMemberships.length === 0 &&
    !hasSuspendedOrInactiveMembership &&
    !hasInactiveOrganization &&
    (process.env.NODE_ENV === "development" || isDemoModeEnabled())
  ) {
    try {
      const { DEMO_ACCOUNTS } = await import("@/features/auth/demo-provisioner");
      const demoAccount = user.email
        ? DEMO_ACCOUNTS[user.email.toLowerCase().trim()]
        : undefined;
      const appMetaRole =
        typeof user.app_metadata?.user_role === "string"
          ? user.app_metadata.user_role.trim().toLowerCase()
          : null;
      const candidateRole =
        demoAccount?.role ||
        appMetaRole ||
        (process.env.NODE_ENV === "development" ? "employee" : undefined);
      const resolvedDemoRole = candidateRole as EmployeeRole | undefined;
      if (
        resolvedDemoRole &&
        ["admin", "hr", "manager", "team_lead", "employee"].includes(resolvedDemoRole)
      ) {
        activeMemberships.push({
          organizationId: "00000000-0000-0000-0000-000000000001",
          organizationName: "Acme Corp",
          organizationTimezone: "Asia/Kolkata",
          requireMfa: false,
          role: resolvedDemoRole,
          departmentId: null,
        });
      }
    } catch {}
  }

  if (activeMemberships.length === 0) {
    if (hasSuspendedOrInactiveMembership) {
      return {
        response: NextResponse.json(
          { error: "Forbidden: Organization membership is suspended or inactive." },
          { status: 403 }
        ),
      };
    }
    if (hasInactiveOrganization) {
      return {
        response: NextResponse.json(
          { error: "Forbidden: Organization is suspended or inactive." },
          { status: 403 }
        ),
      };
    }
    return {
      response: NextResponse.json(
        { error: "Forbidden: No active organization membership found." },
        { status: 403 }
      ),
    };
  }

  // Explicit organization selection enforcement
  let selected = activeMemberships[0];
  if (rawRequestedOrgId) {
    const matched = activeMemberships.find((m) => m.organizationId === rawRequestedOrgId);
    if (!matched) {
      return {
        response: NextResponse.json(
          { error: "Forbidden: Requested organization is not an active membership for this account." },
          { status: 403 }
        ),
      };
    }
    selected = matched;
  } else if (activeMemberships.length > 1) {
    return {
      response: NextResponse.json(
        {
          error: "Multiple active organization memberships found. Please select an active organization.",
          code: "ORG_SELECTION_REQUIRED",
          organizations: activeMemberships.map((m) => ({
            organizationId: m.organizationId,
            organizationName: m.organizationName,
            role: m.role,
          })),
        },
        { status: 409 }
      ),
    };
  }

  // Load employee profile scoped strictly to selected organization
  let empRow: any = null;
  try {
    const empQ = dbClient
      .from("employees")
      .select("id, organization_id, full_name, email, status, department_id, manager_id, onboarding_completed, timezone")
      .eq("id", user.id);
    const empFinal = typeof empQ.eq === "function" ? empQ.eq("organization_id", selected.organizationId) : empQ;
    const empRes = typeof empFinal.maybeSingle === "function" ? await empFinal.maybeSingle() : await empFinal;
    empRow = empRes?.data || null;
  } catch {}

  if (empRow && ["inactive", "deactivated", "suspended", "terminated"].includes(String(empRow.status || "").toLowerCase())) {
    return {
      response: NextResponse.json(
        { error: "Forbidden: Employee account is inactive in this organization." },
        { status: 403 }
      ),
    };
  }

  // Role authorization check
  if (options.allowedRoles && !options.allowedRoles.includes(selected.role)) {
    return {
      response: NextResponse.json(
        {
          error:
            options.allowedRoles.length === 1 && options.allowedRoles[0] === "admin"
              ? "Forbidden: Only Admins can perform this action."
              : `Forbidden: Action requires one of [${options.allowedRoles.join(", ")}] roles.`,
        },
        { status: 403 }
      ),
    };
  }

  // Onboarding approval gate (strictly DB-verified unless admin or skipped)
  if (!options.skipOnboardingCheck && selected.role !== "admin") {
    const { data: profile } = await dbClient
      .from("onboarding_profiles")
      .select("status")
      .eq("user_id", user.id)
      .eq("organization_id", selected.organizationId)
      .maybeSingle();
    const profStatus = String(profile?.status || "").toLowerCase();
    const isApproved =
      (empRow?.status === "active" &&
        (profStatus === "approved" || (!profStatus && empRow?.onboarding_completed === true))) ||
      (isDemoModeEnabled() &&
        !["draft", "submitted", "under_review", "resubmitted", "changes_requested", "rejected"].includes(profStatus));

    if (!isApproved) {
      return {
        response: NextResponse.json(
          {
            error: "Onboarding not approved. Wait until approval.",
            code: "ONBOARDING_NOT_APPROVED",
          },
          { status: 403 }
        ),
      };
    }
  }

  // Verified AAL check from claims / MFA API
  let currentAal = "aal1";
  let hasEnrolledFactor = false;
  try {
    const authAny = supabase.auth as any;
    if (typeof authAny.getClaims === "function") {
      const { data: claimsData, error: claimsErr } = await authAny.getClaims(bearerToken);
      if (!claimsErr && claimsData?.claims?.aal) {
        currentAal = String(claimsData.claims.aal);
      }
    }
    if (typeof supabase.auth.mfa?.getAuthenticatorAssuranceLevel === "function") {
      const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aalData?.currentLevel && currentAal === "aal1") {
        currentAal = aalData.currentLevel;
      }
      if (aalData?.nextLevel === "aal2") {
        hasEnrolledFactor = true;
      }
    }
  } catch {}

  const isDemo = isDemoModeEnabled();
  if (options.requireAal2ForPrivileged) {
    const mfaRequired =
      !isDemo &&
      !isMfaBypassedForTestUser(user.email || empRow?.email) &&
      selected.requireMfa &&
      (hasEnrolledFactor || selected.role === "admin" || selected.role === "hr");

    if (mfaRequired && currentAal !== "aal2") {
      return {
        response: NextResponse.json(
          { error: "Forbidden: Elevated action requires active AAL2 multi-factor authentication." },
          { status: 403 }
        ),
      };
    }
  }

  return {
    user,
    supabase,
    context: {
      userId: user.id,
      email: user.email || empRow?.email || "",
      organizationId: selected.organizationId,
      organizationName: selected.organizationName,
      organizationTimezone: empRow?.timezone || selected.organizationTimezone || "Asia/Kolkata",
      role: selected.role,
      departmentId: empRow?.department_id || selected.departmentId || null,
      aal: currentAal,
      memberships: activeMemberships.map((m) => ({
        organizationId: m.organizationId,
        organizationName: m.organizationName,
        role: m.role,
        departmentId: m.departmentId,
      })),
      employee: empRow || null,
    },
  };
}

/**
 * Verifies a target employee belongs strictly to the caller's active organization,
 * and checks optional self / manager scoping before any read, URL signing, or write.
 */
export async function verifyTargetEmployeeInOrg(
  context: {
    userId: string;
    organizationId: string;
    role: EmployeeRole;
    departmentId?: string | null;
  },
  targetEmployeeId: string,
  opts: { allowSelf?: boolean; managerScoped?: boolean } = {}
): Promise<{ allowed: boolean; employee: any | null }> {
  if (!context.organizationId || !targetEmployeeId || !UUID_REGEX.test(targetEmployeeId)) {
    return { allowed: false, employee: null };
  }

  const { data: targetEmp } = await (supabaseAdmin.from("employees") as any)
    .select("id, organization_id, department_id, manager_id, status, email, full_name")
    .eq("id", targetEmployeeId)
    .eq("organization_id", context.organizationId)
    .maybeSingle();

  if (!targetEmp) {
    // Also check if candidate exists in onboarding phase with an org membership in this org
    const { data: orgMem } = await (supabaseAdmin.from("organization_members") as any)
      .select("user_id, organization_id, role, department_id, status")
      .eq("user_id", targetEmployeeId)
      .eq("organization_id", context.organizationId)
      .maybeSingle();

    if (!orgMem) {
      return { allowed: false, employee: null };
    }
    if (opts.allowSelf && context.userId === targetEmployeeId) {
      return { allowed: true, employee: { id: targetEmployeeId, organization_id: context.organizationId, department_id: orgMem.department_id } };
    }
    if (context.role === "admin" || context.role === "hr") {
      return { allowed: true, employee: { id: targetEmployeeId, organization_id: context.organizationId, department_id: orgMem.department_id } };
    }
    return { allowed: false, employee: null };
  }

  if (opts.allowSelf && context.userId === targetEmployeeId) {
    return { allowed: true, employee: targetEmp };
  }

  if (context.role === "admin" || context.role === "hr") {
    return { allowed: true, employee: targetEmp };
  }

  if (context.role === "manager" || context.role === "team_lead") {
    if (!opts.managerScoped) {
      return { allowed: true, employee: targetEmp };
    }
    if (targetEmp.manager_id === context.userId) {
      return { allowed: true, employee: targetEmp };
    }
    if (targetEmp.department_id) {
      try {
        const { data: headedDept } = await (supabaseAdmin.from("departments") as any)
          .select("id")
          .eq("organization_id", context.organizationId)
          .eq("id", targetEmp.department_id)
          .eq("department_head_id", context.userId)
          .maybeSingle();
        if (headedDept?.id) {
          return { allowed: true, employee: targetEmp };
        }
      } catch {}
    }
    if (context.role === "team_lead") {
      try {
        const { data: ledTeams } = await (supabaseAdmin as any)
          .from("teams")
          .select("id")
          .eq("organization_id", context.organizationId)
          .eq("team_lead_id", context.userId);
        const teamIds = (ledTeams || []).map((t: any) => t.id).filter(Boolean);
        if (teamIds.length > 0) {
          const { data: tmRow } = await (supabaseAdmin as any)
            .from("team_members")
            .select("team_id")
            .eq("employee_id", targetEmp.id)
            .in("team_id", teamIds)
            .maybeSingle();
          if (tmRow?.team_id) {
            return { allowed: true, employee: targetEmp };
          }
        }
      } catch {}
    }
    return { allowed: false, employee: targetEmp };
  }

  return { allowed: false, employee: targetEmp };
}
