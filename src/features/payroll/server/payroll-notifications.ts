import "server-only";

import { notify } from "@/features/notifications/notify";
import { getHrUsers } from "@/features/notifications/recipients";
import {
  formatPayrollDate,
  getVerifiedProviderReference,
  resolvePaymentProviderDisplay,
} from "@/features/payroll/mock-data";
import type { PersistedPayrollRunRow } from "@/features/payroll/persistence";

export interface NotifyPayrollTransitionParams {
  organizationId: string;
  run: PersistedPayrollRunRow;
  actorId?: string | null;
  hrUserIds?: string[];
  reason?: string | null;
}

/**
 * Dispatches transition-once in-app and email notifications for payroll lifecycle events.
 * Uses strict per-run-and-status dedupeKeys so retries never emit duplicate alerts,
 * and ensures only masked payout destinations are included.
 */
export async function notifyPayrollTransition(
  params: NotifyPayrollTransitionParams
): Promise<{ sent: boolean; dedupeKey: string }> {
  const { organizationId, run, actorId, reason } = params;
  const dedupeKey = `payroll-transition:${run.id}:${run.status}`;
  const providerDisplay = resolvePaymentProviderDisplay({
    paymentMethod: run.payment_method,
    maskedDestination: run.masked_payment_destination,
    payoutReference: run.payout_reference,
    status: run.status,
  });
  const maskedDest = run.masked_payment_destination || providerDisplay.methodLabel;

  if (run.status === "NEEDS_REVIEW") {
    const hrIds =
      params.hrUserIds && params.hrUserIds.length > 0
        ? params.hrUserIds
        : await getHrUsers(organizationId);
    if (hrIds.length === 0) return { sent: false, dedupeKey };

    await notify({
      userIds: hrIds,
      organizationId,
      type: "payroll_needs_review",
      typeGroup: "requests",
      title: `Payroll Exception Review Needed (${run.payroll_month})`,
      body: `Payroll draft v${run.run_version} has unresolved attendance, leave, or salary exceptions and requires review before approval.`,
      link: `/payroll?tab=runs&employee_id=${encodeURIComponent(run.employee_id)}`,
      entityType: "payroll_run",
      entityId: run.id,
      actorId: actorId ?? null,
      dedupeKey,
      forceEmail: true,
    });
    return { sent: true, dedupeKey };
  }

  if (run.status === "PAYOUT_PENDING") {
    await notify({
      userIds: [run.employee_id],
      organizationId,
      type: "payroll_published",
      typeGroup: "requests",
      title: `Payslip Published — ${run.payroll_month}`,
      body: `Your payslip is published, view it in the app (${run.payroll_month}).`,
      link: "/payroll",
      entityType: "payroll_run",
      entityId: run.id,
      actorId: actorId ?? null,
      dedupeKey,
      forceEmail: true,
    });
    return { sent: true, dedupeKey };
  }

  if (run.status === "PAID") {
    const paidDate = formatPayrollDate(
      run.paid_at || run.calculation_breakdown?.expectedPayoutDate || null
    );
    const settledOn = paidDate !== "—" ? ` · Paid Date: ${paidDate}` : "";
    const verifiedRef = getVerifiedProviderReference({
      status: run.status,
      payoutReference: run.payout_reference,
    });
    await notify({
      userIds: [run.employee_id],
      organizationId,
      type: "payroll_payout",
      typeGroup: "requests",
      title: `Payout Confirmed — ${run.payroll_month}`,
      body: `Your payslip is published, view it in the app (${run.payroll_month} · ${providerDisplay.summaryText}${settledOn}${verifiedRef ? ` · Ref: ${verifiedRef}` : ""}).`,
      link: "/payroll",
      entityType: "payroll_run",
      entityId: run.id,
      actorId: actorId ?? null,
      dedupeKey,
      forceEmail: true,
    });
    return { sent: true, dedupeKey };
  }

  if (run.status === "FAILED" || run.status === "RECONCILIATION_REQUIRED") {
    const hrIds =
      params.hrUserIds && params.hrUserIds.length > 0
        ? params.hrUserIds
        : await getHrUsers(organizationId);
    if (hrIds.length === 0) return { sent: false, dedupeKey };

    await notify({
      userIds: hrIds,
      organizationId,
      type: "payroll_payout_exception",
      typeGroup: "requests",
      title: `Payroll ${run.status === "FAILED" ? "Payout Failed" : "Reconciliation Required"} (${run.payroll_month})`,
      body: `Run v${run.run_version} (${maskedDest}) transitioned to ${run.status}${reason ? `: ${reason}` : "."}`,
      link: `/payroll?tab=runs&employee_id=${encodeURIComponent(run.employee_id)}`,
      entityType: "payroll_run",
      entityId: run.id,
      actorId: actorId ?? null,
      dedupeKey,
      forceEmail: true,
    });
    return { sent: true, dedupeKey };
  }

  return { sent: false, dedupeKey };
}
