import "server-only";

import { getAdminClient } from "@/lib/supabase/admin";
import {
  getPriorPaidRunsForMonth,
  PersistedPayrollRunRow,
  sanitizePayrollAuditDetails,
  transitionPayrollRunStatus,
} from "@/features/payroll/persistence";
import {
  computePostPaymentRevisionDelta,
  isSupportedPaymentMethod,
  isSyntheticInternalPayoutReference,
} from "@/features/payroll/mock-data";
import { notifyPayrollTransition } from "./payroll-notifications";

export type PayoutProviderStatus = "SETTLED" | "FAILED" | "MISMATCH";

export interface InitiatePayoutParams {
  db?: any;
  organizationId: string;
  runId: string;
  actorId: string;
  idempotencyKey?: string;
  providerName?: string;
}

export interface ReconcilePayoutParams {
  db?: any;
  organizationId: string;
  runId?: string;
  payoutIdempotencyKey?: string;
  actorId?: string | null;
  callerRole?: "admin" | "hr" | null;
  providerStatus: PayoutProviderStatus;
  paymentReference?: string | null;
  settledAmount?: number | null;
  failureReason?: string | null;
}

/**
 * Initiates payout by transitioning APPROVED -> PAYOUT_PENDING with a strict idempotency key.
 * NEVER marks a payslip PAID on initiation alone; settlement must be confirmed via reconcilePayrollPayout.
 */
export async function initiatePayrollPayout(
  params: InitiatePayoutParams
): Promise<
  | { ok: true; run: PersistedPayrollRunRow; idempotentReplay: boolean }
  | { ok: false; code: string; error: string }
> {
  const db = params.db || (getAdminClient() as any);

  const res = await db
    .from("payroll_runs")
    .select("*")
    .eq("id", params.runId)
    .eq("organization_id", params.organizationId)
    .maybeSingle();

  const run = res?.data as PersistedPayrollRunRow | null;
  if (!run) {
    return { ok: false, code: "NOT_FOUND", error: "Payroll run snapshot not found." };
  }
  if (run.employee_id === params.actorId || run.approved_by === params.actorId) {
    return {
      ok: false,
      code: "SELF_PAYOUT_FORBIDDEN",
      error: "Forbidden: Maker-checker separation prohibits initiating payout for a payroll run you approved or own.",
    };
  }

  const idemKey =
    params.idempotencyKey?.trim() ||
    `payroll:${params.organizationId}:${run.employee_id}:${run.payroll_month}:v${run.run_version}`;

  // Idempotent replay when already PAYOUT_PENDING with matching idempotency key
  if (run.status === "PAYOUT_PENDING" && run.payout_idempotency_key === idemKey) {
    return { ok: true, run, idempotentReplay: true };
  }

  if (run.payment_method && !isSupportedPaymentMethod(run.payment_method)) {
    return {
      ok: false,
      code: "UNSUPPORTED_PAYMENT_METHOD",
      error: `Payout initiation blocked: '${run.payment_method}' is not an automated API-verifiable digital payout rail.`,
    };
  }

  if (run.status !== "APPROVED" && run.status !== "FAILED") {
    return {
      ok: false,
      code: "INVALID_STATE",
      error: `Payout initiation requires APPROVED or FAILED status (current: ${run.status}).`,
    };
  }

  const priorPaidRuns = await getPriorPaidRunsForMonth(
    db,
    params.organizationId,
    run.employee_id,
    run.payroll_month,
    run.id
  );
  const revisionDelta = computePostPaymentRevisionDelta({
    revisedNetPay: Number(run.net_pay || 0),
    priorPaidRuns: priorPaidRuns.map((r) => ({
      net_pay: Number(r.net_pay || 0),
      version: r.run_version,
      status: r.status,
    })),
  });
  if (revisionDelta.hasPriorPaid && revisionDelta.payableDelta <= 0) {
    return {
      ok: false,
      code: "NO_PAYABLE_DELTA",
      error:
        revisionDelta.recoveryDue > 0
          ? `Payout blocked: ₹${revisionDelta.priorPaidAmount.toLocaleString("en-IN")} was already paid on a prior revision and revised net pay is lower by ₹${revisionDelta.recoveryDue.toLocaleString("en-IN")} (recovery/adjustment required, no new payout allowed).`
          : `Payout blocked: ₹${revisionDelta.priorPaidAmount.toLocaleString("en-IN")} was already paid on a prior revision with ₹0 remaining payable delta.`,
    };
  }

  const transitionRes = await transitionPayrollRunStatus({
    db,
    organizationId: params.organizationId,
    runId: run.id,
    actorId: params.actorId,
    toStatus: "PAYOUT_PENDING",
    payoutIdempotencyKey: idemKey,
    reason: params.providerName ? `Initiated via ${params.providerName}` : "Payout initiated",
  });

  if (!transitionRes.ok) {
    return { ok: false, code: transitionRes.code, error: transitionRes.error };
  }

  await notifyPayrollTransition({
    organizationId: params.organizationId,
    run: transitionRes.data,
    actorId: params.actorId,
  });

  return { ok: true, run: transitionRes.data, idempotentReplay: false };
}

/**
 * Verified provider settlement callback / reconciliation handler.
 * Transitions PAYOUT_PENDING -> PAID ONLY upon confirmed SETTLED status, non-empty UTR/reference,
 * and exact amount match. Routes mismatches or missing references to RECONCILIATION_REQUIRED,
 * and provider failures to FAILED.
 */
export async function reconcilePayrollPayout(
  params: ReconcilePayoutParams
): Promise<
  | { ok: true; run: PersistedPayrollRunRow; idempotentReplay: boolean }
  | { ok: false; code: string; error: string }
> {
  const db = params.db || (getAdminClient() as any);
  const actorId = params.actorId || null;

  let query = db
    .from("payroll_runs")
    .select("*")
    .eq("organization_id", params.organizationId);

  if (params.runId) {
    query = query.eq("id", params.runId);
  } else if (params.payoutIdempotencyKey) {
    query = query.eq("payout_idempotency_key", params.payoutIdempotencyKey);
  } else {
    return {
      ok: false,
      code: "MISSING_LOOKUP_KEY",
      error: "Either runId or payoutIdempotencyKey is required for reconciliation.",
    };
  }

  const res = await query.maybeSingle();
  const run = res?.data as PersistedPayrollRunRow | null;
  if (!run) {
    return { ok: false, code: "NOT_FOUND", error: "Payroll payout record not found." };
  }

  const trimmedRef = String(params.paymentReference || "").trim();

  // Idempotent replay when already settled with the same reference
  if (run.status === "PAID") {
    if (!trimmedRef || run.payout_reference === trimmedRef) {
      return { ok: true, run, idempotentReplay: true };
    }
    // Conflicting reference on already-PAID run -> audit conflict
    await db.from("payroll_audit_logs").insert({
      organization_id: params.organizationId,
      payroll_run_id: run.id,
      employee_id: run.employee_id,
      payroll_month: run.payroll_month,
      actor_id: actorId,
      action: "PAYOUT_RECONCILIATION_CONFLICT",
      from_status: run.status,
      to_status: run.status,
      details: sanitizePayrollAuditDetails({
        existing_reference: run.payout_reference,
        incoming_reference: trimmedRef,
      }),
    });
    return {
      ok: false,
      code: "CONFLICTING_REFERENCE",
      error: `Run ${run.id} is already PAID under reference ${run.payout_reference}.`,
    };
  }

  if (
    actorId &&
    (run.approved_by === actorId ||
      run.created_by === actorId ||
      run.employee_id === actorId)
  ) {
    return {
      ok: false,
      code: "SELF_VERIFICATION_FORBIDDEN",
      error:
        "Forbidden: Maker-checker separation prohibits verifying settlement (UTR) for a payroll run you created, approved, or own.",
    };
  }

  if (
    run.status !== "PAYOUT_PENDING" &&
    run.status !== "RECONCILIATION_REQUIRED" &&
    run.status !== "FAILED"
  ) {
    return {
      ok: false,
      code: "INVALID_STATE",
      error: `Cannot reconcile payroll run in status ${run.status}. Initiate payout first.`,
    };
  }

  if (params.providerStatus === "SETTLED" && trimmedRef.length >= 6) {
    const dupCheckRes = await db
      .from("payroll_runs")
      .select("id, employee_id, payroll_month, run_version, payout_reference")
      .eq("organization_id", params.organizationId)
      .eq("payout_reference", trimmedRef);
    if (dupCheckRes?.error) {
      return {
        ok: false,
        code: "DB_ERROR",
        error: dupCheckRes.error.message || "Failed to verify duplicate UTR reference.",
      };
    }
    const dupRows = Array.isArray(dupCheckRes?.data)
      ? dupCheckRes.data
      : dupCheckRes?.data
      ? [dupCheckRes.data]
      : [];
    const duplicateRun = dupRows.find((r: any) => r && r.id && r.id !== run.id);
    if (duplicateRun) {
      return {
        ok: false,
        code: "DUPLICATE_UTR",
        error: `UTR / settlement reference "${trimmedRef}" is already assigned to another payroll run (${duplicateRun.payroll_month} v${duplicateRun.run_version ?? "?"}).`,
      };
    }
  }

  let targetStatus: "PAID" | "FAILED" | "RECONCILIATION_REQUIRED";
  let reconciliationReason: string | null = params.failureReason || null;

  if (params.providerStatus === "FAILED") {
    targetStatus = "FAILED";
    reconciliationReason = reconciliationReason || "Provider reported payout failure.";
  } else if (params.providerStatus === "MISMATCH") {
    targetStatus = "RECONCILIATION_REQUIRED";
    reconciliationReason = reconciliationReason || "Provider flagged settlement mismatch.";
  } else {
    // SETTLED: require verified non-empty, non-synthetic UTR/reference AND exact payable net_pay match
    const hasValidRef =
      trimmedRef.length >= 6 && !isSyntheticInternalPayoutReference(trimmedRef);
    const priorPaidRuns = await getPriorPaidRunsForMonth(
      db,
      params.organizationId,
      run.employee_id,
      run.payroll_month,
      run.id
    );
    const revisionDelta = computePostPaymentRevisionDelta({
      revisedNetPay: Number(run.net_pay || 0),
      priorPaidRuns: priorPaidRuns.map((r) => ({
        net_pay: Number(r.net_pay || 0),
        version: r.run_version,
        status: r.status,
      })),
    });
    const expectedNet = revisionDelta.hasPriorPaid
      ? revisionDelta.payableDelta
      : Number(run.net_pay || 0);
    const hasExplicitSettledAmount =
      typeof params.settledAmount === "number" &&
      Number.isFinite(params.settledAmount) &&
      params.settledAmount >= 0;
    const amountMatches =
      hasExplicitSettledAmount &&
      Math.abs(Number(params.settledAmount) - expectedNet) < 0.01;

    // Only a SETTLED after FAILED is "late". A run already in RECONCILIATION_REQUIRED
    // must be able to reach PAID once a valid reference and exact amount are supplied.
    if (run.status === "FAILED") {
      targetStatus = "RECONCILIATION_REQUIRED";
      reconciliationReason = `Late SETTLED callback received while run was in ${run.status} (ref: ${trimmedRef || "none"}, settledAmount: ${params.settledAmount ?? "unspecified"}); manual reconciliation review required.`;
    } else if (!hasValidRef || !amountMatches) {
      targetStatus = "RECONCILIATION_REQUIRED";
      reconciliationReason = !hasValidRef
        ? isSyntheticInternalPayoutReference(trimmedRef)
          ? `Rejected internal placeholder reference (${trimmedRef}). Provide a verified provider/bank transaction ID.`
          : "Missing or invalid provider transaction ID/UTR (minimum 6 characters) on settlement callback."
        : !hasExplicitSettledAmount
        ? `Missing settledAmount on SETTLED callback (expected ${expectedNet}).`
        : `Settled amount (${params.settledAmount}) does not match expected payable amount (${expectedNet}).`;
    } else {
      targetStatus = "PAID";
      reconciliationReason = `Verified settlement reference ${trimmedRef}`;
    }
  }

  const verifiedAt = new Date().toISOString();
  const transitionRes = await transitionPayrollRunStatus({
    db,
    organizationId: params.organizationId,
    runId: run.id,
    actorId,
    toStatus: targetStatus,
    payoutIdempotencyKey: run.payout_idempotency_key || params.payoutIdempotencyKey || undefined,
    payoutReference:
      targetStatus === "PAID" ? trimmedRef || run.payout_reference || undefined : undefined,
    reason: reconciliationReason,
    auditDetails: {
      verified_by: actorId || "webhook",
      verified_at: verifiedAt,
      provider_status: params.providerStatus,
      settled_amount: params.settledAmount ?? null,
    },
  });

  if (!transitionRes.ok) {
    return { ok: false, code: transitionRes.code, error: transitionRes.error };
  }

  await notifyPayrollTransition({
    organizationId: params.organizationId,
    run: transitionRes.data,
    actorId,
    reason: reconciliationReason,
  });

  return { ok: true, run: transitionRes.data, idempotentReplay: false };
}
