import { NextRequest, NextResponse } from "next/server";
import { requireCronAuthorization } from "@/features/auth/tenant-context";
import { runScheduledMonthlyPayrollDrafts } from "@/features/payroll/server/scheduled-draft-job";

export const dynamic = "force-dynamic";

async function handleScheduledDrafts(request: NextRequest) {
  const authError = requireCronAuthorization(request);
  if (authError) return authError;

  const { searchParams } = new URL(request.url);
  const monthKey = searchParams.get("month")?.trim() || undefined;
  const organizationId = searchParams.get("organization_id")?.trim() || undefined;

  try {
    const summary = await runScheduledMonthlyPayrollDrafts({
      monthKey,
      organizationId,
    });
    return NextResponse.json(summary);
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Scheduled monthly payroll draft job failed." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  return handleScheduledDrafts(request);
}

export async function GET(request: NextRequest) {
  return handleScheduledDrafts(request);
}
