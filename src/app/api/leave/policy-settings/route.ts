import { NextRequest, NextResponse } from "next/server";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import {
  DEFAULT_ZENXEA_POLICY_CONFIG,
  loadZenXeaPolicyConfig,
  mergeZenXeaPolicyConfig,
  saveZenXeaPolicyConfig,
  ZenXeaPolicyConfig,
} from "@/features/leave/policy-config";

export const dynamic = "force-dynamic";

const ZENXEA_POLICY_COOKIE = "zenxea_policy_cfg";

function readPolicyCookie(request: NextRequest): ZenXeaPolicyConfig | null {
  try {
    const raw = request.cookies.get(ZENXEA_POLICY_COOKIE)?.value;
    if (!raw) return null;
    const parsed = JSON.parse(decodeURIComponent(raw));
    if (!parsed || typeof parsed !== "object") return null;
    return mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, parsed);
  } catch {
    return null;
  }
}

async function resolveCallerOrg(
  db: any,
  fallbackDb: any,
  userId: string,
  fallbackRole?: string
) {
  let member: any = null;
  let emp: any = null;

  for (const client of [db, fallbackDb].filter((c) => c && typeof c.from === "function")) {
    if (!member) {
      try {
        const res = await client
          .from("organization_members")
          .select("role, organization_id")
          .eq("user_id", userId)
          .maybeSingle();
        if (!res?.error && res?.data) member = res.data;
      } catch {}
    }
    if (!emp) {
      try {
        const res = await client
          .from("employees")
          .select("organization_id")
          .eq("id", userId)
          .maybeSingle();
        if (!res?.error && res?.data) emp = res.data;
      } catch {}
    }
  }

  return {
    role: String(member?.role || fallbackRole || "employee").toLowerCase(),
    organizationId:
      member?.organization_id ||
      emp?.organization_id ||
      "00000000-0000-0000-0000-000000000001",
  };
}

export async function GET(request: NextRequest) {
  const authCheck = await requireApprovedUser(request);
  if ("response" in authCheck) {
    return authCheck.response;
  }

  try {
    const db = (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
    const userDb = (authCheck as any).supabase;
    const { organizationId } = await resolveCallerOrg(
      db,
      userDb,
      authCheck.userId,
      authCheck.role
    );
    const dbConfig = await loadZenXeaPolicyConfig(db, organizationId, userDb);
    const cookieConfig = readPolicyCookie(request);

    const useCookie =
      cookieConfig &&
      (!dbConfig.updatedAt ||
        (cookieConfig.updatedAt && cookieConfig.updatedAt > dbConfig.updatedAt));

    const config = useCookie ? cookieConfig : dbConfig;
    return NextResponse.json({ organization_id: organizationId, config });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load leave policy settings" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  const authCheck = await requireApprovedUser(request);
  if ("response" in authCheck) {
    return authCheck.response;
  }

  try {
    const db = (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
    const userDb = (authCheck as any).supabase;
    const { role, organizationId } = await resolveCallerOrg(
      db,
      userDb,
      authCheck.userId,
      authCheck.role
    );

    if (role !== "hr" && role !== "admin") {
      return NextResponse.json(
        { error: "Only HR or Admin users can modify leave and attendance policy settings." },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
    }

    const cookieBaseline = readPolicyCookie(request);
    const patchedBody = cookieBaseline
      ? mergeZenXeaPolicyConfig(cookieBaseline, body)
      : body;

    const { config, persistedToDb, warning, error } = await saveZenXeaPolicyConfig(
      db,
      organizationId,
      authCheck.userId,
      patchedBody,
      userDb
    );

    if (error) {
      return NextResponse.json(
        { error: error.message || "Failed to persist policy settings" },
        { status: 500 }
      );
    }

    const res = NextResponse.json({
      success: true,
      organization_id: organizationId,
      config,
      persistedToDb,
      warning: warning || null,
    });

    try {
      res.cookies.set(ZENXEA_POLICY_COOKIE, encodeURIComponent(JSON.stringify(config)), {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
      });
    } catch {}

    return res;
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to update leave policy settings" },
      { status: 500 }
    );
  }
}
