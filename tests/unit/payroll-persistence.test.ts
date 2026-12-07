import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({}),
  supabaseAdmin: {},
}));

import {
  calculateEmployeePayroll,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine";
import type { PayrollCalculationInput } from "@/features/payroll/engine";
import {
  computePayrollInputFingerprint,
  createPayrollRevision,
  detectStalePayrollInputs,
  fetchPublishedEmployeePayslips,
  sanitizePayrollAuditDetails,
  transitionPayrollRunStatus,
  upsertPayrollDraftSnapshot,
} from "@/features/payroll/persistence";

function createInMemoryPayrollDb() {
  const runs: any[] = [];
  const auditLogs: any[] = [];
  let seq = 1;

  const from = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let orderCols: Array<{ col: string; asc: boolean }> = [];
    let limitN: number | null = null;

    const applyQuery = () => {
      const source = table === "payroll_runs" ? runs : auditLogs;
      let res = source.filter((r) => filters.every((fn) => fn(r)));
      for (const o of [...orderCols].reverse()) {
        res = [...res].sort((a, b) => {
          if (a[o.col] === b[o.col]) return 0;
          return (a[o.col] < b[o.col] ? -1 : 1) * (o.asc ? 1 : -1);
        });
      }
      if (limitN !== null) res = res.slice(0, limitN);
      return res;
    };

    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return chain;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return chain;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCols.push({ col, asc: opts?.ascending !== false });
        return chain;
      },
      limit: (n: number) => {
        limitN = n;
        return chain;
      },
      insert: (row: any) => {
        pendingInsert = row;
        return chain;
      },
      update: (patch: any) => {
        pendingUpdate = patch;
        return chain;
      },
      single: async () => {
        if (pendingInsert) {
          const created = { id: `row-${seq++}`, ...pendingInsert };
          if (table === "payroll_runs") runs.push(created);
          else auditLogs.push(created);
          return { data: created, error: null };
        }
        if (pendingUpdate) {
          const matches = applyQuery();
          if (!matches[0]) return { data: null, error: { message: "Not found" } };
          Object.assign(matches[0], pendingUpdate);
          return { data: matches[0], error: null };
        }
        const matches = applyQuery();
        return { data: matches[0] || null, error: null };
      },
      maybeSingle: async () => {
        const matches = applyQuery();
        return { data: matches[0] || null, error: null };
      },
      then: (resolve: any) => {
        if (pendingInsert) {
          const created = { id: `row-${seq++}`, ...pendingInsert };
          if (table === "payroll_runs") runs.push(created);
          else auditLogs.push(created);
          return resolve({ data: created, error: null });
        }
        return resolve({ data: applyQuery(), error: null });
      },
    };
    return chain;
  };

  return { db: { from }, runs, auditLogs };
}

function buildValidInput(overrides?: Partial<PayrollCalculationInput>): PayrollCalculationInput {
  const emp = {
    id: "emp-1",
    full_name: "Aarav Sharma",
    email: "aarav.sharma@zenxea.com",
    joined_on: "2025-01-01",
    status: "active",
    timezone: "Asia/Kolkata",
  };
  const cal = resolvePayrollMonthCalendar({ monthKey: "2026-11", employee: emp, holidays: [] });
  return {
    monthKey: "2026-11",
    employee: emp,
    salaryProfile: { id: "prof-1", employee_id: "emp-1", monthly_salary: 15000 },
    attendanceDays: cal.scheduledWorkingDates.map((d, i) => ({
      id: `att-${i}`,
      work_date: d,
      status: "present",
      total_minutes: 480,
    })),
    leaveRequests: [],
    leaveBalances: [
      { id: "bal-cl", leave_type_code: "CL", allocated: 6, used: 0 },
      { id: "bal-sl", leave_type_code: "SL", allocated: 6, used: 0 },
      { id: "bal-el", leave_type_code: "EL", allocated: 12, used: 0 },
    ],
    holidays: [],
    ...overrides,
  };
}

describe("Phase 3 Payroll Persistence, Immutability, Stale-Input Guard & Audit", () => {
  it("sanitizes raw UPI/bank fields in audit logs and detects stale calculation inputs", () => {
    const sanitized = sanitizePayrollAuditDetails({
      upi_id: "aarav.sharma@okaxis",
      account_number: "123456784821",
      net_pay: 15000,
    });
    expect(sanitized.upi_id).toBe("aa••••ma@okaxis");
    expect(sanitized.account_number).toBe("•••• •••• 4821");
    expect(sanitized.net_pay).toBe(15000);

    const inputA = buildValidInput();
    const inputB = buildValidInput({
      salaryProfile: { id: "prof-1", employee_id: "emp-1", monthly_salary: 18000 },
    });
    const fpA = computePayrollInputFingerprint(inputA);
    const fpB = computePayrollInputFingerprint(inputB);
    expect(fpA).not.toBe(fpB);
    expect(detectStalePayrollInputs({ input_fingerprint: fpA }, fpB).isStale).toBe(true);
  });

  it("blocks approval on blocking exceptions or stale inputs, enforces immutability, and creates revisions", async () => {
    const { db, runs, auditLogs } = createInMemoryPayrollDb();

    // 1. Draft with blocking exception (missing salary profile) -> NEEDS_REVIEW
    const badInput = buildValidInput({ salaryProfile: null });
    const badCalc = calculateEmployeePayroll(badInput);
    const badRes = await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: badCalc,
      inputFingerprint: computePayrollInputFingerprint(badInput),
    });
    expect(badRes.ok).toBe(true);
    if (!badRes.ok) return;
    expect(badRes.data.status).toBe("NEEDS_REVIEW");

    // Approval must be rejected due to blocking exceptions
    const blockedApprove = await transitionPayrollRunStatus({
      db,
      organizationId: "org-1",
      runId: badRes.data.id,
      actorId: "admin-1",
      toStatus: "APPROVED",
    });
    expect(blockedApprove.ok).toBe(false);
    if (!blockedApprove.ok) expect(blockedApprove.code).toBe("BLOCKING_EXCEPTIONS");

    // 2. Fix salary profile & recalculate draft cleanly -> DRAFT
    const goodInput = buildValidInput();
    const goodCalc = calculateEmployeePayroll(goodInput);
    const goodFp = computePayrollInputFingerprint(goodInput);
    const draftRes = await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: goodCalc,
      inputFingerprint: goodFp,
      paymentMethod: "upi",
      maskedPaymentDestination: "aa••••ma@okaxis",
    });
    expect(draftRes.ok).toBe(true);
    if (!draftRes.ok) return;
    expect(draftRes.data.status).toBe("DRAFT");

    // Stale fingerprint blocks approval and logs STALE_INPUT_BLOCKED
    const staleApprove = await transitionPayrollRunStatus({
      db,
      organizationId: "org-1",
      runId: draftRes.data.id,
      actorId: "admin-1",
      toStatus: "APPROVED",
      currentInputFingerprint: "stale-hash",
    });
    expect(staleApprove.ok).toBe(false);
    if (!staleApprove.ok) expect(staleApprove.code).toBe("STALE_INPUTS");
    expect(auditLogs.some((l) => l.action === "STALE_INPUT_BLOCKED")).toBe(true);

    // Employee published query does NOT return DRAFT
    const empDraftCheck = await fetchPublishedEmployeePayslips({
      db,
      organizationId: "org-1",
      employeeId: "emp-1",
    });
    expect(empDraftCheck).toHaveLength(0);

    // 3. Approve -> PAYOUT_PENDING -> PAID
    const approved = await transitionPayrollRunStatus({
      db,
      organizationId: "org-1",
      runId: draftRes.data.id,
      actorId: "admin-1",
      toStatus: "APPROVED",
      currentInputFingerprint: goodFp,
    });
    expect(approved.ok).toBe(true);

    // Direct upsert over APPROVED snapshot must fail (SNAPSHOT_IMMUTABLE)
    const overwriteAttempt = await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: goodCalc,
      inputFingerprint: goodFp,
    });
    expect(overwriteAttempt.ok).toBe(false);
    if (!overwriteAttempt.ok) expect(overwriteAttempt.code).toBe("SNAPSHOT_IMMUTABLE");

    const pending = await transitionPayrollRunStatus({
      db,
      organizationId: "org-1",
      runId: draftRes.data.id,
      actorId: "admin-1",
      toStatus: "PAYOUT_PENDING",
      payoutIdempotencyKey: "idem-org1-emp1-202611-v1",
    });
    expect(pending.ok).toBe(true);

    const paid = await transitionPayrollRunStatus({
      db,
      organizationId: "org-1",
      runId: draftRes.data.id,
      actorId: "admin-1",
      toStatus: "PAID",
      payoutReference: "PAY-202611-001",
    });
    expect(paid.ok).toBe(true);

    // Employee now sees published PAID payslip
    const published = await fetchPublishedEmployeePayslips({
      db,
      organizationId: "org-1",
      employeeId: "emp-1",
    });
    expect(published).toHaveLength(1);
    expect(published[0].status).toBe("PAID");

    // 4. Create revision v2 without mutating historical PAID v1
    const revInput = buildValidInput({
      salaryProfile: { id: "prof-1", employee_id: "emp-1", monthly_salary: 16500 },
    });
    const revRes = await createPayrollRevision({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: calculateEmployeePayroll(revInput),
      inputFingerprint: computePayrollInputFingerprint(revInput),
      revisionReason: "Retroactive increment approved",
    });
    expect(revRes.ok).toBe(true);
    if (!revRes.ok) return;
    expect(revRes.data.run_version).toBe(2);
    expect(revRes.data.supersedes_run_id).toBe(draftRes.data.id);
    expect(runs).toHaveLength(2);
    expect(runs[0].status).toBe("PAID");
    expect(runs[0].net_pay).toBe(15000);
  });
});
