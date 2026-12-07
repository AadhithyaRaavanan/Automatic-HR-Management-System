import { NextRequest, NextResponse } from "next/server";
import {
  resolveTenantCaller,
  verifyTargetEmployeeInOrg,
} from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import { initiatePayrollPayout } from "@/features/payroll/server/payout-reconciliation";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin", "hr"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  try {
    const body = await request.json();
    const runId = String(body.runId || "").trim();
    const employeeId = String(body.employeeId || "").trim();
    const idempotencyKey = String(body.idempotencyKey || "").trim() || undefined;
    const providerName = String(body.providerName || "").trim() || undefined;

    if (!runId) {
      return NextResponse.json({ error: "runId is required." }, { status: 400 });
    }

    if (employeeId) {
      const targetCheck = await verifyTargetEmployeeInOrg(auth.context, employeeId);
      if (!targetCheck.allowed) {
        return NextResponse.json(
          { error: "Forbidden: Target employee is outside your organization." },
          { status: 403 }
        );
      }
    }

    const db = getAdminClient() as any;
    const result = await initiatePayrollPayout({
      db,
      organizationId: auth.context.organizationId,
      runId,
      actorId: auth.context.userId,
      idempotencyKey,
      providerName,
    });

    if (!result.ok) {
      const status =
        result.code === "NOT_FOUND" ? 404 : result.code === "INVALID_STATE" ? 409 : 400;
      return NextResponse.json({ error: result.error, code: result.code }, { status });
    }

    return NextResponse.json({
      run: result.run,
      idempotentReplay: result.idempotentReplay,
      awaitingSettlement: true,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to initiate payroll payout." },
      { status: 500 }
    );
  }
}
