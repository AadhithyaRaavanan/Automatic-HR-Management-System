import {
  DEFAULT_ZENXEA_POLICY_CONFIG,
  ZenXeaPolicyConfig,
  insertAuditLogSafe,
  normalizeOrgRecordUuid,
} from "./policy-config";

export type CanonicalLeaveCategory = "EL" | "CL" | "SL";
export type CanonicalLedgerEventType = "credit" | "debit" | "reversal" | "adjustment";

export interface LeaveBalanceNumbers {
  allocated: number;
  carried_forward: number;
  adjusted: number;
  used: number;
}

export interface LeaveBalanceBreakdown {
  openingBalance: number;
  credits: number;
  adjustments: number;
  approvedDeductions: number;
  pendingRequests: number;
  totalEntitled: number;
  availableBeforePending: number;
  availableAfterPending: number;
  availableBalance: number;
  reservesPending: boolean;
  formulaLabel: string;
}

export interface LeaveLedgerEntryInput {
  dedupeKey: string;
  organizationId?: string | null;
  employeeId: string;
  leaveBalanceId?: string | null;
  leaveTypeId?: string | null;
  leaveTypeCode: string;
  entryType:
    | "opening"
    | "accrual"
    | "monthly_accrual"
    | "credit"
    | "adjustment"
    | "approved_deduction"
    | "debit"
    | "cancellation_reversal"
    | "reversal"
    | "cap_skip"
    | "late_auto_deduction";
  canonicalType?: CanonicalLedgerEventType;
  delta: number;
  days?: number;
  balanceBefore: number;
  balanceAfter: number;
  requestId?: string | null;
  leaveRequestId?: string | null;
  actorId?: string | null;
  actor?: string | null;
  reason: string;
  reasonCode?: string | null;
  fromDate?: string | null;
  toDate?: string | null;
  effectiveDate?: string | null;
  postedDate?: string | null;
  operationId?: string | null;
  reversesEntryId?: string | null;
  idempotencyKey?: string | null;
  metadata?: Record<string, any>;
}

export interface LeaveLedgerRecord extends LeaveLedgerEntryInput {
  id: string;
  recordedAt: string;
  canonicalType: CanonicalLedgerEventType;
  leaveType: string;
  fromDate: string | null;
  toDate: string | null;
  days: number;
  leaveRequestId: string | null;
  actor: string | null;
  reasonCode: string;
  operationId: string;
  reversesEntryId: string | null;
  idempotencyKey: string | null;
  effectiveDate: string;
  postedDate: string;
  displayLabel: string;
}

export interface LeaveLedgerStatementSummary {
  leaveType: string;
  year: number | "all";
  opening: number;
  credits: number;
  adjustments: number;
  debits: number;
  reversed: number;
  used: number;
  closing: number;
  entryCount: number;
}

export interface LeaveLedgerOperationGroup {
  groupId: string;
  operationId: string;
  employeeId: string;
  leaveType: string;
  canonicalType: CanonicalLedgerEventType;
  summaryLabel: string;
  fromDate: string | null;
  toDate: string | null;
  effectiveDate: string;
  postedDate: string;
  recordedAt: string;
  netDelta: number;
  balanceBefore: number;
  balanceAfter: number;
  leaveRequestId: string | null;
  hasReversals: boolean;
  isReversedZeroNet: boolean;
  isMultiStep: boolean;
  steps: LeaveLedgerRecord[];
}

export interface UnpaidLeaveUsageEntry {
  requestId: string;
  employeeId: string;
  fromDate: string;
  toDate: string;
  days: number;
  status: string;
  reason: string;
  dayPart: string;
  createdAt: string;
}

export interface UnpaidLeaveUsageSummary {
  totalApprovedDays: number;
  totalPendingDays: number;
  totalCancelledDays: number;
  entries: UnpaidLeaveUsageEntry[];
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMBEDDED_UUID_REGEX = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
export const LEAVE_LEDGER_ACTION = "LEAVE_LEDGER_ENTRY";

/**
 * Normalizes leave category codes while strictly keeping EL, CL, and SL separate.
 */
export function normalizeLeaveCategoryCode(code?: string | null): CanonicalLeaveCategory | string {
  const upper = String(code || "").trim().toUpperCase();
  if (upper === "EL" || upper === "PL" || upper === "EARNED" || upper === "PRIVILEGE") return "EL";
  if (upper === "CL" || upper === "CASUAL") return "CL";
  if (upper === "SL" || upper === "SICK" || upper === "MEDICAL") return "SL";
  if (upper === "UNPAID" || upper === "LWP" || upper === "UL" || upper === "LOP") return "UNPAID";
  return upper || "LEAVE";
}

export function isUnpaidLeaveCategory(code?: string | null, isPaid?: boolean | null): boolean {
  const cat = normalizeLeaveCategoryCode(code);
  if (cat === "UNPAID") return true;
  if (isPaid === false && !["EL", "CL", "SL"].includes(cat)) return true;
  return false;
}

/**
 * Normalizes any raw ledger entry type / metadata to canonical:
 * `credit` | `debit` | `reversal` | `adjustment`.
 */
export function normalizeLedgerEntryType(params: {
  entryType?: string | null;
  reasonCode?: string | null;
  idempotencyKey?: string | null;
  dedupeKey?: string | null;
  reason?: string | null;
}): CanonicalLedgerEventType {
  const raw = String(params.entryType || "").trim().toLowerCase();
  const reasonCode = String(params.reasonCode || "").trim().toUpperCase();
  const key = String(params.idempotencyKey || params.dedupeKey || "").trim().toLowerCase();
  const reason = String(params.reason || "").trim();

  if (
    key.startsWith("leave_approve:") ||
    reasonCode === "LEAVE_APPROVED" ||
    /^leave approved\s*:/i.test(reason)
  ) {
    return "debit";
  }
  if (
    key.startsWith("leave_cancel_reversal:") ||
    reasonCode === "LEAVE_CANCELLED" ||
    /^cancellation reversal\s*:/i.test(reason)
  ) {
    return "reversal";
  }
  if (
    key.startsWith("monthly_accrual:") ||
    key.startsWith("derived_accrual_") ||
    key.startsWith("derived_opening_") ||
    reasonCode === "MONTHLY_ACCRUAL" ||
    reasonCode === "OPENING_CARRY_FORWARD"
  ) {
    return "credit";
  }

  if (raw === "credit" || raw === "opening" || raw === "accrual" || raw === "monthly_accrual") {
    return "credit";
  }
  if (raw === "debit" || raw === "approved_deduction" || raw === "late_auto_deduction") {
    return "debit";
  }
  if (raw === "reversal" || raw === "cancellation_reversal") {
    return "reversal";
  }
  return "adjustment";
}

export function formatShortDateRange(fromDate?: string | null, toDate?: string | null): string {
  const from = String(fromDate || "").slice(0, 10);
  const to = String(toDate || "").slice(0, 10);
  if (!from) return "";
  const parse = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    if (!y || !m || !d) return null;
    return new Date(Date.UTC(y, m - 1, d));
  };
  const d1 = parse(from);
  if (!d1) return from;
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!to || to === from) {
    return `${d1.getUTCDate()} ${monthNames[d1.getUTCMonth()]} ${d1.getUTCFullYear()}`;
  }
  const d2 = parse(to);
  if (!d2) return `${from} – ${to}`;
  if (d1.getUTCFullYear() === d2.getUTCFullYear() && d1.getUTCMonth() === d2.getUTCMonth()) {
    return `${d1.getUTCDate()}–${d2.getUTCDate()} ${monthNames[d1.getUTCMonth()]}`;
  }
  if (d1.getUTCFullYear() === d2.getUTCFullYear()) {
    return `${d1.getUTCDate()} ${monthNames[d1.getUTCMonth()]}–${d2.getUTCDate()} ${monthNames[d2.getUTCMonth()]}`;
  }
  return `${d1.getUTCDate()} ${monthNames[d1.getUTCMonth()]} ${d1.getUTCFullYear()}–${d2.getUTCDate()} ${monthNames[d2.getUTCMonth()]} ${d2.getUTCFullYear()}`;
}

export function sanitizeLedgerReasonText(rawReason?: string | null): string {
  const cleaned = String(rawReason || "")
    .replace(EMBEDDED_UUID_REGEX, "")
    .replace(/^(?:Leave approved|Approved\s+[A-Z]+\s+cancellation reversal|Cancelled\s+[A-Z]+\s+reversal|Cancellation reversal|Approved\s+[A-Z]+)\s*(?:\(\d{4}-\d{2}-\d{2}\s+to\s+\d{4}-\d{2}-\d{2}\))?\s*:?\s*/i, "")
    .replace(/\s*:\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned;
}

function buildHumanDisplayLabel(params: {
  canonicalType: CanonicalLedgerEventType;
  rawEntryType?: string | null;
  leaveType: string;
  fromDate?: string | null;
  toDate?: string | null;
  reason?: string | null;
  reasonCode?: string | null;
  days: number;
}): string {
  const { canonicalType, rawEntryType, leaveType, fromDate, toDate, reason, reasonCode, days } = params;
  const rangeStr = formatShortDateRange(fromDate, toDate);
  const note = sanitizeLedgerReasonText(reason);

  if (rawEntryType === "opening" || reasonCode === "OPENING_CARRY_FORWARD") {
    return `Opening ${leaveType} carry-forward balance`;
  }
  if (canonicalType === "credit") {
    if (reason && /monthly credit|accrual|annual/i.test(reason) && !UUID_REGEX.test(reason)) {
      return note || reason;
    }
    return rangeStr ? `${leaveType} credit (${rangeStr})` : `${leaveType} credit (+${days}d)`;
  }
  if (canonicalType === "debit") {
    const base = rangeStr ? `${leaveType} (${rangeStr})` : `${leaveType} approved leave`;
    return note && !/^approved$/i.test(note) && !/^approbed$/i.test(note) ? `${base} · ${note}` : base;
  }
  if (canonicalType === "reversal") {
    const base = rangeStr ? `Cancelled ${leaveType} (${rangeStr})` : `Cancelled ${leaveType}`;
    return note && !/^cancelled by employee$/i.test(note) ? `${base} · ${note}` : base;
  }
  return note || `HR ${leaveType} adjustment`;
}

function normalizeIsoDateOnly(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  const dt = new Date(trimmed);
  if (Number.isNaN(dt.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(dt);
}

/**
 * Shared authoritative balance equation used across cards, ledger statements,
 * leave requests, and payroll leave reconciliation.
 */
export function computeLeaveBalanceBreakdown(
  row: Partial<LeaveBalanceNumbers>,
  pendingDays: number = 0,
  config: Pick<ZenXeaPolicyConfig, "reservePendingBalances"> = DEFAULT_ZENXEA_POLICY_CONFIG
): LeaveBalanceBreakdown {
  const openingBalance = Number(row.carried_forward || 0);
  const credits = Number(row.allocated || 0);
  const adjustments = Number(row.adjusted || 0);
  const approvedDeductions = Number(row.used || 0);
  const pendingRequests = Math.max(0, Number(pendingDays || 0));

  const totalEntitled = Number((openingBalance + credits + adjustments).toFixed(2));
  const rawAvailable = totalEntitled - approvedDeductions;
  const availableBeforePending = Number(Math.max(0, rawAvailable).toFixed(2));
  const availableAfterPending = Number(
    Math.max(0, availableBeforePending - pendingRequests).toFixed(2)
  );
  const reservesPending = Boolean(config.reservePendingBalances);
  const availableBalance = reservesPending ? availableAfterPending : availableBeforePending;

  return {
    openingBalance,
    credits,
    adjustments,
    approvedDeductions,
    pendingRequests,
    totalEntitled,
    availableBeforePending,
    availableAfterPending,
    availableBalance,
    reservesPending,
    formulaLabel: reservesPending
      ? "Opening + Credits + Adjustments - Approved - Pending"
      : "Opening + Credits + Adjustments - Approved",
  };
}

/**
 * Computes running per-(employee, category) balance shifts sequentially
 * without cross-category mixing or silent clamping corruption.
 */
export function recomputeLedgerRunningBalances(
  entries: LeaveLedgerRecord[]
): LeaveLedgerRecord[] {
  const chronological = [...entries].sort((a, b) => {
    const tCmp = String(a.recordedAt || "").localeCompare(String(b.recordedAt || ""));
    if (tCmp !== 0) return tCmp;
    const rank = (c: CanonicalLedgerEventType) =>
      c === "credit" ? 0 : c === "adjustment" ? 1 : c === "debit" ? 2 : 3;
    const rCmp = rank(a.canonicalType) - rank(b.canonicalType);
    if (rCmp !== 0) return rCmp;
    return String(a.id).localeCompare(String(b.id));
  });

  const runningTotals = new Map<string, number>();
  return chronological.map((entry) => {
    const cat = normalizeLeaveCategoryCode(entry.leaveType || entry.leaveTypeCode);
    const bucketKey = `${entry.employeeId}:${cat}`;
    const prev = runningTotals.get(bucketKey) || 0;
    const next = Number((prev + Number(entry.delta || 0)).toFixed(2));
    runningTotals.set(bucketKey, next);
    return {
      ...entry,
      leaveType: cat,
      leaveTypeCode: cat,
      balanceBefore: prev,
      balanceAfter: next,
    };
  });
}

function toFullLedgerRecord(
  input: LeaveLedgerEntryInput & { id?: string; recordedAt?: string },
  currentEntries: LeaveLedgerRecord[] = []
): LeaveLedgerRecord {
  const cat = normalizeLeaveCategoryCode(input.leaveTypeCode);
  const canonicalType =
    input.canonicalType ||
    normalizeLedgerEntryType({
      entryType: input.entryType,
      reasonCode: input.reasonCode,
      idempotencyKey: input.idempotencyKey,
      dedupeKey: input.dedupeKey,
      reason: input.reason,
    });
  const days =
    typeof input.days === "number" && Number.isFinite(input.days)
      ? Math.abs(input.days)
      : Math.abs(Number(input.delta || 0));
  const fromDate = normalizeIsoDateOnly(input.fromDate || input.metadata?.from_date || null);
  const toDate = normalizeIsoDateOnly(input.toDate || input.metadata?.to_date || null);
  const recordedAt = String(input.recordedAt || new Date().toISOString());
  const postedDate =
    normalizeIsoDateOnly(input.postedDate || recordedAt) || recordedAt.slice(0, 10);
  const effectiveDate =
    normalizeIsoDateOnly(input.effectiveDate || fromDate || postedDate) || postedDate;
  const leaveRequestId = input.leaveRequestId || input.requestId || null;
  const idempotencyKey = input.idempotencyKey || input.dedupeKey || null;
  const operationId =
    input.operationId ||
    (leaveRequestId ? `leave:${leaveRequestId}` : `op:${input.id || input.dedupeKey}`);
  const reasonCode =
    input.reasonCode ||
    (canonicalType === "credit"
      ? input.entryType === "opening"
        ? "OPENING_CARRY_FORWARD"
        : "MONTHLY_ACCRUAL"
      : canonicalType === "debit"
      ? "LEAVE_APPROVED"
      : canonicalType === "reversal"
      ? "LEAVE_CANCELLED"
      : "HR_MANUAL_ADJUSTMENT");

  const priorBalance =
    typeof input.balanceBefore === "number" &&
    (input.balanceBefore !== 0 || input.balanceAfter !== 0)
      ? input.balanceBefore
      : getBalance(currentEntries, input.employeeId, cat).closing;
  const nextBalance = Number((priorBalance + Number(input.delta || 0)).toFixed(2));

  return {
    ...input,
    id: input.id || input.dedupeKey,
    dedupeKey: input.dedupeKey || input.idempotencyKey || input.id || `${cat}_${recordedAt}`,
    organizationId: input.organizationId || null,
    leaveBalanceId: input.leaveBalanceId || null,
    leaveTypeId: input.leaveTypeId || null,
    leaveTypeCode: cat,
    leaveType: cat,
    canonicalType,
    days,
    delta: Number(input.delta || 0),
    balanceBefore: priorBalance,
    balanceAfter: nextBalance,
    requestId: leaveRequestId,
    leaveRequestId,
    actorId: input.actorId || null,
    actor: input.actor || input.actorId || null,
    reasonCode,
    fromDate,
    toDate,
    effectiveDate,
    postedDate,
    operationId,
    reversesEntryId: input.reversesEntryId || null,
    idempotencyKey,
    recordedAt,
    displayLabel: buildHumanDisplayLabel({
      canonicalType,
      rawEntryType: input.entryType,
      leaveType: cat,
      fromDate,
      toDate,
      reason: input.reason,
      reasonCode,
      days,
    }),
  };
}

function appendPureLedgerEntry(
  entries: LeaveLedgerRecord[],
  draft: LeaveLedgerEntryInput & { id?: string; recordedAt?: string }
): { entries: LeaveLedgerRecord[]; entry: LeaveLedgerRecord | null; duplicate: boolean } {
  if (isUnpaidLeaveCategory(draft.leaveTypeCode)) {
    return { entries, entry: null, duplicate: false };
  }
  const key = draft.idempotencyKey || draft.dedupeKey;
  const existing = entries.find(
    (e) => (e.idempotencyKey && e.idempotencyKey === key) || e.dedupeKey === key
  );
  if (existing) {
    return { entries, entry: existing, duplicate: true };
  }
  const normalized = toFullLedgerRecord(draft, entries);
  const nextEntries = recomputeLedgerRunningBalances([...entries, normalized]);
  const updated = nextEntries.find((e) => e.id === normalized.id) || normalized;
  return { entries: nextEntries, entry: updated, duplicate: false };
}

/**
 * Pure operation: posts an accrual/opening credit (`delta > 0`).
 */
export function postCredit(
  entries: LeaveLedgerRecord[],
  params: {
    employeeId: string;
    leaveType: string;
    days: number;
    effectiveDate?: string;
    postedDate?: string;
    recordedAt?: string;
    reason?: string;
    reasonCode?: string;
    idempotencyKey: string;
    operationId?: string;
    actorId?: string | null;
    leaveBalanceId?: string | null;
    leaveTypeId?: string | null;
    organizationId?: string | null;
    isOpening?: boolean;
  }
) {
  const days = Math.max(0, Number(params.days || 0));
  if (days <= 0) return { entries, entry: null, duplicate: false };
  const cat = normalizeLeaveCategoryCode(params.leaveType);
  return appendPureLedgerEntry(entries, {
    id: params.idempotencyKey,
    dedupeKey: params.idempotencyKey,
    idempotencyKey: params.idempotencyKey,
    organizationId: params.organizationId,
    employeeId: params.employeeId,
    leaveBalanceId: params.leaveBalanceId,
    leaveTypeId: params.leaveTypeId,
    leaveTypeCode: cat,
    entryType: params.isOpening ? "opening" : "credit",
    canonicalType: "credit",
    delta: days,
    days,
    balanceBefore: 0,
    balanceAfter: 0,
    actorId: params.actorId || null,
    reason: params.reason || (params.isOpening ? `Opening ${cat} balance` : `Monthly ${cat} credit`),
    reasonCode: params.reasonCode || (params.isOpening ? "OPENING_CARRY_FORWARD" : "MONTHLY_ACCRUAL"),
    effectiveDate: params.effectiveDate,
    postedDate: params.postedDate,
    operationId: params.operationId || params.idempotencyKey,
    recordedAt: params.recordedAt || (params.effectiveDate ? `${params.effectiveDate}T00:00:00.000Z` : undefined),
  });
}

/**
 * Pure operation: posts an approved leave deduction (`delta < 0`).
 */
export function postDebit(
  entries: LeaveLedgerRecord[],
  params: {
    employeeId: string;
    leaveType: string;
    days: number;
    fromDate: string;
    toDate: string;
    leaveRequestId: string;
    actorId?: string | null;
    actor?: string | null;
    reason?: string;
    reasonCode?: string;
    idempotencyKey?: string;
    operationId?: string;
    recordedAt?: string;
    postedDate?: string;
    organizationId?: string | null;
    leaveBalanceId?: string | null;
    leaveTypeId?: string | null;
  }
) {
  const days = Math.max(0, Number(params.days || 0));
  if (days <= 0) return { entries, entry: null, duplicate: false };
  const key = params.idempotencyKey || `leave_approve:${params.leaveRequestId}`;
  return appendPureLedgerEntry(entries, {
    id: key,
    dedupeKey: key,
    idempotencyKey: key,
    organizationId: params.organizationId,
    employeeId: params.employeeId,
    leaveBalanceId: params.leaveBalanceId,
    leaveTypeId: params.leaveTypeId,
    leaveTypeCode: params.leaveType,
    entryType: "debit",
    canonicalType: "debit",
    delta: -days,
    days,
    balanceBefore: 0,
    balanceAfter: 0,
    requestId: params.leaveRequestId,
    leaveRequestId: params.leaveRequestId,
    actorId: params.actorId || null,
    actor: params.actor || params.actorId || null,
    fromDate: params.fromDate,
    toDate: params.toDate,
    effectiveDate: params.fromDate,
    postedDate: params.postedDate,
    reason: params.reason || "",
    reasonCode: params.reasonCode || "LEAVE_APPROVED",
    operationId: params.operationId || `leave:${params.leaveRequestId}`,
    recordedAt: params.recordedAt,
  });
}

/**
 * Pure operation: posts a cancellation reversal (`delta > 0`) linked to an existing debit or request.
 */
export function postReversal(
  entries: LeaveLedgerRecord[],
  params: {
    employeeId: string;
    leaveType: string;
    days: number;
    fromDate: string;
    toDate: string;
    leaveRequestId: string;
    reversesEntryId?: string | null;
    actorId?: string | null;
    actor?: string | null;
    reason?: string;
    reasonCode?: string;
    idempotencyKey?: string;
    operationId?: string;
    recordedAt?: string;
    postedDate?: string;
    organizationId?: string | null;
    leaveBalanceId?: string | null;
    leaveTypeId?: string | null;
  }
) {
  const days = Math.max(0, Number(params.days || 0));
  if (days <= 0) return { entries, entry: null, duplicate: false };
  const key = params.idempotencyKey || `leave_cancel_reversal:${params.leaveRequestId}`;
  const matchedDebit = entries.find(
    (e) =>
      (params.reversesEntryId && e.id === params.reversesEntryId) ||
      (e.leaveRequestId === params.leaveRequestId && e.canonicalType === "debit")
  );
  return appendPureLedgerEntry(entries, {
    id: key,
    dedupeKey: key,
    idempotencyKey: key,
    organizationId: params.organizationId,
    employeeId: params.employeeId,
    leaveBalanceId: params.leaveBalanceId,
    leaveTypeId: params.leaveTypeId,
    leaveTypeCode: params.leaveType,
    entryType: "reversal",
    canonicalType: "reversal",
    delta: days,
    days,
    balanceBefore: 0,
    balanceAfter: 0,
    requestId: params.leaveRequestId,
    leaveRequestId: params.leaveRequestId,
    reversesEntryId: matchedDebit?.id || params.reversesEntryId || null,
    actorId: params.actorId || null,
    actor: params.actor || params.actorId || null,
    fromDate: params.fromDate,
    toDate: params.toDate,
    effectiveDate: params.fromDate,
    postedDate: params.postedDate,
    reason: params.reason || "",
    reasonCode: params.reasonCode || "LEAVE_CANCELLED",
    operationId: params.operationId || matchedDebit?.operationId || `leave:${params.leaveRequestId}`,
    recordedAt: params.recordedAt,
  });
}

/**
 * Pure operation: posts a manual HR adjustment (`delta` can be positive or negative).
 */
export function postAdjustment(
  entries: LeaveLedgerRecord[],
  params: {
    employeeId: string;
    leaveType: string;
    delta: number;
    reason: string;
    actorId?: string | null;
    idempotencyKey: string;
    effectiveDate?: string;
    postedDate?: string;
    recordedAt?: string;
    organizationId?: string | null;
    leaveBalanceId?: string | null;
    leaveTypeId?: string | null;
  }
) {
  const delta = Number(params.delta || 0);
  if (!Number.isFinite(delta) || delta === 0) return { entries, entry: null, duplicate: false };
  return appendPureLedgerEntry(entries, {
    id: params.idempotencyKey,
    dedupeKey: params.idempotencyKey,
    idempotencyKey: params.idempotencyKey,
    organizationId: params.organizationId,
    employeeId: params.employeeId,
    leaveBalanceId: params.leaveBalanceId,
    leaveTypeId: params.leaveTypeId,
    leaveTypeCode: params.leaveType,
    entryType: "adjustment",
    canonicalType: "adjustment",
    delta,
    days: Math.abs(delta),
    balanceBefore: 0,
    balanceAfter: 0,
    actorId: params.actorId || null,
    actor: params.actorId || null,
    reason: params.reason,
    reasonCode: "HR_MANUAL_ADJUSTMENT",
    effectiveDate: params.effectiveDate,
    postedDate: params.postedDate,
    operationId: `adj:${params.idempotencyKey}`,
    recordedAt: params.recordedAt,
  });
}

/**
 * Computes exact per-employee, per-category balance invariant from pure ledger entries:
 * `closing = opening + credits + adjustments - (debits - reversed)`.
 */
export function getBalance(
  entries: LeaveLedgerRecord[],
  employeeId?: string | null,
  leaveType?: string | null,
  year?: number | "all"
): LeaveLedgerStatementSummary {
  const normalizedTargetCat = leaveType ? normalizeLeaveCategoryCode(leaveType) : null;
  const scoped = entries.filter((e) => {
    if (isUnpaidLeaveCategory(e.leaveType || e.leaveTypeCode)) return false;
    if (employeeId && e.employeeId !== employeeId) return false;
    const cat = normalizeLeaveCategoryCode(e.leaveType || e.leaveTypeCode);
    if (normalizedTargetCat && cat !== normalizedTargetCat) return false;
    if (year && year !== "all") {
      const entryYear = Number(String(e.effectiveDate || e.recordedAt).slice(0, 4));
      if (entryYear && entryYear !== year) return false;
    }
    return true;
  });

  let opening = 0;
  let credits = 0;
  let adjustments = 0;
  let debits = 0;
  let reversed = 0;

  for (const e of scoped) {
    if (e.reasonCode === "OPENING_CARRY_FORWARD" || e.entryType === "opening") {
      opening += Number(e.delta || 0);
    } else if (e.canonicalType === "credit") {
      credits += Number(e.delta || 0);
    } else if (e.canonicalType === "debit") {
      debits += Math.abs(Number(e.delta || 0));
    } else if (e.canonicalType === "reversal") {
      reversed += Math.abs(Number(e.delta || 0));
    } else {
      adjustments += Number(e.delta || 0);
    }
  }

  const used = Number((debits - reversed).toFixed(2));
  const closing = Number((opening + credits + adjustments - used).toFixed(2));

  return {
    leaveType: normalizedTargetCat || "ALL",
    year: year || "all",
    opening: Number(opening.toFixed(2)),
    credits: Number(credits.toFixed(2)),
    adjustments: Number(adjustments.toFixed(2)),
    debits: Number(debits.toFixed(2)),
    reversed: Number(reversed.toFixed(2)),
    used,
    closing,
    entryCount: scoped.length,
  };
}

export function summarizeLedgerByType(
  entries: LeaveLedgerRecord[],
  options: { employeeId?: string | null; year?: number | "all" } = {}
): Record<"ALL" | "CL" | "SL" | "EL", LeaveLedgerStatementSummary> {
  return {
    ALL: getBalance(entries, options.employeeId, null, options.year),
    CL: getBalance(entries, options.employeeId, "CL", options.year),
    SL: getBalance(entries, options.employeeId, "SL", options.year),
    EL: getBalance(entries, options.employeeId, "EL", options.year),
  };
}

function datesOverlapOrAdjacentEdit(
  aFrom?: string | null,
  aTo?: string | null,
  bFrom?: string | null,
  bTo?: string | null
): boolean {
  if (!aFrom || !aTo || !bFrom || !bTo) return false;
  const addDays = (iso: string, delta: number) => {
    const [y, m, d] = iso.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    return dt.toISOString().slice(0, 10);
  };
  return !(addDays(aTo, 1) < bFrom || addDays(bTo, 1) < aFrom);
}

/**
 * Groups multi-step operations (such as debit + reversal, or `"approve 7d -> cancel -> approve 6d"`
 * on overlapping leave dates) into clean collapsible summary rows in reverse-chronological order.
 */
export function groupOperations(
  entries: LeaveLedgerRecord[]
): LeaveLedgerOperationGroup[] {
  const paidEntries = entries.filter(
    (e) => !isUnpaidLeaveCategory(e.leaveType || e.leaveTypeCode)
  );
  if (paidEntries.length === 0) return [];

  // Work chronologically to identify paired operations & cancel->reapply edit sequences
  const chronological = [...paidEntries].sort((a, b) => {
    const tCmp = String(a.recordedAt || "").localeCompare(String(b.recordedAt || ""));
    if (tCmp !== 0) return tCmp;
    return String(a.id).localeCompare(String(b.id));
  });

  // Step 1: bucket by operationId (also pairing reversesEntryId)
  const opBuckets: LeaveLedgerRecord[][] = [];
  const opIndexByKey = new Map<string, number>();

  for (const entry of chronological) {
    let key = entry.operationId || (entry.leaveRequestId ? `leave:${entry.leaveRequestId}` : entry.id);
    if (entry.reversesEntryId) {
      const target = chronological.find((c) => c.id === entry.reversesEntryId);
      if (target) {
        key = target.operationId || (target.leaveRequestId ? `leave:${target.leaveRequestId}` : target.id);
      }
    }
    const existingIdx = opIndexByKey.get(key);
    if (existingIdx !== undefined) {
      opBuckets[existingIdx].push(entry);
    } else {
      opIndexByKey.set(key, opBuckets.length);
      opBuckets.push([entry]);
    }
  }

  // Step 2: merge a cancelled zero-net leave operation (`debit + reversal`) with an immediate
  // replacement `debit` on the same `(employeeId, leaveType)` with overlapping/adjacent dates
  const mergedBuckets: Array<{ steps: LeaveLedgerRecord[]; editTransition?: { oldDays: number; newDays: number } }> = [];
  for (let i = 0; i < opBuckets.length; i += 1) {
    const steps = opBuckets[i];
    const netDelta = Number(steps.reduce((s, e) => s + e.delta, 0).toFixed(2));
    const hasDebit = steps.some((e) => e.canonicalType === "debit");
    const hasReversal = steps.some((e) => e.canonicalType === "reversal");
    const firstStep = steps[0];

    if (hasDebit && hasReversal && netDelta === 0 && i + 1 < opBuckets.length) {
      // Look ahead for the next active debit on the same (employee, category) with overlapping/adjacent dates
      let matchIdx = -1;
      for (let j = i + 1; j < opBuckets.length; j += 1) {
        const candSteps = opBuckets[j];
        const candDebit = candSteps.find((e) => e.canonicalType === "debit");
        if (
          candDebit &&
          candDebit.employeeId === firstStep.employeeId &&
          candDebit.leaveType === firstStep.leaveType &&
          datesOverlapOrAdjacentEdit(firstStep.fromDate, firstStep.toDate, candDebit.fromDate, candDebit.toDate)
        ) {
          matchIdx = j;
          break;
        }
      }

      if (matchIdx !== -1) {
        const replacementSteps = opBuckets[matchIdx];
        const oldDays = Math.abs(steps.find((e) => e.canonicalType === "debit")?.delta || firstStep.days);
        const newDebit = replacementSteps.find((e) => e.canonicalType === "debit");
        const newDays = Math.abs(newDebit?.delta || 0);
        // Splice replacement out of opBuckets so it isn't emitted twice
        opBuckets.splice(matchIdx, 1);
        mergedBuckets.push({
          steps: [...steps, ...replacementSteps],
          editTransition: { oldDays, newDays },
        });
        continue;
      }
    }

    mergedBuckets.push({ steps });
  }

  const groups: LeaveLedgerOperationGroup[] = mergedBuckets.map(({ steps, editTransition }) => {
    const sortedSteps = [...steps].sort((a, b) =>
      String(a.recordedAt || "").localeCompare(String(b.recordedAt || ""))
    );
    const first = sortedSteps[0];
    const last = sortedSteps[sortedSteps.length - 1];
    const netDelta = Number(sortedSteps.reduce((s, e) => s + Number(e.delta || 0), 0).toFixed(2));
    const hasReversals = sortedSteps.some((e) => e.canonicalType === "reversal");
    const isReversedZeroNet = hasReversals && netDelta === 0 && !editTransition;
    const isMultiStep = sortedSteps.length > 1;
    const primaryStep = sortedSteps.find((e) => e.canonicalType === "debit") || last;
    const displayFrom = last.fromDate || primaryStep.fromDate || first.fromDate;
    const displayTo = last.toDate || primaryStep.toDate || first.toDate;
    const rangeStr = formatShortDateRange(displayFrom || first.effectiveDate, displayTo);

    let summaryLabel = last.displayLabel;
    let canonicalType: CanonicalLedgerEventType = last.canonicalType;
    if (editTransition) {
      canonicalType = "debit";
      const netStr = netDelta > 0 ? `+${netDelta}d` : `${netDelta}d`;
      summaryLabel = `${last.leaveType} ${rangeStr || last.effectiveDate} changed ${editTransition.oldDays}d → ${editTransition.newDays}d · net ${netStr}`;
    } else if (isReversedZeroNet) {
      canonicalType = "reversal";
      const cancelledDays = Math.abs(first.days);
      summaryLabel = `${last.leaveType} ${rangeStr || last.effectiveDate} cancelled (${cancelledDays}d reversed) · net 0d`;
    }

    return {
      groupId: sortedSteps.map((s) => s.id).join("+"),
      operationId: last.operationId,
      employeeId: last.employeeId,
      leaveType: last.leaveType,
      canonicalType,
      summaryLabel,
      fromDate: displayFrom,
      toDate: displayTo,
      effectiveDate: last.effectiveDate,
      postedDate: last.postedDate,
      recordedAt: last.recordedAt,
      netDelta,
      balanceBefore: first.balanceBefore,
      balanceAfter: last.balanceAfter,
      leaveRequestId: last.leaveRequestId || first.leaveRequestId,
      hasReversals,
      isReversedZeroNet,
      isMultiStep,
      steps: sortedSteps,
    };
  });

  // Return reverse-chronological for UI presentation
  return groups.reverse();
}

export function extractUnpaidLeaveUsage(
  requests: Array<{
    id: string;
    employee_id: string;
    leave_type_id?: string | null;
    start_date: string;
    end_date: string;
    day_part?: string | null;
    total_days: number;
    status: string;
    reason?: string | null;
    created_at?: string;
    leave_types?: { code?: string | null; name?: string | null; is_paid?: boolean | null } | null;
  }> = [],
  employeeId?: string | null
): UnpaidLeaveUsageSummary {
  let totalApprovedDays = 0;
  let totalPendingDays = 0;
  let totalCancelledDays = 0;
  const entries: UnpaidLeaveUsageEntry[] = [];

  for (const r of requests) {
    if (employeeId && r.employee_id !== employeeId) continue;
    if (!isUnpaidLeaveCategory(r.leave_types?.code, r.leave_types?.is_paid)) continue;
    const days = Number(r.total_days || 0);
    if (r.status === "approved") totalApprovedDays += days;
    else if (r.status === "pending") totalPendingDays += days;
    else if (r.status === "cancelled") totalCancelledDays += days;

    entries.push({
      requestId: r.id,
      employeeId: r.employee_id,
      fromDate: normalizeIsoDateOnly(r.start_date) || r.start_date,
      toDate: normalizeIsoDateOnly(r.end_date) || r.end_date,
      days,
      status: r.status,
      reason: sanitizeLedgerReasonText(r.reason) || r.reason || "Unpaid leave",
      dayPart: String(r.day_part || "full"),
      createdAt: String(r.created_at || ""),
    });
  }

  return {
    totalApprovedDays: Number(totalApprovedDays.toFixed(2)),
    totalPendingDays: Number(totalPendingDays.toFixed(2)),
    totalCancelledDays: Number(totalCancelledDays.toFixed(2)),
    entries,
  };
}

/**
 * Records an immutable append-only ledger entry for paid leave balances (idempotent on dedupeKey).
 * Never emits UNPAID entries into paid leave balance ledgers.
 */
export async function recordLeaveLedgerEntry(
  db: any,
  input: LeaveLedgerEntryInput
): Promise<{ recorded: boolean; duplicate: boolean }> {
  if (!db || typeof db.from !== "function") {
    return { recorded: false, duplicate: false };
  }
  if (isUnpaidLeaveCategory(input.leaveTypeCode)) {
    return { recorded: false, duplicate: false };
  }

  const orgUuid = normalizeOrgRecordUuid(input.organizationId);
  const recordUuid =
    input.leaveBalanceId && UUID_REGEX.test(input.leaveBalanceId)
      ? input.leaveBalanceId
      : UUID_REGEX.test(input.employeeId)
      ? input.employeeId
      : orgUuid;

  try {
    const auditTable = db.from("audit_logs");
    if (auditTable && typeof auditTable.select === "function") {
      const existing = await auditTable
        .select("id")
        .eq("action", LEAVE_LEDGER_ACTION)
        .eq("table_name", "leave_balances")
        .contains("new_data", { dedupe_key: input.dedupeKey })
        .limit(1);
      if (Array.isArray(existing?.data) && existing.data.length > 0) {
        return { recorded: false, duplicate: true };
      }
    }
  } catch {
    // Proceed when mock exposes only insert
  }

  const cat = normalizeLeaveCategoryCode(input.leaveTypeCode);
  const canonicalType =
    input.canonicalType ||
    normalizeLedgerEntryType({
      entryType: input.entryType,
      reasonCode: input.reasonCode,
      idempotencyKey: input.idempotencyKey,
      dedupeKey: input.dedupeKey,
      reason: input.reason,
    });
  const recordedAt = new Date().toISOString();
  const postedDate = normalizeIsoDateOnly(input.postedDate || recordedAt) || recordedAt.slice(0, 10);
  const fromDate = normalizeIsoDateOnly(input.fromDate || input.metadata?.from_date || null);
  const toDate = normalizeIsoDateOnly(input.toDate || input.metadata?.to_date || null);
  const effectiveDate = normalizeIsoDateOnly(input.effectiveDate || fromDate || postedDate) || postedDate;

  const payload = {
    dedupe_key: input.dedupeKey,
    idempotency_key: input.idempotencyKey || input.dedupeKey,
    employee_id: input.employeeId,
    leave_balance_id: input.leaveBalanceId || null,
    leave_type_id: input.leaveTypeId || null,
    leave_type_code: cat,
    entry_type: canonicalType,
    delta: Number(input.delta),
    days: Math.abs(Number(input.days ?? input.delta)),
    balance_before: Number(input.balanceBefore),
    balance_after: Number(input.balanceAfter),
    request_id: input.leaveRequestId || input.requestId || null,
    leave_request_id: input.leaveRequestId || input.requestId || null,
    actor_id: input.actorId || null,
    reason: sanitizeLedgerReasonText(input.reason) || input.reason,
    reason_code: input.reasonCode || null,
    from_date: fromDate,
    to_date: toDate,
    effective_date: effectiveDate,
    posted_date: postedDate,
    operation_id:
      input.operationId ||
      (input.leaveRequestId || input.requestId
        ? `leave:${input.leaveRequestId || input.requestId}`
        : `op:${input.dedupeKey}`),
    reverses_entry_id: input.reversesEntryId || null,
    recorded_at: recordedAt,
    metadata: input.metadata || {},
  };

  await insertAuditLogSafe(db, {
    organization_id: orgUuid,
    actor_id: input.actorId && UUID_REGEX.test(input.actorId) ? input.actorId : null,
    action: LEAVE_LEDGER_ACTION,
    table_name: "leave_balances",
    record_id: recordUuid,
    new_data: payload,
  });

  return { recorded: true, duplicate: false };
}

/**
 * Queries immutable ledger entries in reverse-chronological order, retrying via fallbackDb
 * on permission denial (42501) and degrading gracefully to [] if audit_logs is restricted/absent.
 */
export async function listLeaveLedgerEntries(
  db: any,
  opts: {
    organizationId?: string | null;
    employeeId?: string | null;
    limit?: number;
    fallbackDb?: any;
  }
): Promise<LeaveLedgerRecord[]> {
  const clients = [db, opts.fallbackDb].filter((c) => c && typeof c.from === "function");

  for (const client of clients) {
    try {
      const tableRef = client.from("audit_logs");
      if (!tableRef || typeof tableRef.select !== "function") continue;

      let query = tableRef
        .select("id, created_at, new_data, organization_id")
        .eq("action", LEAVE_LEDGER_ACTION)
        .eq("table_name", "leave_balances")
        .order("created_at", { ascending: false })
        .limit(opts.limit || 200);

      if (opts.organizationId && UUID_REGEX.test(opts.organizationId)) {
        query = query.eq("organization_id", opts.organizationId);
      }
      if (opts.employeeId) {
        query = query.contains("new_data", { employee_id: opts.employeeId });
      }

      const { data, error } = await query;
      if (error || !Array.isArray(data)) continue;

      return data
        .filter((row: any) => row?.new_data && typeof row.new_data === "object")
        .filter((row: any) => !isUnpaidLeaveCategory(row.new_data.leave_type_code))
        .map((row: any) => {
          const d = row.new_data;
          return toFullLedgerRecord({
            id: String(row.id),
            dedupeKey: String(d.dedupe_key || row.id),
            idempotencyKey: d.idempotency_key || d.dedupe_key || null,
            organizationId: row.organization_id || null,
            employeeId: String(d.employee_id || ""),
            leaveBalanceId: d.leave_balance_id || null,
            leaveTypeId: d.leave_type_id || null,
            leaveTypeCode: String(d.leave_type_code || "LEAVE"),
            entryType: d.entry_type || "adjustment",
            delta: Number(d.delta || 0),
            days: d.days !== undefined ? Number(d.days) : Math.abs(Number(d.delta || 0)),
            balanceBefore: Number(d.balance_before || 0),
            balanceAfter: Number(d.balance_after || 0),
            requestId: d.leave_request_id || d.request_id || null,
            leaveRequestId: d.leave_request_id || d.request_id || null,
            actorId: d.actor_id || null,
            reason: String(d.reason || ""),
            reasonCode: d.reason_code || null,
            fromDate: d.from_date || null,
            toDate: d.to_date || null,
            effectiveDate: d.effective_date || null,
            postedDate: d.posted_date || null,
            operationId: d.operation_id || null,
            reversesEntryId: d.reverses_entry_id || null,
            metadata: d.metadata || {},
            recordedAt: String(d.recorded_at || row.created_at || ""),
          });
        });
    } catch {
      continue;
    }
  }

  return [];
}

/**
 * Deterministically derives structured chronological ledger entries from paid
 * `leave_balances`, `leave_balance_adjustments`, `leave_requests`, and `audit_logs`
 * (`LEAVE_LEDGER_ENTRY`), excluding UNPAID usage and never fabricating phantom
 * reversals for pending requests cancelled prior to approval.
 */
export function deriveLeaveLedgerFromState(params: {
  balances?: Array<{
    id?: string;
    organization_id?: string | null;
    employee_id: string;
    leave_type_id?: string | null;
    allocated?: number;
    carried_forward?: number;
    adjusted?: number;
    used?: number;
    period_start?: string;
    leave_types?: { code?: string | null; name?: string | null; is_paid?: boolean | null } | null;
  }>;
  requests?: Array<{
    id: string;
    organization_id?: string | null;
    employee_id: string;
    leave_type_id?: string | null;
    start_date: string;
    end_date: string;
    total_days: number;
    status: string;
    reason?: string | null;
    review_note?: string | null;
    reviewed_at?: string | null;
    cancelled_at?: string | null;
    created_at: string;
    leave_types?: { code?: string | null; name?: string | null; is_paid?: boolean | null } | null;
  }>;
  adjustments?: Array<{
    id?: string;
    organization_id?: string | null;
    employee_id: string;
    leave_type_id?: string | null;
    leave_type_code?: string | null;
    amount: number;
    reason?: string | null;
    adjusted_by?: string | null;
    actor_id?: string | null;
    idempotency_key?: string | null;
    entry_type?: string | null;
    from_date?: string | null;
    to_date?: string | null;
    days?: number | null;
    leave_request_id?: string | null;
    reason_code?: string | null;
    operation_id?: string | null;
    reverses_entry_id?: string | null;
    effective_date?: string | null;
    posted_date?: string | null;
    created_at?: string;
  }>;
  existingEntries?: LeaveLedgerRecord[];
  employeeId?: string | null;
}): LeaveLedgerRecord[] {
  const {
    balances = [],
    requests = [],
    adjustments = [],
    existingEntries = [],
    employeeId = null,
  } = params;

  const categoryMap = new Map<string, { code: string; isPaid: boolean }>();
  for (const b of balances) {
    if (b.leave_type_id && b.leave_types?.code) {
      const code = normalizeLeaveCategoryCode(b.leave_types.code);
      categoryMap.set(b.leave_type_id, {
        code,
        isPaid: !isUnpaidLeaveCategory(code, b.leave_types?.is_paid),
      });
    }
  }
  for (const r of requests) {
    if (r.leave_type_id && r.leave_types?.code) {
      const code = normalizeLeaveCategoryCode(r.leave_types.code);
      categoryMap.set(r.leave_type_id, {
        code,
        isPaid: !isUnpaidLeaveCategory(code, r.leave_types?.is_paid),
      });
    }
  }

  const requestById = new Map<string, NonNullable<typeof requests>[number]>();
  for (const req of requests) {
    if (req?.id) requestById.set(req.id, req);
  }

  const byDedupeKey = new Map<string, LeaveLedgerRecord>();
  const existingKeys = new Set<string>();

  for (const rawEntry of existingEntries) {
    if (employeeId && rawEntry.employeeId !== employeeId) continue;
    const rawCode = normalizeLeaveCategoryCode(
      rawEntry.leaveType || rawEntry.leaveTypeCode || categoryMap.get(rawEntry.leaveTypeId || "")?.code
    );
    if (isUnpaidLeaveCategory(rawCode)) continue;

    // Enrich missing dates on historical audit entries from linked request when available
    const linkedReqId = rawEntry.leaveRequestId || rawEntry.requestId || null;
    const linkedReq = linkedReqId ? requestById.get(linkedReqId) : undefined;
    const enriched = toFullLedgerRecord({
      ...rawEntry,
      leaveTypeCode: rawCode,
      fromDate: rawEntry.fromDate || (linkedReq ? normalizeIsoDateOnly(linkedReq.start_date) : null),
      toDate: rawEntry.toDate || (linkedReq ? normalizeIsoDateOnly(linkedReq.end_date) : null),
      effectiveDate:
        rawEntry.effectiveDate || (linkedReq ? normalizeIsoDateOnly(linkedReq.start_date) : null),
    });

    const key = enriched.dedupeKey || enriched.id;
    if (!existingKeys.has(key)) {
      existingKeys.add(key);
      byDedupeKey.set(key, enriched);
    }
  }

  const candidates: Array<LeaveLedgerEntryInput & { id?: string; recordedAt?: string }> = [];

  // 1. Adjustments (excluding UNPAID and mapping leave_approve / leave_cancel_reversal / monthly_accrual cleanly)
  const accrualCreditedByBucket = new Map<string, number>();
  for (const e of Array.from(byDedupeKey.values())) {
    if (e.canonicalType === "credit" && e.reasonCode !== "OPENING_CARRY_FORWARD") {
      const k = `${e.employeeId}:${e.leaveType}`;
      accrualCreditedByBucket.set(k, (accrualCreditedByBucket.get(k) || 0) + Number(e.delta || 0));
    }
  }

  for (const adj of adjustments) {
    if (employeeId && adj.employee_id !== employeeId) continue;
    const metaCat = adj.leave_type_id ? categoryMap.get(adj.leave_type_id) : undefined;
    const code = normalizeLeaveCategoryCode(adj.leave_type_code || metaCat?.code);
    if (isUnpaidLeaveCategory(code, metaCat?.isPaid)) continue;

    const idemp = adj.idempotency_key || null;
    const extractedReqId =
      adj.leave_request_id ||
      (idemp && /^leave_(?:approve|cancel_reversal):([0-9a-f-]{36})$/i.test(idemp)
        ? idemp.split(":")[1]
        : null) ||
      (adj.reason && /^Leave approved:\s*([0-9a-f-]{36})$/i.test(adj.reason)
        ? adj.reason.match(/([0-9a-f-]{36})/i)?.[1] || null
        : null);

    // If this row was already persisted as a deduplicated audit entry, skip duplicate insertion
    const dedupeKey =
      idemp ||
      (extractedReqId && Number(adj.amount) < 0 ? `leave_approve:${extractedReqId}` : null) ||
      `adj_${adj.id || `${adj.employee_id}_${adj.created_at}`}`;

    const linkedReq = extractedReqId ? requestById.get(extractedReqId) : undefined;
    const canonicalType = normalizeLedgerEntryType({
      entryType: adj.entry_type,
      reasonCode: adj.reason_code,
      idempotencyKey: idemp,
      dedupeKey,
      reason: adj.reason,
    });

    if (canonicalType === "credit" && adj.reason_code !== "OPENING_CARRY_FORWARD") {
      const k = `${adj.employee_id}:${code}`;
      if (!byDedupeKey.has(dedupeKey)) {
        accrualCreditedByBucket.set(k, (accrualCreditedByBucket.get(k) || 0) + Number(adj.amount || 0));
      }
    }

    candidates.push({
      id: adj.id || dedupeKey,
      dedupeKey,
      idempotencyKey: idemp || dedupeKey,
      organizationId: adj.organization_id || null,
      employeeId: adj.employee_id,
      leaveTypeId: adj.leave_type_id || null,
      leaveTypeCode: code,
      entryType: canonicalType,
      canonicalType,
      delta: Number(adj.amount || 0),
      days: adj.days !== undefined && adj.days !== null ? Number(adj.days) : Math.abs(Number(adj.amount || 0)),
      balanceBefore: 0,
      balanceAfter: 0,
      requestId: extractedReqId,
      leaveRequestId: extractedReqId,
      actorId: adj.actor_id || adj.adjusted_by || null,
      actor: adj.actor_id || adj.adjusted_by || null,
      reason:
        canonicalType === "debit" && linkedReq
          ? linkedReq.review_note || linkedReq.reason || ""
          : String(adj.reason || `HR ${code} adjustment`),
      reasonCode: adj.reason_code || undefined,
      fromDate: adj.from_date || linkedReq?.start_date || null,
      toDate: adj.to_date || linkedReq?.end_date || null,
      effectiveDate: adj.effective_date || linkedReq?.start_date || adj.created_at || null,
      postedDate: adj.posted_date || adj.created_at || null,
      operationId: adj.operation_id || (extractedReqId ? `leave:${extractedReqId}` : adj.id ? `adj:${adj.id}` : undefined),
      reversesEntryId: adj.reverses_entry_id || null,
      recordedAt: String(adj.created_at || new Date().toISOString()),
    });
  }

  // 2. Balances -> opening carry-forward + unattributed accrued credits (avoiding double-count)
  for (const b of balances) {
    if (employeeId && b.employee_id !== employeeId) continue;
    const code = normalizeLeaveCategoryCode(b.leave_types?.code || categoryMap.get(b.leave_type_id || "")?.code);
    const isPaid = b.leave_types?.is_paid ?? categoryMap.get(b.leave_type_id || "")?.isPaid;
    if (isUnpaidLeaveCategory(code, isPaid)) continue;

    const periodStart = normalizeIsoDateOnly(b.period_start) || "2026-01-01";
    const periodDate = `${periodStart}T00:00:00.000Z`;

    const opening = Number(b.carried_forward || 0);
    if (opening > 0) {
      const dedupeKey = `derived_opening_${b.employee_id}_${code}_${periodStart}`;
      candidates.push({
        dedupeKey,
        id: dedupeKey,
        idempotencyKey: dedupeKey,
        organizationId: b.organization_id || null,
        employeeId: b.employee_id,
        leaveBalanceId: b.id || null,
        leaveTypeId: b.leave_type_id || null,
        leaveTypeCode: code,
        entryType: "opening",
        canonicalType: "credit",
        delta: opening,
        days: opening,
        balanceBefore: 0,
        balanceAfter: 0,
        reason: `Opening ${code} carry-forward balance`,
        reasonCode: "OPENING_CARRY_FORWARD",
        effectiveDate: periodStart,
        postedDate: periodStart,
        operationId: dedupeKey,
        recordedAt: periodDate,
      });
    }

    const allocated = Number(b.allocated || 0);
    const alreadyCredited = accrualCreditedByBucket.get(`${b.employee_id}:${code}`) || 0;
    const unattributedAllocated = Number((allocated - alreadyCredited).toFixed(2));
    if (unattributedAllocated > 0) {
      const dedupeKey = `derived_accrual_${b.employee_id}_${code}_${periodStart}`;
      candidates.push({
        dedupeKey,
        id: dedupeKey,
        idempotencyKey: dedupeKey,
        organizationId: b.organization_id || null,
        employeeId: b.employee_id,
        leaveBalanceId: b.id || null,
        leaveTypeId: b.leave_type_id || null,
        leaveTypeCode: code,
        entryType: "credit",
        canonicalType: "credit",
        delta: unattributedAllocated,
        days: unattributedAllocated,
        balanceBefore: 0,
        balanceAfter: 0,
        reason: `Annual/monthly ${code} credit (${unattributedAllocated}d)`,
        reasonCode: "MONTHLY_ACCRUAL",
        effectiveDate: periodStart,
        postedDate: periodStart,
        operationId: dedupeKey,
        recordedAt: periodDate,
      });
    }
  }

  // 3. Leave Requests -> approved debits & ONLY genuinely previously-approved cancelled reversals
  //    Never fabricate debits/reversals from cancelled_at when a pending request was cancelled!
  for (const req of requests) {
    if (employeeId && req.employee_id !== employeeId) continue;
    const meta = req.leave_type_id ? categoryMap.get(req.leave_type_id) : undefined;
    const code = normalizeLeaveCategoryCode(req.leave_types?.code || meta?.code);
    const isPaid = req.leave_types?.is_paid ?? meta?.isPaid;
    if (isUnpaidLeaveCategory(code, isPaid)) continue;

    const days = Number(req.total_days || 0);
    if (days <= 0) continue;

    const fromDate = normalizeIsoDateOnly(req.start_date);
    const toDate = normalizeIsoDateOnly(req.end_date);
    const createdIso = String(req.created_at || "");

    if (req.status === "approved") {
      const dedupeKey = `leave_approve:${req.id}`;
      // For historical/seeded rows without reviewed_at, keep distinct timestamp anchored near leave date when batch-seeded
      const approveTs = req.reviewed_at
        ? String(req.reviewed_at)
        : fromDate
        ? `${fromDate}T09:00:00.000Z`
        : createdIso;
      candidates.push({
        dedupeKey,
        id: dedupeKey,
        idempotencyKey: dedupeKey,
        organizationId: req.organization_id || null,
        employeeId: req.employee_id,
        leaveTypeId: req.leave_type_id || null,
        leaveTypeCode: code,
        entryType: "debit",
        canonicalType: "debit",
        delta: -days,
        days,
        balanceBefore: 0,
        balanceAfter: 0,
        requestId: req.id,
        leaveRequestId: req.id,
        reason: String(req.review_note || req.reason || ""),
        reasonCode: "LEAVE_APPROVED",
        fromDate,
        toDate,
        effectiveDate: fromDate,
        postedDate: normalizeIsoDateOnly(req.reviewed_at || createdIso) || fromDate,
        operationId: `leave:${req.id}`,
        recordedAt: approveTs,
      });
    } else if (req.status === "cancelled") {
      const hasApproveInAudit = existingKeys.has(`leave_approve:${req.id}`);
      const hasReversalInAudit = existingKeys.has(`leave_cancel_reversal:${req.id}`);
      const wasApprovedBeforeCancel =
        Boolean(req.reviewed_at) ||
        /approved earlier/i.test(String(req.review_note || "")) ||
        hasApproveInAudit ||
        hasReversalInAudit;

      if (wasApprovedBeforeCancel) {
        const approveKey = `leave_approve:${req.id}`;
        const approveTs = req.reviewed_at
          ? String(req.reviewed_at)
          : fromDate
          ? `${fromDate}T09:00:00.000Z`
          : createdIso;
        candidates.push({
          dedupeKey: approveKey,
          id: approveKey,
          idempotencyKey: approveKey,
          organizationId: req.organization_id || null,
          employeeId: req.employee_id,
          leaveTypeId: req.leave_type_id || null,
          leaveTypeCode: code,
          entryType: "debit",
          canonicalType: "debit",
          delta: -days,
          days,
          balanceBefore: 0,
          balanceAfter: 0,
          requestId: req.id,
          leaveRequestId: req.id,
          reason: String(req.review_note || req.reason || ""),
          reasonCode: "LEAVE_APPROVED",
          fromDate,
          toDate,
          effectiveDate: fromDate,
          postedDate: normalizeIsoDateOnly(req.reviewed_at || createdIso) || fromDate,
          operationId: `leave:${req.id}`,
          recordedAt: approveTs,
        });

        const revKey = `leave_cancel_reversal:${req.id}`;
        const revTs = String(
          req.cancelled_at ||
            new Date(new Date(approveTs).getTime() + 1000).toISOString()
        );
        candidates.push({
          dedupeKey: revKey,
          id: revKey,
          idempotencyKey: revKey,
          organizationId: req.organization_id || null,
          employeeId: req.employee_id,
          leaveTypeId: req.leave_type_id || null,
          leaveTypeCode: code,
          entryType: "reversal",
          canonicalType: "reversal",
          delta: days,
          days,
          balanceBefore: 0,
          balanceAfter: 0,
          requestId: req.id,
          leaveRequestId: req.id,
          reversesEntryId: approveKey,
          reason: sanitizeLedgerReasonText(req.review_note) || "Cancelled after approval",
          reasonCode: "LEAVE_CANCELLED",
          fromDate,
          toDate,
          effectiveDate: fromDate,
          postedDate: normalizeIsoDateOnly(revTs) || fromDate,
          operationId: `leave:${req.id}`,
          recordedAt: revTs,
        });
      }
    }
  }

  for (const cand of candidates) {
    if (!byDedupeKey.has(cand.dedupeKey)) {
      byDedupeKey.set(cand.dedupeKey, toFullLedgerRecord(cand));
    }
  }

  const recomputed = recomputeLedgerRunningBalances(Array.from(byDedupeKey.values()));
  return recomputed.reverse();
}

export type RawLedgerInputRow = Partial<
  Omit<
    LeaveLedgerRecord,
    "entryType" | "canonicalType" | "reasonCode" | "operationId" | "effectiveDate" | "postedDate"
  >
> & {
  entryType?: LeaveLedgerEntryInput["entryType"] | string;
  canonicalType?: CanonicalLedgerEventType;
  reasonCode?: string | null;
  operationId?: string | null;
  effectiveDate?: string | null;
  postedDate?: string | null;
};

/**
 * Normalizes any array of raw or partial ledger rows (including test/mock rows)
 * into clean `LeaveLedgerRecord` objects while filtering out `UNPAID` entries.
 */
export function normalizeLedgerRecordsForView(
  rawEntries: RawLedgerInputRow[] = []
): LeaveLedgerRecord[] {
  const out: LeaveLedgerRecord[] = [];
  for (const raw of rawEntries) {
    if (!raw) continue;
    const cat = normalizeLeaveCategoryCode(raw.leaveType || raw.leaveTypeCode);
    if (isUnpaidLeaveCategory(cat)) continue;

    out.push(
      toFullLedgerRecord({
        id: raw.id,
        dedupeKey: raw.dedupeKey || raw.idempotencyKey || raw.id || `${cat}_${raw.recordedAt || ""}`,
        idempotencyKey: raw.idempotencyKey || raw.dedupeKey || null,
        organizationId: raw.organizationId || null,
        employeeId: String(raw.employeeId || ""),
        leaveBalanceId: raw.leaveBalanceId || null,
        leaveTypeId: raw.leaveTypeId || null,
        leaveTypeCode: cat,
        entryType: (raw.entryType as LeaveLedgerEntryInput["entryType"]) || "adjustment",
        canonicalType: raw.canonicalType,
        delta: Number(raw.delta || 0),
        days: raw.days,
        balanceBefore: Number(raw.balanceBefore || 0),
        balanceAfter: Number(raw.balanceAfter || 0),
        requestId: raw.requestId || raw.leaveRequestId || null,
        leaveRequestId: raw.leaveRequestId || raw.requestId || null,
        actorId: raw.actorId || raw.actor || null,
        actor: raw.actor || raw.actorId || null,
        reason: String(raw.reason || ""),
        reasonCode: raw.reasonCode || null,
        fromDate: raw.fromDate || null,
        toDate: raw.toDate || null,
        effectiveDate: raw.effectiveDate || null,
        postedDate: raw.postedDate || null,
        operationId: raw.operationId || null,
        reversesEntryId: raw.reversesEntryId || null,
        recordedAt: raw.recordedAt,
        metadata: raw.metadata,
      })
    );
  }
  return out;
}
