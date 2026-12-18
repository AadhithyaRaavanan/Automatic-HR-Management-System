import { NextRequest, NextResponse } from "next/server";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import { getRetentionCreditsOverview } from "@/features/payroll/server/retention-credits-service";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    skipOnboardingCheck: false,
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const monthKey = searchParams.get("month");
    const db = getAdminClient() as any;
    const overview = await getRetentionCreditsOverview({
      db,
      organizationId: auth.context.organizationId,
      callerUserId: auth.context.userId,
      callerEmail: auth.context.email,
      callerRole: auth.context.role,
      monthKey,
    });

    return NextResponse.json(overview, {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load retention credits." },
      { status: 500 }
    );
  }
}
