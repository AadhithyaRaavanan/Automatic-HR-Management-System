import { NextRequest, NextResponse } from "next/server";
import { getAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase/admin";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { processShiftNotifications } from "@/features/attendance/shift-notifications";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const approvedCheck = await requireApprovedUser(request);
  if ("response" in approvedCheck) {
    return approvedCheck.response;
  }

  try {
    if (!isSupabaseAdminConfigured()) {
      return NextResponse.json(
        { error: "Server configuration missing Supabase Admin credentials." },
        { status: 500 }
      );
    }

    const adminClient: any = getAdminClient();
    const result = await processShiftNotifications({
      adminClient,
      employeeId: approvedCheck.user.id,
      organizationId: approvedCheck.organizationId,
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to evaluate shift reminders." },
      { status: 500 }
    );
  }
}
