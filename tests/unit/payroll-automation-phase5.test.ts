import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockNotify, mockGetHrUsers } = vi.hoisted(() => ({
  mockNotify: vi.fn(async () => ({ success: true, inAppCount: 1, emailCount: 1 })),
  mockGetHrUsers: vi.fn(async () => ["hr-1"]),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({}),
  supabaseAdmin: {},
}));
vi.mock("@/features/notifications/notify", () => ({
  notify: mockNotify,
}));
vi.mock("@/features/notifications/recipients", () => ({
  getHrUsers: mockGetHrUsers,
}));

import {
  initiatePayrollPayout,
  reconcilePayrollPayout,
} from "@/features/payroll/server/payout-reconciliation";
import { runScheduledMonthlyPayrollDrafts } from "@/features/payroll/server/scheduled-draft-job";
import {
  formatPaymentMethodLabel,
  isSupportedNetBankingRail,
  isSupportedPaymentMethod,
  isValidIfscCode,
  isValidUpiId,
  maskPayoutLinkContact,
} from "@/features/payroll/mock-data";
import { buildPayslipPdfBytes } from "@/features/payroll/payslip-pdf";
import { sanitizePayrollAuditDetails } from "@/features/payroll/persistence";

// Distinct actors for each maker-checker role; none of them is the paid employee (emp-good).
const CREATOR_ID = "hr-creator-1";
const APPROVER_ID = "admin-approver-1";
const PAYOUT_INITIATOR_ID = "admin-payout-1";
const SETTLEMENT_VERIFIER_ID = "admin-verifier-1";

function createPhase5MockDb() {
  const orgs = [{ id: "org-1", name: "Zen Xea", status: "active" }];
  const employees = [
    {
      id: "emp-good",
      organization_id: "org-1",
      full_name: "Aarav Sharma",
      email: "aarav@zenxea.com",
      joined_on: "2025-01-01",
      status: "active",
      timezone: "Asia/Kolkata",
      departments: { name: "Engineering" },
      job_titles: { title_name: "Engineer" },
    },
    {
      id: "emp-bad",
      organization_id: "org-1",
      full_name: "Broken Record",
      email: "broken@zenxea.com",
      joined_on: "2025-01-01",
      status: "active",
      timezone: "Asia/Kolkata",
      departments: { name: "Ops" },
      job_titles: { title_name: "Ops" },
    },
  ];
  const profiles = [
    {
      id: "prof-good",
      organization_id: "org-1",
      employee_id: "emp-good",
      monthly_salary: 15000,
      payment_method: "upi",
      upi_id: "aarav.sharma@okaxis",
      upi_id_masked: "aa••••ma@okaxis",
      earnings_components: [],
      fixed_deductions: [],
      updated_at: "2026-11-01T00:00:00Z",
    },
  ];
  const runs: any[] = [];
  const auditLogs: any[] = [];
  let seq = 1;

  const from = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let orderCols: Array<{ col: string; asc: boolean }> = [];
    let limitN: number | null = null;

    const getSource = () => {
      if (table === "organizations") return orgs;
      if (table === "employees") return employees;
      if (table === "payroll_profiles") return profiles;
      if (table === "payroll_runs") return runs;
      if (table === "payroll_audit_logs") return auditLogs;
      return [];
    };

    const applyQuery = () => {
      let res = getSource().filter((r) => filters.every((fn) => fn(r)));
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
        if (table === "attendance_days" && col === "employee_id" && val === "emp-bad") {
          throw new Error("Simulated attendance read failure for emp-bad");
        }
        filters.push((r) => r[col] === val);
        return chain;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return chain;
      },
      gte: () => chain,
      lte: () => chain,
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
          getSource().push(created);
          return { data: created, error: null };
        }
        if (pendingUpdate) {
          const matches = applyQuery();
          if (!matches[0]) return { data: null, error: { message: "Not found" } };
          Object.assign(matches[0], pendingUpdate);
          return { data: matches[0], error: null };
        }
        return { data: applyQuery()[0] || null, error: null };
      },
      maybeSingle: async () => ({ data: applyQuery()[0] || null, error: null }),
      then: (resolve: any) => {
        if (pendingInsert) {
          const created = { id: `row-${seq++}`, ...pendingInsert };
          getSource().push(created);
          return resolve({ data: created, error: null });
        }
        return resolve({ data: applyQuery(), error: null });
      },
    };
    return chain;
  };

  return { db: { from }, runs, auditLogs };
}

describe("Phase 5 Scheduled Drafts, Transition-Once Notifications & Payout Reconciliation", () => {
  beforeEach(() => {
    mockNotify.mockClear();
    mockGetHrUsers.mockClear();
  });

  it("respects scheduler toggle and isolates per-employee errors without duplicating drafts on retry", async () => {
    const { db, runs, auditLogs } = createPhase5MockDb();

    const disabled = await runScheduledMonthlyPayrollDrafts({
      db,
      monthKey: "2026-11",
      enabled: false,
    });
    expect(disabled.skipped).toBe(true);
    expect(disabled.reason).toBe("PAYROLL_AUTO_DRAFT_DISABLED");

    const run1 = await runScheduledMonthlyPayrollDrafts({
      db,
      monthKey: "2026-11",
      enabled: true,
    });
    expect(run1.skipped).toBe(false);
    expect(run1.employeesProcessed).toBe(2);
    expect(run1.employeesSucceeded).toBe(1);
    expect(run1.employeesFailed).toBe(1);
    expect(runs).toHaveLength(1);
    expect(runs[0].employee_id).toBe("emp-good");
    expect(auditLogs.some((l) => l.action === "SCHEDULED_DRAFT_ERROR" && l.employee_id === "emp-bad")).toBe(true);

    // Retry is idempotent: still 1 run row for emp-good
    const run2 = await runScheduledMonthlyPayrollDrafts({
      db,
      monthKey: "2026-11",
      enabled: true,
    });
    expect(run2.employeesSucceeded).toBe(1);
    expect(runs).toHaveLength(1);
  });

  it("separates payout initiation (PAYOUT_PENDING) from verified settlement (PAID) with masking and dedupe keys", async () => {
    const { db, runs, auditLogs } = createPhase5MockDb();
    runs.push({
      id: "run-1",
      organization_id: "org-1",
      employee_id: "emp-good",
      payroll_month: "2026-11",
      run_version: 1,
      status: "APPROVED",
      created_by: CREATOR_ID,
      approved_by: APPROVER_ID,
      net_pay: 15000,
      payment_method: "upi",
      masked_payment_destination: "aa••••ma@okaxis",
      payout_idempotency_key: null,
      payout_reference: null,
    });

    // 1. Initiation moves ONLY to PAYOUT_PENDING (never PAID!)
    const init1 = await initiatePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-1",
      actorId: PAYOUT_INITIATOR_ID,
      providerName: "RazorpayX",
    });
    expect(init1.ok).toBe(true);
    if (!init1.ok) return;
    expect(init1.run.status).toBe("PAYOUT_PENDING");
    expect(init1.idempotentReplay).toBe(false);

    // Replay returns idempotentReplay: true without duplicate status change
    const initReplay = await initiatePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-1",
      actorId: PAYOUT_INITIATOR_ID,
    });
    expect(initReplay.ok).toBe(true);
    if (initReplay.ok) expect(initReplay.idempotentReplay).toBe(true);

    // Notification used dedupeKey and never exposes salary figures or raw UPI
    expect(mockNotify).toHaveBeenCalledTimes(1);
    const firstNotif = (mockNotify.mock.calls[0] as any)[0];
    expect(firstNotif.dedupeKey).toBe("payroll-transition:run-1:PAYOUT_PENDING");
    expect(firstNotif.body).toContain("Your payslip is published, view it in the app");
    expect(firstNotif.body).not.toMatch(/₹|15,000|15000|aarav\.sharma@okaxis/);

    // 2. Settlement callback with mismatched amount routes to RECONCILIATION_REQUIRED
    const mismatchRes = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-1",
      actorId: SETTLEMENT_VERIFIER_ID,
      providerStatus: "SETTLED",
      paymentReference: "UTR123456",
      settledAmount: 14000,
    });
    expect(mismatchRes.ok).toBe(true);
    if (mismatchRes.ok) expect(mismatchRes.run.status).toBe("RECONCILIATION_REQUIRED");

    // 3. Verified settlement with exact amount + UTR moves to PAID
    const paidRes = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-1",
      actorId: SETTLEMENT_VERIFIER_ID,
      providerStatus: "SETTLED",
      paymentReference: "UTR999888777",
      settledAmount: 15000,
    });
    expect(paidRes.ok).toBe(true);
    if (paidRes.ok) {
      expect(paidRes.run.status).toBe("PAID");
      expect(paidRes.run.payout_reference).toBe("UTR999888777");
    }
    const paidNotif = (mockNotify.mock.calls[mockNotify.mock.calls.length - 1] as any)[0];
    expect(paidNotif.body).toContain("Your payslip is published, view it in the app");
    expect(paidNotif.body).not.toMatch(/₹|15,000|15000|Gross|Deductions|Net/i);

    // Replaying identical PAID confirmation is idempotent
    const paidReplay = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-1",
      providerStatus: "SETTLED",
      paymentReference: "UTR999888777",
      settledAmount: 15000,
    });
    expect(paidReplay.ok).toBe(true);
    if (paidReplay.ok) expect(paidReplay.idempotentReplay).toBe(true);

    expect(auditLogs.length).toBeGreaterThanOrEqual(3);
  });

  it.each([
    ["creator", CREATOR_ID],
    ["approver", APPROVER_ID],
    ["paid employee", "emp-good"],
  ])("forbids the run's %s from verifying its settlement", async (_role, actorId) => {
    const { db, runs } = createPhase5MockDb();
    runs.push({
      id: "run-self",
      organization_id: "org-1",
      employee_id: "emp-good",
      payroll_month: "2026-11",
      run_version: 1,
      status: "PAYOUT_PENDING",
      created_by: CREATOR_ID,
      approved_by: APPROVER_ID,
      net_pay: 15000,
      payment_method: "upi",
      payout_reference: null,
    });

    const res = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-self",
      actorId,
      providerStatus: "SETTLED",
      paymentReference: "UTR555444333",
      settledAmount: 15000,
    });
    expect(res).toMatchObject({ ok: false, code: "SELF_VERIFICATION_FORBIDDEN" });
    expect(runs[0].status).toBe("PAYOUT_PENDING");
    expect(runs[0].payout_reference).toBeNull();
  });

  it("3. Restricts payout methods to automated digital rails, masks PII, and requires UTR for payout_link", async () => {
    expect(isSupportedPaymentMethod("upi")).toBe(true);
    expect(isSupportedPaymentMethod("net_banking")).toBe(true);
    expect(isSupportedPaymentMethod("payout_link")).toBe(true);
    expect(isSupportedPaymentMethod("cheque")).toBe(false);
    expect(isSupportedPaymentMethod("cash")).toBe(false);
    expect(isSupportedPaymentMethod("offline")).toBe(false);

    expect(isSupportedNetBankingRail("IMPS")).toBe(true);
    expect(isSupportedNetBankingRail("NEFT")).toBe(true);
    expect(isSupportedNetBankingRail("RTGS")).toBe(true);
    expect(isSupportedNetBankingRail("NACH_BULK")).toBe(true);
    expect(isSupportedNetBankingRail("CHEQUE")).toBe(false);

    expect(isValidUpiId("riya.hr@okaxis")).toBe(true);
    expect(isValidUpiId("invalid-upi")).toBe(false);
    expect(isValidIfscCode("HDFC0001234")).toBe(true);
    expect(isValidIfscCode("BADIFSC")).toBe(false);

    const maskedLink = maskPayoutLinkContact({
      email: "riya.hr@zenxea.com",
      phone: "+91 98401 44509",
    });
    expect(maskedLink).toContain("ri••••hr@zenxea.com");
    expect(maskedLink).toContain("••••••4509");
    expect(maskedLink).not.toContain("riya.hr@zenxea.com");

    const sanitized = sanitizePayrollAuditDetails({
      upi_id: "riya.hr@okaxis",
      account_number: "123456789012",
      payout_link_email: "riya.hr@zenxea.com",
      payout_link_phone: "9840144509",
    });
    expect(sanitized.upi_id).toBe("ri••••hr@okaxis");
    expect(sanitized.account_number).toBe("•••• •••• 9012");
    expect(sanitized.payout_link_email).toBe("ri••••hr@zenxea.com");
    expect(sanitized.payout_link_phone).toBe("••••••4509");

    const { db, runs } = createPhase5MockDb();
    runs.push(
      {
        id: "run-offline",
        organization_id: "org-1",
        employee_id: "emp-good",
        payroll_month: "2026-11",
        run_version: 1,
        status: "APPROVED",
        created_by: CREATOR_ID,
        approved_by: APPROVER_ID,
        net_pay: 15000,
        payment_method: "cheque",
        masked_payment_destination: "Cheque",
        payout_idempotency_key: null,
        payout_reference: null,
        has_blocking_exceptions: false,
      },
      {
        id: "run-link",
        organization_id: "org-1",
        employee_id: "emp-good",
        payroll_month: "2026-11",
        run_version: 2,
        status: "APPROVED",
        created_by: CREATOR_ID,
        approved_by: APPROVER_ID,
        net_pay: 15000,
        payment_method: "payout_link",
        masked_payment_destination: `Automated Payout Link (${maskedLink})`,
        payout_idempotency_key: null,
        payout_reference: null,
        has_blocking_exceptions: false,
      }
    );

    const blockedRes = await initiatePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-offline",
      actorId: PAYOUT_INITIATOR_ID,
    });
    expect(blockedRes.ok).toBe(false);
    if (!blockedRes.ok) expect(blockedRes.code).toBe("UNSUPPORTED_PAYMENT_METHOD");

    const initLink = await initiatePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-link",
      actorId: PAYOUT_INITIATOR_ID,
    });
    expect(initLink.ok).toBe(true);
    if (initLink.ok) expect(initLink.run.status).toBe("PAYOUT_PENDING");

    // Missing UTR on payout_link webhook settles routes to RECONCILIATION_REQUIRED
    const missingUtr = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-link",
      providerStatus: "SETTLED",
      paymentReference: "",
      settledAmount: 15000,
    });
    expect(missingUtr.ok).toBe(true);
    if (missingUtr.ok) expect(missingUtr.run.status).toBe("RECONCILIATION_REQUIRED");

    // Verified gateway UTR settles payout_link to PAID
    const settledLink = await reconcilePayrollPayout({
      db,
      organizationId: "org-1",
      runId: "run-link",
      providerStatus: "SETTLED",
      paymentReference: "GWUTR88221100",
      settledAmount: 15000,
    });
    expect(settledLink.ok).toBe(true);
    if (settledLink.ok) {
      expect(settledLink.run.status).toBe("PAID");
      expect(settledLink.run.payout_reference).toBe("GWUTR88221100");
    }
  });

  it("4. Formats payment method labels and generates valid downloadable PDF receipts", () => {
    expect(formatPaymentMethodLabel("upi")).toBe("UPI");
    expect(formatPaymentMethodLabel("net_banking")).toBe("NetBanking");
    expect(formatPaymentMethodLabel("payout_link")).toBe("Automated Payout Link");

    const pdfBytes = buildPayslipPdfBytes({
      employeeName: "Ashok Kumar",
      payrollMonth: "2026-11",
      runVersion: 1,
      status: "PAID",
      paymentMethod: "net_banking",
      payoutReference: "UTR99887766",
      payoutDateIso: "2026-12-07",
      actualWorkedDays: 22,
      paidLeaveDays: 1,
      unpaidDays: 0,
      payableWorkingDays: 23,
      divisorDays: 23,
      grossPay: 30000,
      totalDeductions: 0,
      netPay: 30000,
    });
    const pdfText = new TextDecoder().decode(pdfBytes);
    expect(pdfText.startsWith("%PDF-1.4")).toBe(true);
    expect(pdfText).toContain("Ashok Kumar");
    expect(pdfText).toContain("Paid via NetBanking");
    expect(pdfText).toContain("Gross Pay Earned: Rs. 30,000");
    expect(pdfText).toContain("Net Payable Amount: Rs. 30,000 \\(Paid via NetBanking\\)");
  });
});
