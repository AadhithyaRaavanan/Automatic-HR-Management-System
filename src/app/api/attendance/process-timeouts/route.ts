import { NextRequest, NextResponse } from "next/server";
import { getAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase/admin";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { processSessionTimeouts } from "@/features/attendance/session-timeout";

export const dynamic = "force-dynamic";

function isAuthorizedCronRequest(request: NextRequest): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return false;
  const authHeader = request.headers.get("authorization");
  const secretHeader = request.headers.get("x-cron-secret");
  return authHeader === `Bearer ${cronSecret}` || secretHeader === cronSecret;
}

async function handleProcessTimeouts(request: NextRequest) {
  try {
    const adminClient: any = isSupabaseAdminConfigured() ? getAdminClient() : null;
    const isCron = isAuthorizedCronRequest(request);
    let callerUserId: string | undefined = undefined;
    let organizationId: string | undefined = undefined;
    let fallbackClient: any = null;

    if (!isCron) {
      const approvedCheck = await requireApprovedUser(request);
      if ("response" in approvedCheck) {
        return approvedCheck.response;
      }
      callerUserId = approvedCheck.user.id;
      fallbackClient = approvedCheck.supabase;

      // Resolve organization scope cleanly without failing on missing/restricted tables
      const lookupClient = adminClient || fallbackClient;
      if (lookupClient) {
        try {
          const { data: emp } = await lookupClient
            .from("employees")
            .select("organization_id")
            .eq("id", callerUserId)
            .maybeSingle();
          if (emp?.organization_id) {
            organizationId = String(emp.organization_id);
          }
        } catch {}
      }
    } else if (!adminClient) {
      return NextResponse.json({
        success: true,
        degraded: true,
        mode: "cron",
        timedOut: false,
        anyTimedOut: false,
        checkedCount: 0,
        timedOutCount: 0,
        timedOutSessions: [],
      });
    }

    const result = await processSessionTimeouts({
      adminClient: adminClient || fallbackClient,
      fallbackClient,
      organizationId,
      employeeId: organizationId || isCron ? undefined : callerUserId,
    });

    const timedOutForCaller = callerUserId
      ? result.timedOutSessions.some((s) => s.employeeId === callerUserId)
      : result.timedOutCount > 0;

    return NextResponse.json({
      success: true,
      mode: isCron ? "cron" : organizationId ? "organization" : "user",
      timedOut: timedOutForCaller,
      anyTimedOut: result.timedOutCount > 0,
      ...result,
    });
  } catch (err: any) {
    const msg = String(err?.message || "");
    if (/permission denied|does not exist|schema cache|not properly configured/i.test(msg)) {
      return NextResponse.json({
        success: true,
        degraded: true,
        timedOut: false,
        anyTimedOut: false,
        checkedCount: 0,
        timedOutCount: 0,
        timedOutSessions: [],
      });
    }
    return NextResponse.json(
      { error: msg || "Failed to process attendance timeouts." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  return handleProcessTimeouts(request);
}

export async function GET(request: NextRequest) {
  return handleProcessTimeouts(request);
}
