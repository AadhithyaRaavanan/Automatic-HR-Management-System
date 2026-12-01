import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { Database } from "@/types/database.types";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { notify } from "@/features/notifications/notify";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { checkIdempotency, recordIdempotency } from "@/lib/api/idempotency";
import { executeDirectRegularizationReview } from "@/features/requests/regularization-review";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const approvedCheck = await requireApprovedUser(request);
  if ("response" in approvedCheck) {
    return approvedCheck.response;
  }
  try {
    let response = NextResponse.next();
    const authHeader = request.headers.get("authorization");
    let user: any = approvedCheck.user || null;

    if (!user && authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
      const token = authHeader.slice(7).trim();
      const { data: authData, error: tokenErr } = await supabaseAdmin.auth.getUser(token);
      if (!tokenErr && authData?.user) {
        user = authData.user;
      }
    }

    if (!user) {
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

      const { data: authData } = await supabase.auth.getUser();
      user = authData?.user;
    }

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const { requestId, action, reviewNote, idempotencyKey: bodyIdempKey } = body;
    const idempotencyKey =
      request.headers.get("Idempotency-Key") ||
      request.headers.get("x-idempotency-key") ||
      (typeof bodyIdempKey === "string" && bodyIdempKey.trim() ? bodyIdempKey.trim() : null);

    const cachedResponse = await checkIdempotency(
      idempotencyKey,
      user.id,
      "/api/requests/review"
    );
    if (cachedResponse) {
      return cachedResponse;
    }

    const result = await executeDirectRegularizationReview({
      db: supabaseAdmin as any,
      actorId: user.id,
      actorRoleFallback: approvedCheck.role,
      requestId,
      action,
      reviewNote,
    });

    if (result.status !== 200 || !result.body.success) {
      return NextResponse.json({ error: result.body.error }, { status: result.status });
    }

    const targetStatus = result.body.status!;
    const trimmedNote = result.body.review_note!;

    // Trigger Notification to Employee
    if (result.body.employee_id) {
      try {
        await notify({
          userIds: [result.body.employee_id],
          type: targetStatus === "approved" ? "request_approved" : "request_rejected",
          typeGroup: "requests",
          title:
            targetStatus === "approved"
              ? "Attendance Regularization Approved"
              : "Attendance Regularization Rejected",
          body: `Your attendance regularization for ${result.body.work_date || "date"} has been ${targetStatus}.\nReviewer note: "${trimmedNote}"`,
          link: "/requests",
          entityType: "regularization_requests",
          entityId: requestId,
          actorId: user.id,
          dedupeKey: `reg-review:${requestId}:${targetStatus}`,
        });
      } catch (notifErr) {
        console.warn("[Regularization Review Notification Error]:", notifErr);
      }
    }

    const responseBody = {
      success: true,
      status: targetStatus,
      review_note: trimmedNote,
      total_minutes: result.body.total_minutes ?? null,
    };

    await recordIdempotency(
      idempotencyKey,
      user.id,
      "/api/requests/review",
      responseBody,
      200
    );

    return NextResponse.json(responseBody);
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Internal server error during regularization review." },
      { status: 500 }
    );
  }
}
