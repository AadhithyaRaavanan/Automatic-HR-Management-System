import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  PayoutProviderStatus,
  reconcilePayrollPayout,
} from "@/features/payroll/server/payout-reconciliation";
import {
  getDevDemoRunById,
  isDuplicateDevDemoUtr,
  isLocalDevDemoPayrollAllowed,
  transitionDevDemoRunStatus,
} from "@/features/payroll/server/dev-demo-store";
import { isSyntheticInternalPayoutReference } from "@/features/payroll/mock-data";

export const dynamic = "force-dynamic";

function verifyWebhookSignature(rawBody: string, signatureHeader: string | null): boolean {
  const secret = process.env.PAYROLL_WEBHOOK_SECRET?.trim();
  if (!secret || !signatureHeader) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const sig = signatureHeader.trim().replace(/^sha256=/i, "");
  if (expected.length !== sig.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-payroll-webhook-signature");
  const isVerifiedWebhook = verifyWebhookSignature(rawBody, signature);

  let organizationId = "";
  let actorId: string | null = null;
  let callerRole: "admin" | "hr" | null = null;

  if (!isVerifiedWebhook) {
    const auth = await resolveTenantCaller(request, {
      allowedRoles: ["admin", "hr"],
      requireAal2ForPrivileged: false,
    });
    if ("response" in auth) return auth.response;
    organizationId = auth.context.organizationId;
    actorId = auth.context.userId;
    callerRole = auth.context.role === "admin" ? "admin" : "hr";
  }

  try {
    const body = JSON.parse(rawBody || "{}");
    const targetOrgId = organizationId || String(body.organizationId || "").trim();
    const runId = String(body.runId || "").trim() || undefined;
    const payoutIdempotencyKey = String(body.payoutIdempotencyKey || "").trim() || undefined;
    const rawProviderStatus = String(body.providerStatus || "").trim().toUpperCase();
    const paymentReference = String(body.paymentReference || body.utr || "").trim() || undefined;
    const settledAmount =
      body.settledAmount !== undefined && body.settledAmount !== null
        ? Number(body.settledAmount)
        : undefined;
    const failureReason = String(body.failureReason || "").trim() || undefined;

    if (!targetOrgId) {
      return NextResponse.json({ error: "organizationId is required." }, { status: 400 });
    }
    if (!["SETTLED", "FAILED", "MISMATCH"].includes(rawProviderStatus)) {
      return NextResponse.json(
        { error: "providerStatus must be one of SETTLED, FAILED, or MISMATCH." },
        { status: 400 }
      );
    }

    if (isLocalDevDemoPayrollAllowed() && runId?.startsWith("demo-run-")) {
      const existingDemoRun = getDevDemoRunById(runId);
      if (
        callerRole &&
        callerRole !== "admin" &&
        actorId &&
        existingDemoRun?.approved_by &&
        existingDemoRun.approved_by === actorId
      ) {
        return NextResponse.json(
          {
            error:
              "Forbidden: Maker-checker separation prohibits verifying settlement (UTR) for a payroll run you approved.",
            code: "SELF_VERIFICATION_FORBIDDEN",
          },
          { status: 403 }
        );
      }
      if (
        rawProviderStatus === "SETTLED" &&
        paymentReference &&
        isDuplicateDevDemoUtr(paymentReference, runId)
      ) {
        return NextResponse.json(
          {
            error: `UTR / settlement reference "${paymentReference}" is already assigned to another payroll run.`,
            code: "DUPLICATE_UTR",
          },
          { status: 409 }
        );
      }
      const hasValidDemoRef =
        Boolean(paymentReference) &&
        String(paymentReference).length >= 6 &&
        !isSyntheticInternalPayoutReference(paymentReference);
      const nextStatus =
        rawProviderStatus === "SETTLED"
          ? hasValidDemoRef
            ? "PAID"
            : "RECONCILIATION_REQUIRED"
          : rawProviderStatus === "FAILED"
          ? "FAILED"
          : "RECONCILIATION_REQUIRED";
      const updated = transitionDevDemoRunStatus({
        runId,
        nextStatus,
        actorId,
        paymentReference: nextStatus === "PAID" ? paymentReference : undefined,
      });
      if (!updated) {
        return NextResponse.json({ error: "Demo payroll run not found." }, { status: 404 });
      }
      return NextResponse.json({ run: updated, idempotentReplay: false });
    }

    const db = getAdminClient() as any;
    const result = await reconcilePayrollPayout({
      db,
      organizationId: targetOrgId,
      runId,
      payoutIdempotencyKey,
      actorId,
      callerRole,
      providerStatus: rawProviderStatus as PayoutProviderStatus,
      paymentReference,
      settledAmount,
      failureReason,
    });

    if (!result.ok) {
      const status =
        result.code === "NOT_FOUND"
          ? 404
          : result.code === "SELF_VERIFICATION_FORBIDDEN"
          ? 403
          : result.code === "CONFLICTING_REFERENCE" ||
            result.code === "INVALID_STATE" ||
            result.code === "DUPLICATE_UTR"
          ? 409
          : 400;
      return NextResponse.json({ error: result.error, code: result.code }, { status });
    }

    return NextResponse.json({
      run: result.run,
      idempotentReplay: result.idempotentReplay,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to reconcile payroll payout." },
      { status: 500 }
    );
  }
}
