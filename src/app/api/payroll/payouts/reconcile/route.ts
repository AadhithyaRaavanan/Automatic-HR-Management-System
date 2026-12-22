import { NextRequest, NextResponse } from "next/server";
import { createHash, createHmac, timingSafeEqual } from "crypto";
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

const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;

function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  timestampHeader: string | null
): { valid: boolean; reason?: string; signedTimestampIso?: string } {
  const secret = process.env.PAYROLL_WEBHOOK_SECRET?.trim();
  if (!secret || !signatureHeader) return { valid: false, reason: "Missing signature" };
  if (!timestampHeader) return { valid: false, reason: "Missing webhook timestamp" };

  const trimmedTs = timestampHeader.trim();
  const parsedSec = /^\d+$/.test(trimmedTs)
    ? Number(trimmedTs)
    : Math.floor(Date.parse(trimmedTs) / 1000);
  if (!Number.isFinite(parsedSec)) {
    return { valid: false, reason: "Invalid webhook timestamp" };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - parsedSec) > WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS) {
    return { valid: false, reason: "Webhook timestamp outside tolerance window" };
  }

  const signedPayload = `${trimmedTs}.${rawBody}`;
  const expected = createHmac("sha256", secret).update(signedPayload).digest("hex");
  const sig = signatureHeader.trim().replace(/^sha256=/i, "");
  if (expected.length !== sig.length) return { valid: false, reason: "Invalid signature" };
  const matches = timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
  return matches
    ? { valid: true, signedTimestampIso: new Date(parsedSec * 1000).toISOString() }
    : { valid: false, reason: "Invalid signature" };
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-payroll-webhook-signature");
  const timestampHeader = request.headers.get("x-payroll-webhook-timestamp");
  const eventIdHeader = request.headers.get("x-payroll-webhook-event-id");
  const webhookCheck = verifyWebhookSignature(rawBody, signature, timestampHeader);
  const isVerifiedWebhook = webhookCheck.valid;

  if (signature && !isVerifiedWebhook) {
    return NextResponse.json(
      { error: webhookCheck.reason || "Invalid webhook signature", code: "INVALID_WEBHOOK_SIGNATURE" },
      { status: 401 }
    );
  }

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
        actorId &&
        existingDemoRun &&
        (existingDemoRun.approved_by === actorId ||
          existingDemoRun.created_by === actorId ||
          existingDemoRun.employee_id === actorId)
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

    let signedEventId: string | null = null;
    if (isVerifiedWebhook) {
      signedEventId = String(body.eventId || "").trim();
      if (!signedEventId) {
        return NextResponse.json(
          { error: "eventId in signed webhook body is required." },
          { status: 400 }
        );
      }
      if (eventIdHeader && eventIdHeader.trim() !== signedEventId) {
        return NextResponse.json(
          {
            error: "x-payroll-webhook-event-id header does not match signed body.eventId.",
            code: "EVENT_ID_MISMATCH",
          },
          { status: 400 }
        );
      }

      const existingEvtRes = await db
        .from("payout_webhook_events")
        .select("id")
        .eq("organization_id", targetOrgId)
        .eq("event_id", signedEventId)
        .maybeSingle();

      if (existingEvtRes?.data?.id) {
        return NextResponse.json({
          ok: true,
          idempotentReplay: true,
          duplicateEvent: true,
          eventId: signedEventId,
        });
      }
      if (existingEvtRes?.error) {
        const errCode = String(existingEvtRes.error.code || "");
        const errMsg = String(existingEvtRes.error.message || "");
        const isMissingTable =
          errCode === "42P01" ||
          errCode === "PGRST205" ||
          /does not exist|schema cache/i.test(errMsg);
        if (!isMissingTable) {
          return NextResponse.json(
            { error: errMsg || "Failed to check webhook event deduplication." },
            { status: 500 }
          );
        }
      }
    }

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

    if (isVerifiedWebhook && signedEventId) {
      const payloadHash = createHash("sha256").update(rawBody).digest("hex");
      const evtRes = await db.from("payout_webhook_events").insert({
        organization_id: targetOrgId,
        event_id: signedEventId,
        payroll_run_id: result.run?.id || runId || null,
        provider_status: rawProviderStatus,
        signed_timestamp: webhookCheck.signedTimestampIso || new Date().toISOString(),
        payload_hash: payloadHash,
      });
      if (evtRes?.error) {
        const errCode = String(evtRes.error.code || "");
        const errMsg = String(evtRes.error.message || "");
        const isMissingOrDup =
          errCode === "23505" ||
          errCode === "42P01" ||
          errCode === "PGRST205" ||
          /duplicate key|does not exist|schema cache/i.test(errMsg);
        if (!isMissingOrDup) {
          return NextResponse.json(
            { error: errMsg || "Failed to record processed webhook event." },
            { status: 500 }
          );
        }
      }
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
