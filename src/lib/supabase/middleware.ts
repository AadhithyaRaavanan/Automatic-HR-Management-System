import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { Database, EmployeeRole } from "@/types/database.types";
import { isDemoModeEnabled } from "@/lib/config/demo";
import { sanitizeRedirectPath } from "@/features/auth/redirect";
import { applySecurityHeaders } from "@/lib/security/headers";
import {
  FEATURES,
  isKpiEnabledForUser,
  isMfaBypassedForTestUser,
  isTasksEnabledForUser,
} from "@/lib/features";

export async function updateSession(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Demo routes are strictly restricted to demo mode (non-production + opt-in flag)
  if (pathname === "/gallery" || pathname.startsWith("/gallery/")) {
    if (!isDemoModeEnabled()) {
      return new NextResponse(null, { status: 404 });
    }
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/auth/demo-totp") && !isDemoModeEnabled()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // 1. Instant Fast-Path for static assets, images, fonts, and public routes that don't need auth checks
  if (
    pathname === "/auth/confirm" ||
    pathname === "/auth/callback" ||
    pathname === "/forgot-password" ||
    (pathname === "/login" && request.nextUrl.searchParams.has("error")) ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api") ||
    pathname === "/favicon.ico" ||
    /\.(svg|png|jpg|jpeg|gif|webp|woff|woff2|ttf|eot|ico|mp3|wav|ogg)$/i.test(pathname)
  ) {
    return NextResponse.next();
  }

  // Feature flag guards (non-user-scoped flags): redirect server-side to /dashboard
  if (
    (!FEATURES.LOCATIONS && (pathname === "/admin/locations" || pathname.startsWith("/admin/locations/"))) ||
    (!FEATURES.SHIFTS && (pathname === "/admin/shifts" || pathname.startsWith("/admin/shifts/"))) ||
    (!FEATURES.AUDITS && (pathname === "/admin/audits" || pathname.startsWith("/admin/audits/")))
  ) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }

  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const isHttpsRequest = forwardedProto === "https" || request.nextUrl.protocol === "https:";

  // Standard @supabase/ssr server client with native chunked cookie assembly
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
          response = NextResponse.next({
            request: {
              headers: request.headers,
            },
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, {
              ...options,
              path: options?.path ?? "/",
              sameSite: options?.sameSite ?? "lax",
              secure: isHttpsRequest ? (options?.secure ?? false) : false,
            })
          );
        },
      },
    }
  );

  /**
   * Cryptographic JWT Signature & Claims Verification:
   * Uses Supabase's native `supabase.auth.getClaims()`.
   * Standard @supabase/ssr storage automatically stitches chunked cookies (`.0`, `.1`, etc.).
   * - If asymmetric JWKS keys are configured, verifies the signature locally in Web Crypto.
   * - If symmetric HS256 is used (the Supabase default), delegates authoritative verification
   *   to GoTrue via network call without requiring SUPABASE_JWT_SECRET in Vercel.
   * Unverified base64 decoding is never trusted for auth or access control decisions.
   */
  const getVerifiedJwtClaims = async (): Promise<Record<string, any> | null> => {
    try {
      const { data, error } = await supabase.auth.getClaims();
      if (!error && data?.claims) {
        return data.claims;
      }
      return null;
    } catch {
      return null;
    }
  };

  const claims = await getVerifiedJwtClaims();
  const isTokenValid = !!claims && (!claims.exp || claims.exp * 1000 > Date.now());
  const aal = claims?.aal || "aal1";
  const userEmail = (claims?.email || "") as string;

  if (
    (!isKpiEnabledForUser(userEmail) && (pathname === "/kpi" || pathname.startsWith("/kpi/"))) ||
    (!isTasksEnabledForUser(userEmail) && (pathname === "/tasks" || pathname.startsWith("/tasks/")))
  ) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }
  // Never trust mutable user_metadata for roles; use verified JWT/app_metadata or authoritative DB lookup below
  const checkClient = process.env.SUPABASE_SERVICE_ROLE_KEY
    ? createServerClient<Database>(
        process.env.NEXT_PUBLIC_SUPABASE_URL || "",
        process.env.SUPABASE_SERVICE_ROLE_KEY,
        { cookies: { getAll: () => [], setAll: () => {} } }
      )
    : supabase;

  let userRole = (claims?.user_role ||
    claims?.app_metadata?.user_role) as EmployeeRole | undefined;
  let resolvedOrgId: string | undefined =
    request.cookies.get("pulse_org_id")?.value ||
    claims?.organization_id ||
    claims?.app_metadata?.organization_id;

  if (isTokenValid && claims?.sub) {
    let memLookupErrored = false;
    try {
      const selectedCookieOrg = request.cookies.get("pulse_org_id")?.value;
      const memberQ = (checkClient as any)
        .from("organization_members")
        .select("role, organization_id")
        .eq("user_id", claims.sub)
        .eq("status", "active");
      const memberRes = selectedCookieOrg
        ? await memberQ.eq("organization_id", selectedCookieOrg).limit(1)
        : await memberQ.limit(2);
      const memRows = memberRes?.data;
      if (memberRes?.error) {
        memLookupErrored = true;
      } else if (Array.isArray(memRows) && memRows.length === 1 && memRows[0]?.role) {
        userRole = String(memRows[0].role).toLowerCase() as EmployeeRole;
        resolvedOrgId = memRows[0].organization_id;
      } else {
        userRole = undefined;
      }
    } catch {
      memLookupErrored = true;
    }
    if (memLookupErrored && isDemoModeEnabled()) {
      userRole =
        (request.cookies.get("remotehr_role")?.value as EmployeeRole | undefined) ||
        userRole;
    }
  }

  // In demo mode: if role claim is missing from JWT, resolve dynamically from cookie or demo preset email
  if (!userRole && isDemoModeEnabled()) {
    const cookieRole = request.cookies.get("remotehr_role")?.value?.toLowerCase();
    if (cookieRole && ["employee", "team_lead", "manager", "hr", "admin"].includes(cookieRole)) {
      userRole = cookieRole as EmployeeRole;
    } else if (userEmail) {
      const emailLower = userEmail.toLowerCase();
      if (emailLower.includes("admin")) userRole = "admin";
      else if (emailLower.includes("hr")) userRole = "hr";
      else if (emailLower.includes("manager")) userRole = "manager";
      else userRole = "employee";
    }
  }
  userRole = userRole || "employee";

  const isPublicPath =
    pathname.startsWith("/login") ||
    pathname.startsWith("/auth") ||
    pathname.startsWith("/mfa-challenge") ||
    pathname.startsWith("/mfa-setup") ||
    pathname.startsWith("/forgot-password") ||
    pathname === "/privacy" ||
    pathname === "/terms";

  // If unauthenticated user tries to access a protected app route
  if (!isTokenValid && !isPublicPath) {
    // Rescue Supabase Site-URL fallback (?code=...) on "/" before bouncing to /login
    if (pathname === "/" && request.nextUrl.searchParams.get("code")) {
      const url = request.nextUrl.clone();
      url.pathname = "/auth/callback";
      return NextResponse.redirect(url);
    }

    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("redirect", pathname);
    return NextResponse.redirect(url);
  }

  // If authenticated user visits login (do not loop if an error state explicitly landed on /login)
  if (isTokenValid && pathname === "/login" && !request.nextUrl.searchParams.get("error")) {
    try {
      const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aalData?.nextLevel === "aal2" && aal !== "aal2") {
        const url = request.nextUrl.clone();
        url.pathname = "/mfa-challenge";
        return NextResponse.redirect(url);
      }
    } catch {}

    const safeTarget = sanitizeRedirectPath(request.nextUrl.searchParams.get("redirect"), "/");
    const targetUrl = new URL(safeTarget, request.url);
    return NextResponse.redirect(targetUrl);
  }

  // Role-Based Route Guards (RBAC) & Multi-Factor Authentication Enforcement
  if (isTokenValid) {
    const userMeta = (claims?.user_metadata || {}) as Record<string, any>;
    const userId = (claims?.sub || claims?.id) as string | undefined;

    // 2. Enforce temporary password must-change-password (24h) and monthly password expiry (30 days)
    const passwordLastChangedAt = userMeta.password_last_changed_at || claims?.password_last_changed_at;
    const isMonthlyExpired = Boolean(
      passwordLastChangedAt &&
      Date.now() - new Date(passwordLastChangedAt).getTime() > 30 * 24 * 60 * 60 * 1000
    );
    const mustChangePassword = Boolean(claims?.must_change_password || userMeta.must_change_password) || isMonthlyExpired;

    if (mustChangePassword) {
      const expiresAt = userMeta.temp_password_expires_at;
      const createdAt = userMeta.temp_password_created_at;
      const isExpired =
        !isMonthlyExpired &&
        ((expiresAt && new Date(expiresAt).getTime() < Date.now()) ||
        (createdAt && Date.now() - new Date(createdAt).getTime() > 24 * 60 * 60 * 1000));

      // A verified email session can replace the expired temporary password.
      // A session established with that password must still use account recovery.
      const signedInByEmail = Array.isArray(claims?.amr) && claims.amr.some(
        (entry: { method?: string }) => ["otp", "recovery", "magiclink"].includes(entry?.method || "")
      );
      if (isExpired && !signedInByEmail) {
        if (!pathname.startsWith("/login")) {
          const url = request.nextUrl.clone();
          url.pathname = "/login";
          url.search = "";
          url.searchParams.set("error", "expired_temp_password");
          return NextResponse.redirect(url);
        }
        return response;
      }

      if (
        pathname !== "/settings" &&
        pathname !== "/mfa-challenge" &&
        pathname !== "/mfa-setup" &&
        !pathname.startsWith("/auth") &&
        !pathname.startsWith("/login") &&
        !pathname.startsWith("/api")
      ) {
        const url = request.nextUrl.clone();
        url.pathname = "/settings";
        url.searchParams.set("must_change_password", "true");
        if (isMonthlyExpired) url.searchParams.set("reason", "monthly_expiry");
        return NextResponse.redirect(url);
      }
    }

    const passwordOrMfaPage = (mustChangePassword && pathname === "/settings") || pathname === "/mfa-challenge" || pathname === "/mfa-setup";

    // 1. Onboarding Approval Gate (Enforced before General App Access)
    // ONLY Super Admin is exempt (always ALLOWED). HR, Manager, and Employee must onboard and be approved.
    const isSuperAdmin = userRole === "admin";
    let isAllowed = isSuperAdmin;
    let gateStatus: "ALLOWED" | "PENDING_APPROVAL" | "CHANGES_REQUESTED" | "ONBOARDING_REQUIRED" =
      isSuperAdmin ? "ALLOWED" : "ONBOARDING_REQUIRED";

    if (!isSuperAdmin && userId) {
      try {
        let profileQuery = (checkClient as any).from("onboarding_profiles").select("status").eq("user_id", userId);
        let employeeQuery = (checkClient as any).from("employees").select("status, onboarding_completed").eq("id", userId);
        if (resolvedOrgId) {
          profileQuery = profileQuery.eq("organization_id", resolvedOrgId);
          employeeQuery = employeeQuery.eq("organization_id", resolvedOrgId);
        }
        const [onbRes, empRes] = await Promise.all([profileQuery.maybeSingle(), employeeQuery.maybeSingle()]);
        const profStatus = (onbRes.data?.status || "").toLowerCase();
        const empStatus = (empRes.data?.status || "").toLowerCase();
        const empOnboarded = empRes.data?.onboarding_completed === true;

        if (
          (empStatus === "active" && (profStatus === "approved" || (!profStatus && empOnboarded))) ||
          (isDemoModeEnabled() &&
            !["draft", "submitted", "under_review", "resubmitted", "changes_requested", "rejected"].includes(profStatus))
        ) {
          isAllowed = true;
          gateStatus = "ALLOWED";
        } else if (profStatus === "changes_requested" || profStatus === "rejected") {
          gateStatus = "CHANGES_REQUESTED";
        } else if (
          profStatus === "submitted" ||
          profStatus === "under_review" ||
          profStatus === "resubmitted"
        ) {
          gateStatus = "PENDING_APPROVAL";
        } else {
          gateStatus = "ONBOARDING_REQUIRED";
        }
      } catch {
        if (isDemoModeEnabled()) {
          isAllowed = true;
          gateStatus = "ALLOWED";
        } else {
          gateStatus = "ONBOARDING_REQUIRED";
        }
      }
    }

    // Non-ALLOWED routing enforcement:
    if (!isAllowed && !passwordOrMfaPage) {
      const isWhitelisted =
        pathname === "/login" ||
        pathname.startsWith("/login") ||
        pathname.startsWith("/auth") ||
        pathname === "/403" ||
        pathname.startsWith("/api/auth/signout");

      if (gateStatus === "PENDING_APPROVAL") {
        if (pathname !== "/onboarding/pending" && !isWhitelisted) {
          const url = request.nextUrl.clone();
          url.pathname = "/onboarding/pending";
          url.search = "";
          return NextResponse.redirect(url);
        }
      } else {
        // ONBOARDING_REQUIRED or CHANGES_REQUESTED -> /onboarding
        if (
          pathname !== "/onboarding" &&
          !isWhitelisted
        ) {
          const url = request.nextUrl.clone();
          url.pathname = "/onboarding";
          url.search = "";
          return NextResponse.redirect(url);
        }
      }
      return response;
    }

    // If candidate is ALLOWED and visits /onboarding/pending or /onboarding, redirect to dashboard
    if (isAllowed && (pathname === "/onboarding/pending" || pathname === "/onboarding")) {
      const url = request.nextUrl.clone();
      url.pathname = mustChangePassword ? "/settings" : "/dashboard";
      if (mustChangePassword) {
        url.searchParams.set("must_change_password", "true");
        if (isMonthlyExpired) url.searchParams.set("reason", "monthly_expiry");
      }
      return NextResponse.redirect(url);
    }

    // 3. Multi-Factor Authentication Enforcement:
    // - If user has an enrolled factor and current assurance is not aal2 -> /mfa-challenge
    // - If user is HR/Admin in an organization with require_mfa_for_privileged = TRUE,
    //   and user has NO verified factor -> /mfa-setup
    if (aal !== "aal2" && !isMfaBypassedForTestUser(userEmail)) {
      let hasEnrolledFactor = false;
      let effectiveAal = aal;
      try {
        const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        hasEnrolledFactor = aalData?.nextLevel === "aal2";
        if (aalData?.currentLevel) {
          effectiveAal = aalData.currentLevel;
        }
      } catch {}

      if (effectiveAal !== "aal2" && hasEnrolledFactor) {
        if (
          !pathname.startsWith("/mfa-challenge") &&
          !pathname.startsWith("/mfa-setup") &&
          !pathname.startsWith("/auth") &&
          (!pathname.startsWith("/settings") || mustChangePassword) &&
          !pathname.startsWith("/api")
        ) {
          const url = request.nextUrl.clone();
          url.pathname = "/mfa-challenge";
          url.searchParams.set("redirect", pathname);
          return NextResponse.redirect(url);
        }
      } else if (userRole === "hr" || userRole === "admin") {
        let reqMfa = !isDemoModeEnabled();
        try {
          const orgId = resolvedOrgId || claims?.organization_id || claims?.app_metadata?.organization_id;
          if (orgId) {
            const { data: org } = await (supabase as any)
              .from("organizations")
              .select("require_mfa_for_privileged")
              .eq("id", orgId)
              .maybeSingle();
            if (org && typeof org.require_mfa_for_privileged === "boolean") {
              reqMfa = org.require_mfa_for_privileged;
            }
          }
        } catch {}

        if (reqMfa) {
          const isAllowedUnenrolledPath =
            pathname.startsWith("/mfa-setup") ||
            pathname.startsWith("/api/auth") ||
            pathname.startsWith("/auth") ||
            pathname === "/login" ||
            (pathname.startsWith("/settings") && request.nextUrl.searchParams.get("must_change_password") === "true");

          if (!isAllowedUnenrolledPath) {
            const url = request.nextUrl.clone();
            url.pathname = "/mfa-setup";
            url.searchParams.set("redirect", pathname);
            return NextResponse.redirect(url);
          }
        }
      }
    }

    // EMS route guard (Admin, HR, Manager allowed; Employee denied gets /403)
    if (pathname.startsWith("/ems") || pathname.startsWith("/employees")) {
      if (userRole !== "admin" && userRole !== "hr" && userRole !== "manager") {
        const url = request.nextUrl.clone();
        url.pathname = "/403";
        return NextResponse.redirect(url);
      }
    }

    // Team route guard (Manager+)
    if (pathname.startsWith("/team") && userRole === "employee") {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      return NextResponse.redirect(url);
    }

    // Reports route guard (HR+)
    if (
      pathname.startsWith("/reports") &&
      userRole !== "hr" &&
      userRole !== "admin"
    ) {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      return NextResponse.redirect(url);
    }

    // HR route guard (HR and Admin only; unauthorized gets /403)
    if (pathname.startsWith("/hr")) {
      if (userRole !== "admin" && userRole !== "hr") {
        const url = request.nextUrl.clone();
        url.pathname = "/403";
        return NextResponse.redirect(url);
      }
    }

    // Admin route guard (Admin only; HR is allowed on /admin/users directory; unauthorized gets /403)
    if (pathname.startsWith("/admin")) {
      if (pathname.startsWith("/admin/users")) {
        if (userRole !== "admin" && userRole !== "hr") {
          const url = request.nextUrl.clone();
          url.pathname = "/403";
          return NextResponse.redirect(url);
        }
      } else {
        if (userRole !== "admin") {
          const url = request.nextUrl.clone();
          url.pathname = "/403";
          return NextResponse.redirect(url);
        }
      }
    }
  }

  return response;
}
