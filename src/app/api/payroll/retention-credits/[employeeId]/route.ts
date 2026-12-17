import { NextRequest, NextResponse } from "next/server";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  getRetentionCreditsOverview,
  updateRetentionAccountForEmployee,
} from "@/features/payroll/server/retention-credits-service";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ employeeId: string }> | { employeeId: string } }
) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  try {
    const resolved = await Promise.resolve(params);
    const employeeId = String(resolved?.employeeId || "").trim();
    if (!employeeId) {
      return NextResponse.json({ error: "employeeId is required." }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const db = getAdminClient() as any;

    const { searchParams } = new URL(request.url);
    const monthKey = searchParams.get("month") || (typeof body.month_key === "string" ? body.month_key : null);

    const account = await updateRetentionAccountForEmployee({
      db,
      organizationId: auth.context.organizationId,
      employeeId,
      actorId: auth.context.userId,
      noticePeriodMonths:
        typeof body.notice_period_months === "number" ? body.notice_period_months : undefined,
      noticeStartDate:
        body.notice_start_date !== undefined ? body.notice_start_date : undefined,
      relievingDate:
        body.relieving_date !== undefined ? body.relieving_date : undefined,
      ktCompleted:
        body.kt_completed !== undefined ? Boolean(body.kt_completed) : undefined,
      ktNotes: body.kt_notes !== undefined ? body.kt_notes : undefined,
      status: body.status || undefined,
      payoutReference:
        body.payout_reference !== undefined ? body.payout_reference : undefined,
      reason: body.reason !== undefined ? body.reason : undefined,
      adjustmentAmount:
        typeof body.adjustment_amount === "number" ? body.adjustment_amount : undefined,
    });

    const overview = await getRetentionCreditsOverview({
      db,
      organizationId: auth.context.organizationId,
      callerUserId: auth.context.userId,
      callerRole: auth.context.role,
      monthKey,
    });

    return NextResponse.json(
      { success: true, account, overview },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (err: any) {
    const msg = String(err?.message || "Failed to update retention credit account.");
    const status = /not found/i.test(msg)
      ? 404
      : /blocked|required|excluded|valid bank|separation of duties/i.test(msg)
      ? 400
      : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
