import { NextRequest, NextResponse } from "next/server";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  getRetentionCreditsOverview,
  syncRetentionCreditsForMonth,
} from "@/features/payroll/server/retention-credits-service";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  try {
    const body = await request.json().catch(() => ({}));
    const payrollMonth = String(body.payrollMonth || body.monthKey || "").trim();

    if (!/^\d{4}-\d{2}$/.test(payrollMonth)) {
      return NextResponse.json(
        { error: "Valid payrollMonth (YYYY-MM) is required." },
        { status: 400 }
      );
    }

    const db = getAdminClient() as any;
    const result = await syncRetentionCreditsForMonth({
      db,
      organizationId: auth.context.organizationId,
      payrollMonth,
      actorId: auth.context.userId,
    });

    const overview = await getRetentionCreditsOverview({
      db,
      organizationId: auth.context.organizationId,
      callerUserId: auth.context.userId,
      callerEmail: auth.context.email,
      callerRole: auth.context.role,
      monthKey: payrollMonth,
    });

    return NextResponse.json(
      {
        success: true,
        ...result,
        overview,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to sync retention credits." },
      { status: 500 }
    );
  }
}
