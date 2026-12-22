import "server-only";

import { createHash } from "crypto";
import { getAdminClient } from "@/lib/supabase/admin";
import type {
  PayrollCalculationInput,
  PayrollCalculationResult,
} from "@/features/payroll/engine";
import {
  PaymentMethodType,
  PayrollRunStatus,
  isPayslipPublishedToEmployee,
  maskBankAccount,
  maskEmail,
  maskPhone,
  maskUpiId,
} from "@/features/payroll/mock-data";

export interface PersistedPayrollRunRow {
  id: string;
  organization_id: string;
  employee_id: string;
  payroll_month: string;
  run_version: number;
  status: PayrollRunStatus;
  policy_version: string;
  input_fingerprint: string;
  calculation_breakdown: PayrollCalculationResult;
  source_snapshot: Record<string, unknown>;
  exceptions: unknown[];
  has_blocking_exceptions: boolean;
  actual_worked_days: number;
  paid_leave_days: number;
  unpaid_days: number;
  payable_working_days: number;
  gross_pay: number;
  total_deductions: number;
  net_pay: number;
  payment_method: PaymentMethodType | null;
  masked_payment_destination: string | null;
  payout_idempotency_key: string | null;
  payout_reference: string | null;
  approved_by: string | null;
  approved_at: string | null;
  paid_at: string | null;
  supersedes_run_id: string | null;
  revision_reason: string | null;
  payslip_published?: boolean | null;
  created_by: string | null;
  kpi_incentive_amount?: number | null;
  created_at?: string;
  updated_at?: string;
}

export type PayrollRepoResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      code:
        | "NOT_FOUND"
        | "SNAPSHOT_IMMUTABLE"
        | "BLOCKING_EXCEPTIONS"
        | "STALE_INPUTS"
        | "INVALID_TRANSITION"
        | "MISSING_IDEMPOTENCY_KEY"
        | "MISSING_REVISION_REASON"
        | "CAS_CONFLICT"
        | "PAYOUT_PENDING_LOCKED"
        | "RECONCILIATION_REQUIRED_LOCKED"
        | "DB_ERROR";
      error: string;
    };

const SENSITIVE_KEY_PATTERN =
  /(upi_?id|account_?number|bank_?account|payout_?link_?(email|phone))/i;

/**
 * Recursively strips/masks raw UPI IDs, bank account numbers, or payout link contact details
 * before persisting audit logs.
 */
export function sanitizePayrollAuditDetails(
  input: Record<string, unknown>
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input || {})) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      if (typeof val === "string") {
        const lower = key.toLowerCase();
        if (lower.includes("upi")) clean[key] = maskUpiId(val);
        else if (lower.includes("email")) clean[key] = maskEmail(val);
        else if (lower.includes("phone")) clean[key] = maskPhone(val);
        else clean[key] = maskBankAccount(val);
      } else {
        clean[key] = "[REDACTED]";
      }
      continue;
    }
    if (val && typeof val === "object" && !Array.isArray(val)) {
      clean[key] = sanitizePayrollAuditDetails(val as Record<string, unknown>);
    } else {
      clean[key] = val;
    }
  }
  return clean;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = stableSortValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Computes a deterministic SHA-256 fingerprint over all calculation inputs
 * so approval & payout steps can reject stale snapshots if attendance/leaves/salary changed.
 */
export function computePayrollInputFingerprint(input: PayrollCalculationInput): string {
  const canonicalPayload = stableSortValue({
    monthKey: input.monthKey,
    employee: {
      id: input.employee.id,
      joined_on: input.employee.joined_on,
      exit_date: input.employee.exit_date ?? null,
      status: input.employee.status ?? null,
      timezone: input.employee.timezone ?? null,
      designation: input.employee.designation ?? null,
      employment_category: input.employee.employment_category ?? null,
    },
    salaryProfile: input.salaryProfile
      ? {
          id: input.salaryProfile.id,
          monthly_salary: input.salaryProfile.monthly_salary,
          earnings: input.salaryProfile.earnings ?? [],
          fixed_deductions: input.salaryProfile.fixed_deductions ?? [],
        }
      : null,
    salarySegments: (input.salarySegments || []).map((s) => ({
      id: s.id,
      monthly_salary: s.monthly_salary,
      effective_from: s.effective_from ?? null,
      effective_to: s.effective_to ?? null,
    })),
    attendanceDays: [...input.attendanceDays].sort((a, b) =>
      a.work_date.localeCompare(b.work_date)
    ),
    regularizations: [...(input.regularizations || [])].sort((a, b) =>
      a.id.localeCompare(b.id)
    ),
    leaveRequests: [...input.leaveRequests].sort((a, b) => a.id.localeCompare(b.id)),
    leaveBalances: [...input.leaveBalances].sort((a, b) =>
      a.leave_type_code.localeCompare(b.leave_type_code)
    ),
    holidays: [...input.holidays].sort((a, b) => a.date.localeCompare(b.date)),
    policy: (() => {
      if (!input.policy) return {};
      if (!input.policy.kpiIncentiveConfig?.enabled) {
        const { kpiIncentiveConfig: _omitKpiCfg, ...restPolicy } = input.policy;
        return restPolicy;
      }
      return input.policy;
    })(),
    ...(input.policy?.kpiIncentiveConfig?.enabled && input.kpiSnapshot
      ? {
          kpiSnapshot: {
            evaluationMonthKey: input.kpiSnapshot.evaluationMonthKey,
            overallScore: input.kpiSnapshot.overallScore,
            dataStatus: input.kpiSnapshot.dataStatus ?? null,
            employmentCategory: input.kpiSnapshot.employmentCategory ?? null,
            manualOverrideAmount: input.kpiSnapshot.manualOverrideAmount ?? null,
            manualOverrideReason: input.kpiSnapshot.manualOverrideReason ?? null,
          },
        }
      : {}),
  });

  return createHash("sha256").update(JSON.stringify(canonicalPayload)).digest("hex");
}

export function detectStalePayrollInputs(
  runRow: Pick<PersistedPayrollRunRow, "input_fingerprint">,
  currentInputFingerprint: string
): { isStale: boolean; expectedFingerprint: string; currentFingerprint: string } {
  return {
    isStale: runRow.input_fingerprint !== currentInputFingerprint,
    expectedFingerprint: runRow.input_fingerprint,
    currentFingerprint: currentInputFingerprint,
  };
}

async function appendPayrollAuditLog(
  db: any,
  entry: {
    organizationId: string;
    payrollRunId?: string | null;
    employeeId?: string | null;
    payrollMonth?: string | null;
    actorId?: string | null;
    action: string;
    fromStatus?: string | null;
    toStatus?: string | null;
    details?: Record<string, unknown>;
  }
): Promise<void> {
  await db.from("payroll_audit_logs").insert({
    organization_id: entry.organizationId,
    payroll_run_id: entry.payrollRunId ?? null,
    employee_id: entry.employeeId ?? null,
    payroll_month: entry.payrollMonth ?? null,
    actor_id: entry.actorId ?? null,
    action: entry.action,
    from_status: entry.fromStatus ?? null,
    to_status: entry.toStatus ?? null,
    details: sanitizePayrollAuditDetails(entry.details || {}),
  });
}

export async function getLatestRunForMonth(
  db: any,
  organizationId: string,
  employeeId: string,
  payrollMonth: string
): Promise<{ data: PersistedPayrollRunRow | null; error: any }> {
  const res = await db
    .from("payroll_runs")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("employee_id", employeeId)
    .eq("payroll_month", payrollMonth)
    .order("run_version", { ascending: false })
    .limit(1)
    .maybeSingle();

  return { data: (res?.data as PersistedPayrollRunRow) || null, error: res?.error || null };
}

const MUTABLE_DRAFT_STATUSES: PayrollRunStatus[] = ["DRAFT", "NEEDS_REVIEW"];

function buildPayrollRunRowPayload(params: {
  organizationId: string;
  actorId: string;
  runVersion: number;
  status: PayrollRunStatus;
  calculation: PayrollCalculationResult;
  inputFingerprint: string;
  paymentMethod?: PaymentMethodType | null;
  maskedPaymentDestination?: string | null;
  createdBy?: string | null;
  supersedesRunId?: string | null;
  revisionReason?: string | null;
}): Record<string, any> {
  const { calculation } = params;
  return {
    organization_id: params.organizationId,
    employee_id: calculation.employeeId,
    payroll_month: calculation.monthKey,
    run_version: params.runVersion,
    status: params.status,
    policy_version: calculation.policyVersion,
    input_fingerprint: params.inputFingerprint,
    calculation_breakdown: calculation,
    source_snapshot: calculation.sourceIds,
    exceptions: calculation.exceptions,
    has_blocking_exceptions: calculation.hasBlockingExceptions,
    actual_worked_days: calculation.actualWorkedDays,
    paid_leave_days: calculation.paidLeaveDays,
    unpaid_days: calculation.unpaidDays,
    payable_working_days: calculation.payableWorkingDays,
    gross_pay: calculation.grossPay,
    total_deductions: calculation.totalDeductions,
    net_pay: calculation.netPay,
    payment_method: params.paymentMethod ?? null,
    masked_payment_destination: params.maskedPaymentDestination ?? null,
    created_by: params.createdBy ?? params.actorId,
    ...(params.supersedesRunId ? { supersedes_run_id: params.supersedesRunId } : {}),
    ...(params.revisionReason ? { revision_reason: params.revisionReason } : {}),
    ...(calculation.kpiIncentive
      ? { kpi_incentive_amount: calculation.kpiIncentive.incentiveAmount }
      : {}),
  };
}

/**
 * Persists or updates a calculated Phase 2 payroll snapshot.
 * Allowed ONLY while the latest run is absent, DRAFT, or NEEDS_REVIEW.
 * Finalized (APPROVED / PAYOUT_PENDING / PAID) snapshots cannot be overwritten directly.
 */
export async function upsertPayrollDraftSnapshot(params: {
  db?: any;
  organizationId: string;
  actorId: string;
  calculation: PayrollCalculationResult;
  inputFingerprint: string;
  paymentMethod?: PaymentMethodType | null;
  maskedPaymentDestination?: string | null;
}): Promise<PayrollRepoResult<PersistedPayrollRunRow>> {
  const db = params.db || (getAdminClient() as any);
  const { organizationId, actorId, calculation, inputFingerprint } = params;

  const { data: latest, error: fetchErr } = await getLatestRunForMonth(
    db,
    organizationId,
    calculation.employeeId,
    calculation.monthKey
  );
  if (fetchErr) {
    return { ok: false, code: "DB_ERROR", error: fetchErr.message || "Failed to load run" };
  }

  if (latest && !MUTABLE_DRAFT_STATUSES.includes(latest.status)) {
    return {
      ok: false,
      code: "SNAPSHOT_IMMUTABLE",
      error: `Payroll snapshot v${latest.run_version} is ${latest.status} and cannot be overwritten. Create a revision instead.`,
    };
  }

  const nextStatus: PayrollRunStatus = calculation.hasBlockingExceptions
    ? "NEEDS_REVIEW"
    : "DRAFT";

  const payload = buildPayrollRunRowPayload({
    organizationId,
    actorId,
    runVersion: latest ? latest.run_version : 1,
    status: nextStatus,
    calculation,
    inputFingerprint,
    paymentMethod: params.paymentMethod ?? null,
    maskedPaymentDestination: params.maskedPaymentDestination ?? null,
    createdBy: latest?.created_by ?? actorId,
  });

  let saved: PersistedPayrollRunRow | null = null;
  let saveErr: any = null;

  const runSave = async (rowPayload: Record<string, any>) =>
    latest
      ? db
          .from("payroll_runs")
          .update(rowPayload)
          .eq("id", latest.id)
          .eq("organization_id", organizationId)
          .eq("status", latest.status)
          .select("*")
          .single()
      : db.from("payroll_runs").insert(rowPayload).select("*").single();

  let res = await runSave(payload);
  if (
    res?.error &&
    "kpi_incentive_amount" in payload &&
    /kpi_incentive_amount|schema cache|does not exist/i.test(String(res.error.message || ""))
  ) {
    const { kpi_incentive_amount: _omit, ...fallbackPayload } = payload;
    res = await runSave(fallbackPayload);
  }
  saved = res?.data;
  saveErr = res?.error;

  if (latest && !saveErr && !saved) {
    return {
      ok: false,
      code: "CAS_CONFLICT",
      error: "Draft payroll snapshot was modified concurrently.",
    };
  }
  if (saveErr || !saved) {
    return {
      ok: false,
      code: "DB_ERROR",
      error: saveErr?.message || "Failed to save draft payroll snapshot",
    };
  }

  await appendPayrollAuditLog(db, {
    organizationId,
    payrollRunId: saved.id,
    employeeId: saved.employee_id,
    payrollMonth: saved.payroll_month,
    actorId,
    action: "DRAFT_UPSERTED",
    fromStatus: latest?.status ?? null,
    toStatus: saved.status,
    details: {
      run_version: saved.run_version,
      net_pay: saved.net_pay,
      has_blocking_exceptions: saved.has_blocking_exceptions,
      input_fingerprint: saved.input_fingerprint,
      masked_payment_destination: saved.masked_payment_destination,
    },
  });

  return { ok: true, data: saved };
}

const ALLOWED_TRANSITIONS: Record<PayrollRunStatus, PayrollRunStatus[]> = {
  DRAFT: ["NEEDS_REVIEW", "APPROVED"],
  NEEDS_REVIEW: ["DRAFT", "APPROVED"],
  APPROVED: ["PAYOUT_PENDING"],
  PAYOUT_PENDING: ["PAID", "FAILED", "RECONCILIATION_REQUIRED"],
  FAILED: ["PAYOUT_PENDING", "RECONCILIATION_REQUIRED"],
  RECONCILIATION_REQUIRED: ["PAYOUT_PENDING", "PAID", "FAILED"],
  PAID: [],
};

/**
 * Transitions a payroll run across lifecycle states while enforcing:
 * - Valid state machine transitions
 * - Blocking exception checks & stale-input guards prior to APPROVED
 * - Payout idempotency key requirement prior to PAYOUT_PENDING / PAID
 * - Append-only audit logging
 */
export async function transitionPayrollRunStatus(params: {
  db?: any;
  organizationId: string;
  runId: string;
  actorId: string | null;
  toStatus: PayrollRunStatus;
  currentInputFingerprint?: string;
  payoutIdempotencyKey?: string;
  payoutReference?: string;
  reason?: string;
  auditDetails?: Record<string, any>;
}): Promise<PayrollRepoResult<PersistedPayrollRunRow>> {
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

  const allowed = ALLOWED_TRANSITIONS[run.status] || [];
  if (!allowed.includes(params.toStatus)) {
    return {
      ok: false,
      code: "INVALID_TRANSITION",
      error: `Invalid transition from ${run.status} to ${params.toStatus}.`,
    };
  }

  if (params.toStatus === "APPROVED") {
    if (run.has_blocking_exceptions) {
      return {
        ok: false,
        code: "BLOCKING_EXCEPTIONS",
        error: "Cannot approve payroll snapshot while blocking exceptions remain unresolved.",
      };
    }
    if (params.currentInputFingerprint) {
      const stale = detectStalePayrollInputs(run, params.currentInputFingerprint);
      if (stale.isStale) {
        await appendPayrollAuditLog(db, {
          organizationId: params.organizationId,
          payrollRunId: run.id,
          employeeId: run.employee_id,
          payrollMonth: run.payroll_month,
          actorId: params.actorId,
          action: "STALE_INPUT_BLOCKED",
          fromStatus: run.status,
          toStatus: run.status,
          details: stale,
        });
        return {
          ok: false,
          code: "STALE_INPUTS",
          error: "Source attendance, leave, or salary inputs changed since calculation. Recalculate draft before approval.",
        };
      }
    }
  }

  if (
    (params.toStatus === "PAYOUT_PENDING" || params.toStatus === "PAID") &&
    !params.payoutIdempotencyKey &&
    !run.payout_idempotency_key
  ) {
    return {
      ok: false,
      code: "MISSING_IDEMPOTENCY_KEY",
      error: "payoutIdempotencyKey is required for payout execution.",
    };
  }

  const nowIso = new Date().toISOString();
  const auditDetailsPayload = {
    reason: params.reason ?? null,
    payout_reference: params.payoutReference ?? run.payout_reference,
    payout_idempotency_key: params.payoutIdempotencyKey ?? run.payout_idempotency_key,
    ...(params.auditDetails || {}),
  };

  if (typeof db.rpc === "function") {
    const rpcRes = await db.rpc("transition_payroll_run_status", {
      p_run_id: run.id,
      p_organization_id: params.organizationId,
      p_expected_status: run.status,
      p_to_status: params.toStatus,
      p_actor_id: params.actorId,
      p_payout_idempotency_key: params.payoutIdempotencyKey ?? null,
      p_payout_reference: params.payoutReference ?? null,
      p_approved_by: params.toStatus === "APPROVED" ? params.actorId : null,
      p_approved_at: params.toStatus === "APPROVED" ? nowIso : null,
      p_paid_at: params.toStatus === "PAID" ? nowIso : null,
      p_audit_action: "STATUS_TRANSITION",
      p_audit_details: sanitizePayrollAuditDetails(auditDetailsPayload),
    });

    if (!rpcRes?.error && rpcRes?.data) {
      return { ok: true, data: rpcRes.data as PersistedPayrollRunRow };
    }
    const rpcErr = rpcRes?.error;
    const errMsg = String(rpcErr?.message || "");
    const errCode = String(rpcErr?.code || "");
    const isMissingRpc =
      errCode === "42883" ||
      errCode === "PGRST202" ||
      /could not find the function|does not exist/i.test(errMsg);
    if (!isMissingRpc) {
      if (errCode === "40001" || /CAS_CONFLICT/i.test(errMsg)) {
        return {
          ok: false,
          code: "CAS_CONFLICT",
          error: errMsg || "Payroll run status changed concurrently.",
        };
      }
      return {
        ok: false,
        code: "DB_ERROR",
        error: errMsg || "Failed to update payroll run status.",
      };
    }
  }

  const updatePatch: Record<string, unknown> = {
    status: params.toStatus,
  };
  if (params.toStatus === "APPROVED") {
    updatePatch.approved_by = params.actorId;
    updatePatch.approved_at = nowIso;
  }
  if (params.payoutIdempotencyKey) {
    updatePatch.payout_idempotency_key = params.payoutIdempotencyKey;
  }
  if (params.payoutReference) {
    updatePatch.payout_reference = params.payoutReference;
  }
  if (params.toStatus === "PAID") {
    updatePatch.paid_at = nowIso;
  }

  const updRes = await db
    .from("payroll_runs")
    .update(updatePatch)
    .eq("id", run.id)
    .eq("organization_id", params.organizationId)
    .eq("status", run.status)
    .select("*")
    .single();

  if (updRes?.error) {
    return {
      ok: false,
      code: updRes.error.code === "PGRST116" ? "CAS_CONFLICT" : "DB_ERROR",
      error: updRes.error.message || "Failed to update payroll run status.",
    };
  }
  if (!updRes?.data) {
    return {
      ok: false,
      code: "CAS_CONFLICT",
      error: `Payroll run ${run.id} status changed concurrently (expected ${run.status}).`,
    };
  }

  const updated = updRes.data as PersistedPayrollRunRow;
  await appendPayrollAuditLog(db, {
    organizationId: params.organizationId,
    payrollRunId: updated.id,
    employeeId: updated.employee_id,
    payrollMonth: updated.payroll_month,
    actorId: params.actorId,
    action: "STATUS_TRANSITION",
    fromStatus: run.status,
    toStatus: updated.status,
    details: auditDetailsPayload,
  });

  return { ok: true, data: updated };
}

export async function getPriorPaidRunsForMonth(
  db: any,
  organizationId: string,
  employeeId: string,
  monthKey: string,
  excludeRunId?: string | null
): Promise<Array<{ id: string; net_pay: number; run_version?: number; status?: string }>> {
  const res = await db
    .from("payroll_runs")
    .select("id, net_pay, run_version, status")
    .eq("organization_id", organizationId)
    .eq("employee_id", employeeId)
    .eq("payroll_month", monthKey)
    .eq("status", "PAID");
  if (res?.error) {
    throw new Error(res.error.message || "Failed to load prior paid payroll runs.");
  }
  const rows = Array.isArray(res?.data) ? res.data : [];
  return rows.filter(
    (r: any) => r && r.status === "PAID" && (!excludeRunId || r.id !== excludeRunId)
  );
}

/**
 * Creates a new auditable revision run_version superseding an APPROVED or PAID snapshot
 * without mutating the historical snapshot.
 */
export async function createPayrollRevision(params: {
  db?: any;
  organizationId: string;
  actorId: string;
  calculation: PayrollCalculationResult;
  inputFingerprint: string;
  revisionReason: string;
  paymentMethod?: PaymentMethodType | null;
  maskedPaymentDestination?: string | null;
}): Promise<PayrollRepoResult<PersistedPayrollRunRow>> {
  const db = params.db || (getAdminClient() as any);
  if (!params.revisionReason || params.revisionReason.trim().length < 3) {
    return {
      ok: false,
      code: "MISSING_REVISION_REASON",
      error: "A revision reason is required when superseding a finalized payroll snapshot.",
    };
  }

  const { data: latest, error: fetchErr } = await getLatestRunForMonth(
    db,
    params.organizationId,
    params.calculation.employeeId,
    params.calculation.monthKey
  );
  if (fetchErr) {
    return { ok: false, code: "DB_ERROR", error: fetchErr.message || "Failed to load run" };
  }
  if (!latest) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: "No existing payroll snapshot found to revise.",
    };
  }
  if (latest.status === "PAYOUT_PENDING") {
    return {
      ok: false,
      code: "PAYOUT_PENDING_LOCKED",
      error: "Cannot create a payroll revision while a payout is pending settlement.",
    };
  }
  if (latest.status === "RECONCILIATION_REQUIRED") {
    return {
      ok: false,
      code: "RECONCILIATION_REQUIRED_LOCKED",
      error:
        "Cannot create a payroll revision while a run requires reconciliation; resolve reconciliation first.",
    };
  }

  const nextStatus: PayrollRunStatus = params.calculation.hasBlockingExceptions
    ? "NEEDS_REVIEW"
    : "DRAFT";

  const revisionPayload = buildPayrollRunRowPayload({
    organizationId: params.organizationId,
    actorId: params.actorId,
    runVersion: latest.run_version + 1,
    status: nextStatus,
    calculation: params.calculation,
    inputFingerprint: params.inputFingerprint,
    paymentMethod: params.paymentMethod ?? latest.payment_method,
    maskedPaymentDestination:
      params.maskedPaymentDestination ?? latest.masked_payment_destination,
    createdBy: params.actorId,
    supersedesRunId: latest.id,
    revisionReason: params.revisionReason.trim(),
  });

  let insertRes = await db
    .from("payroll_runs")
    .insert(revisionPayload)
    .select("*")
    .single();

  if (
    insertRes?.error &&
    "kpi_incentive_amount" in revisionPayload &&
    /kpi_incentive_amount|schema cache|does not exist/i.test(String(insertRes.error.message || ""))
  ) {
    const { kpi_incentive_amount: _omit, ...fallbackPayload } = revisionPayload;
    insertRes = await db
      .from("payroll_runs")
      .insert(fallbackPayload)
      .select("*")
      .single();
  }

  if (insertRes?.error || !insertRes?.data) {
    return {
      ok: false,
      code: "DB_ERROR",
      error: insertRes?.error?.message || "Failed to create payroll revision.",
    };
  }

  const created = insertRes.data as PersistedPayrollRunRow;
  await appendPayrollAuditLog(db, {
    organizationId: params.organizationId,
    payrollRunId: created.id,
    employeeId: created.employee_id,
    payrollMonth: created.payroll_month,
    actorId: params.actorId,
    action: "REVISION_CREATED",
    fromStatus: latest.status,
    toStatus: created.status,
    details: {
      supersedes_run_id: latest.id,
      previous_version: latest.run_version,
      new_version: created.run_version,
      revision_reason: created.revision_reason,
    },
  });

  return { ok: true, data: created };
}

/**
 * Fetches published payslips strictly for the target employee (never drafts or other employees).
 */
export async function fetchPublishedEmployeePayslips(params: {
  db?: any;
  organizationId: string;
  employeeId: string;
}): Promise<PersistedPayrollRunRow[]> {
  const db = params.db || (getAdminClient() as any);
  const res = await db
    .from("payroll_runs")
    .select("*")
    .eq("organization_id", params.organizationId)
    .eq("employee_id", params.employeeId)
    .in("status", ["PAYOUT_PENDING", "PAID"])
    .order("payroll_month", { ascending: false })
    .order("run_version", { ascending: false });

  const rows: PersistedPayrollRunRow[] = Array.isArray(res?.data) ? res.data : [];
  return rows.filter(
    (r) => r.employee_id === params.employeeId && isPayslipPublishedToEmployee(r)
  );
}
