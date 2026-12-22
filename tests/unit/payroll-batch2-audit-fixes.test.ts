import { createHmac } from "crypto";
import { NextRequest } from "next/server";
import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  computePayrollInputFingerprint,
  createPayrollRevision,
  getPriorPaidRunsForMonth,
  transitionPayrollRunStatus,
} from "@/features/payroll/persistence/payroll-repository";
import {
  initiatePayrollPayout,
  reconcilePayrollPayout,
} from "@/features/payroll/server/payout-reconciliation";
import { calculateEmployeePayroll } from "@/features/payroll/engine/calculator";
import {
  listOrgPayrollDirectory,
  syncEmployeePayrollSalaryProfile,
} from "@/features/payroll/server/payroll-data-loader";
import { notifyPayrollTransition } from "@/features/payroll/server/payroll-notifications";
import type { PayrollCalculationInput } from "@/features/payroll/engine/types";

const mockNotify = vi.fn(async () => ({}));
vi.mock("@/features/notifications/notify", () => ({
  notify: (...args: any[]) => mockNotify(...args),
}));
vi.mock("@/features/notifications/recipients", () => ({
  getHrUsers: async () => ["hr-1"],
}));

const mockReconcileDb: any = { from: vi.fn(), rpc: vi.fn() };
vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => mockReconcileDb,
}));

function makeBaseInput(overrides: Partial<PayrollCalculationInput> = {}): PayrollCalculationInput {
  return {
    monthKey: "2026-11",
    asOfDate: "2026-12-01",
    employee: {
      id: "emp-1",
      full_name: "Test Employee",
      joined_on: "2026-01-01",
      designation: "Engineer",
      employment_category: "full_time",
    },
    salaryProfile: {
      id: "prof-1",
      employee_id: "emp-1",
      monthly_salary: 25000,
    },
    attendanceDays: Array.from({ length: 25 }, (_, i) => ({
      work_date: `2026-11-${String(i + 2).padStart(2, "0")}`,
      status: "present",
      total_minutes: 480,
    })),
    leaveRequests: [],
    leaveBalances: [],
    holidays: [],
    ...overrides,
  };
}

describe("Payroll & Payouts Batch 2 hardening fixes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("H4: initiatePayrollPayout and reconcilePayrollPayout enforce maker-checker even for admin", async () => {
    const mockDb: any = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "run-1",
                  organization_id: "org-1",
                  employee_id: "admin-1",
                  payroll_month: "2026-11",
                  run_version: 1,
                  status: "APPROVED",
                  approved_by: "admin-1",
                  net_pay: 20000,
                  payment_method: "upi",
                },
                error: null,
              }),
            }),
          }),
        }),
      }),
    };

    const initRes = await initiatePayrollPayout({
      db: mockDb,
      organizationId: "org-1",
      runId: "run-1",
      actorId: "admin-1",
    });
    expect(initRes.ok).toBe(false);
    if (!initRes.ok) expect(initRes.code).toBe("SELF_PAYOUT_FORBIDDEN");

    const recRes = await reconcilePayrollPayout({
      db: mockDb,
      organizationId: "org-1",
      runId: "run-1",
      actorId: "admin-1",
      callerRole: "admin",
      providerStatus: "SETTLED",
      paymentReference: "UTR123456",
      settledAmount: 20000,
    });
    expect(recRes.ok).toBe(false);
    if (!recRes.ok) expect(recRes.code).toBe("SELF_VERIFICATION_FORBIDDEN");
  });

  it("H7 & M14: transitionPayrollRunStatus routes through atomic RPC and returns CAS_CONFLICT on 40001", async () => {
    const rpcMock = vi.fn(async () => ({
      data: null,
      error: { code: "40001", message: "CAS_CONFLICT: Payroll run status changed" },
    }));
    const db: any = {
      rpc: rpcMock,
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "run-1",
                  organization_id: "org-1",
                  employee_id: "emp-2",
                  payroll_month: "2026-11",
                  run_version: 1,
                  status: "DRAFT",
                  has_blocking_exceptions: false,
                  input_fingerprint: "fp-1",
                  exceptions: [],
                },
                error: null,
              }),
            }),
          }),
        }),
      }),
    };

    const res = await transitionPayrollRunStatus({
      db,
      organizationId: "org-1",
      runId: "run-1",
      actorId: "admin-1",
      toStatus: "APPROVED",
      currentInputFingerprint: "fp-1",
    });

    expect(rpcMock).toHaveBeenCalledWith(
      "transition_payroll_run_status",
      expect.objectContaining({
        p_run_id: "run-1",
        p_expected_status: "DRAFT",
        p_to_status: "APPROVED",
      })
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("CAS_CONFLICT");
  });

  it("H8: getPriorPaidRunsForMonth throws on DB error and createPayrollRevision blocks PAYOUT_PENDING", async () => {
    const errDb: any = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                eq: async () => ({ data: null, error: { message: "connection lost" } }),
              }),
            }),
          }),
        }),
      }),
    };
    await expect(
      getPriorPaidRunsForMonth(errDb, "org-1", "emp-1", "2026-11")
    ).rejects.toThrow(/connection lost/);

    const pendingDb: any = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({
                      data: { id: "run-1", status: "PAYOUT_PENDING", run_version: 1 },
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    };
    const calc = calculateEmployeePayroll(makeBaseInput());
    const revRes = await createPayrollRevision({
      db: pendingDb,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: calc,
      inputFingerprint: "fp-1",
      revisionReason: "Fix bonus",
    });
    expect(revRes.ok).toBe(false);
    if (!revRes.ok) expect(revRes.code).toBe("PAYOUT_PENDING_LOCKED");
  });

  it("M12: computePayrollInputFingerprint changes when employee designation changes", () => {
    const fp1 = computePayrollInputFingerprint(
      makeBaseInput({
        employee: { id: "emp-1", full_name: "A", joined_on: "2026-01-01", designation: "Engineer" },
      })
    );
    const fp2 = computePayrollInputFingerprint(
      makeBaseInput({
        employee: { id: "emp-1", full_name: "A", joined_on: "2026-01-01", designation: "Tech Intern" },
      })
    );
    expect(fp1).not.toBe(fp2);
  });

  it("M13: createPayrollRevision preserves kpi_incentive_amount via shared row mapper", async () => {
    let insertedRow: any = null;
    const revDb: any = {
      from: (table: string) => {
        if (table === "payroll_audit_logs") {
          return { insert: async () => ({ error: null }) };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({
                        data: {
                          id: "run-1",
                          status: "PAID",
                          run_version: 1,
                          payment_method: "upi",
                          masked_payment_destination: "UPI",
                        },
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            }),
          }),
          insert: (row: any) => {
            insertedRow = row;
            return {
              select: () => ({
                single: async () => ({ data: { ...row, id: "run-2" }, error: null }),
              }),
            };
          },
        };
      },
    };
    const calc = calculateEmployeePayroll(
      makeBaseInput({
        policy: {
          kpiIncentiveConfig: {
            enabled: true,
            mode: "fixed_bonus",
            minScoreThreshold: 75,
            maxIncentiveCap: 5000,
            fixedBonusAmount: 1500,
            evaluationPeriod: "payroll_month",
            incompleteKpiHandling: "skip_incentive",
          },
        },
        kpiSnapshot: {
          employeeId: "emp-1",
          evaluationMonthKey: "2026-11",
          periodFrom: "2026-11-01",
          periodTo: "2026-11-30",
          overallScore: 95,
          dataStatus: "complete",
        },
      })
    );

    const revRes = await createPayrollRevision({
      db: revDb,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: calc,
      inputFingerprint: "fp-2",
      revisionReason: "Apply KPI incentive",
    });
    expect(revRes.ok).toBe(true);
    expect(insertedRow?.kpi_incentive_amount).toBe(calc.kpiIncentive?.incentiveAmount);
  });

  it("M9 & M10: duplicate UTR lookup errors abort and missing settledAmount routes to RECONCILIATION_REQUIRED", async () => {
    const dupErrDb: any = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "run-1",
                  organization_id: "org-1",
                  employee_id: "emp-2",
                  payroll_month: "2026-11",
                  run_version: 1,
                  status: "PAYOUT_PENDING",
                  net_pay: 20000,
                },
                error: null,
              }),
            }),
          }),
          // duplicate UTR check
        }),
      }),
    };
    // Make second select call return DB error
    let callCount = 0;
    dupErrDb.from = () => ({
      select: () => {
        callCount += 1;
        if (callCount === 1) {
          return {
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "run-1",
                    organization_id: "org-1",
                    employee_id: "emp-2",
                    payroll_month: "2026-11",
                    run_version: 1,
                    status: "PAYOUT_PENDING",
                    net_pay: 20000,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          eq: () => ({
            eq: async () => ({ data: null, error: { message: "UTR index timeout" } }),
          }),
        };
      },
    });

    const dupErrRes = await reconcilePayrollPayout({
      db: dupErrDb,
      organizationId: "org-1",
      runId: "run-1",
      actorId: "admin-1",
      providerStatus: "SETTLED",
      paymentReference: "UTR999999",
      settledAmount: 20000,
    });
    expect(dupErrRes.ok).toBe(false);
    if (!dupErrRes.ok) expect(dupErrRes.code).toBe("DB_ERROR");

    // M10: missing settledAmount -> RECONCILIATION_REQUIRED
    let transitionToStatus = "";
    let callIdx = 0;
    const missingAmtDb: any = {
      from: (table: string) => {
        if (table === "payroll_audit_logs") {
          return { insert: async () => ({ error: null }) };
        }
        return {
          select: () => {
            callIdx += 1;
            if (callIdx === 1 || callIdx === 4) {
              return {
                eq: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({
                      data: {
                        id: "run-1",
                        organization_id: "org-1",
                        employee_id: "emp-2",
                        payroll_month: "2026-11",
                        run_version: 1,
                        status: "PAYOUT_PENDING",
                        net_pay: 20000,
                      },
                      error: null,
                    }),
                  }),
                }),
              };
            }
            if (callIdx === 2) {
              return {
                eq: () => ({
                  eq: async () => ({ data: [], error: null }),
                }),
              };
            }
            return {
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: async () => ({ data: [], error: null }),
                  }),
                }),
              }),
            };
          },
          update: (patch: any) => {
            transitionToStatus = patch.status;
            return {
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    select: () => ({
                      single: async () => ({
                        data: {
                          id: "run-1",
                          organization_id: "org-1",
                          employee_id: "emp-2",
                          payroll_month: "2026-11",
                          run_version: 1,
                          status: patch.status,
                          net_pay: 20000,
                        },
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            };
          },
        };
      },
    };

    const missingAmtRes = await reconcilePayrollPayout({
      db: missingAmtDb,
      organizationId: "org-1",
      runId: "run-1",
      actorId: null,
      providerStatus: "SETTLED",
      paymentReference: "UTR888888",
      settledAmount: undefined,
    });
    expect(missingAmtRes.ok).toBe(true);
    expect(transitionToStatus).toBe("RECONCILIATION_REQUIRED");
  });

  it("M11: reconcile route rejects stale webhook timestamp and deduplicates repeated event_id", async () => {
    process.env.PAYROLL_WEBHOOK_SECRET = "test-webhook-secret";
    const { POST } = await import("@/app/api/payroll/payouts/reconcile/route");

    const staleTs = String(Math.floor(Date.now() / 1000) - 900);
    const bodyStr = JSON.stringify({
      organizationId: "org-1",
      runId: "run-1",
      eventId: "evt-1",
      providerStatus: "SETTLED",
      paymentReference: "UTR123456",
      settledAmount: 1000,
    });
    const staleSig = createHmac("sha256", "test-webhook-secret")
      .update(`${staleTs}.${bodyStr}`)
      .digest("hex");

    const staleReq = new NextRequest("http://localhost:3000/api/payroll/payouts/reconcile", {
      method: "POST",
      body: bodyStr,
      headers: {
        "x-payroll-webhook-signature": staleSig,
        "x-payroll-webhook-timestamp": staleTs,
        "x-payroll-webhook-event-id": "evt-1",
      },
    });
    const staleRes = await POST(staleReq);
    expect(staleRes.status).toBe(401);

    // Valid timestamp + duplicate event_id -> idempotentReplay: true
    const freshTs = String(Math.floor(Date.now() / 1000));
    const freshSig = createHmac("sha256", "test-webhook-secret")
      .update(`${freshTs}.${bodyStr}`)
      .digest("hex");

    mockReconcileDb.from = (table: string) => {
      if (table === "payout_webhook_events") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: "evt-row-1" }, error: null }),
              }),
            }),
          }),
        };
      }
      return {};
    };

    const dupReq = new NextRequest("http://localhost:3000/api/payroll/payouts/reconcile", {
      method: "POST",
      body: bodyStr,
      headers: {
        "x-payroll-webhook-signature": freshSig,
        "x-payroll-webhook-timestamp": freshTs,
        "x-payroll-webhook-event-id": "evt-1",
      },
    });
    const dupRes = await POST(dupReq);
    const dupJson = await dupRes.json();
    expect(dupRes.status).toBe(200);
    expect(dupJson.duplicateEvent).toBe(true);
    expect(dupJson.idempotentReplay).toBe(true);
  });

  it("M15 & M17: syncEmployeePayrollSalaryProfile never writes upi-on-file@upi and listOrgPayrollDirectory avoids write side effects", async () => {
    let upsertedPayload: any = null;
    const db: any = {
      from: (table: string) => {
        if (table === "payroll_profiles") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
                order: async () => ({ data: [], error: null }),
              }),
            }),
            upsert: (payload: any) => {
              upsertedPayload = payload;
              return {
                select: () => ({
                  maybeSingle: async () => ({ data: payload, error: null }),
                }),
              };
            },
          };
        }
        if (table === "employees") {
          return {
            select: () => ({
              eq: () => ({
                order: async () => ({
                  data: [
                    {
                      id: "emp-exited",
                      full_name: "Exited",
                      email: "ex@example.com",
                      joined_on: "2026-01-01",
                      exit_date: "2026-11-20",
                      status: "inactive",
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              order: () => ({ order: async () => ({ data: [], error: null }) }),
            }),
            in: async () => ({ data: [], error: null }),
          }),
        };
      },
    };

    await syncEmployeePayrollSalaryProfile({
      db,
      organizationId: "org-1",
      employeeId: "emp-1",
      monthlySalary: 15000,
    });
    expect(upsertedPayload.upi_id).toBeNull();

    upsertedPayload = null;
    const dir = await listOrgPayrollDirectory(db, "org-1");
    expect(dir.employees).toHaveLength(1);
    expect(dir.employees[0].status).toBe("inactive");
    expect(upsertedPayload).toBeNull();
  });

  it("M20, M23 & L4: blocks self-approved KPI override, flags partial KPI data, and exposes roundingDelta", () => {
    const res = calculateEmployeePayroll(
      makeBaseInput({
        policy: {
          kpiIncentiveConfig: {
            enabled: true,
            mode: "fixed_bonus",
            minScoreThreshold: 75,
            maxIncentiveCap: 5000,
            fixedBonusAmount: 1500,
            evaluationPeriod: "payroll_month",
            incompleteKpiHandling: "flag_for_review",
          },
        },
        kpiSnapshot: {
          employeeId: "emp-1",
          evaluationMonthKey: "2026-11",
          periodFrom: "2026-11-01",
          periodTo: "2026-11-30",
          overallScore: null,
          dataStatus: "partial",
          manualOverrideAmount: 2000,
          manualOverrideActorId: "emp-1", // self-approval attempt
        },
      })
    );
    expect(res.kpiIncentive?.incentiveAmount).toBe(0);
    expect(res.hasBlockingExceptions).toBe(true);
    expect(typeof res.roundingDelta).toBe("number");

    const partialRes = calculateEmployeePayroll(
      makeBaseInput({
        policy: {
          kpiIncentiveConfig: {
            enabled: true,
            mode: "fixed_bonus",
            minScoreThreshold: 75,
            maxIncentiveCap: 5000,
            fixedBonusAmount: 1500,
            evaluationPeriod: "payroll_month",
            incompleteKpiHandling: "flag_for_review",
          },
        },
        kpiSnapshot: {
          employeeId: "emp-1",
          evaluationMonthKey: "2026-11",
          periodFrom: "2026-11-01",
          periodTo: "2026-11-30",
          overallScore: 90,
          dataStatus: "partial",
        },
      })
    );
    expect(partialRes.exceptions.some((e) => e.code === "KPI_DATA_INCOMPLETE")).toBe(true);
  });

  it("L3: notifyPayrollTransition dispatches PAYOUT_PENDING notification cleanly", async () => {
    const res = await notifyPayrollTransition({
      organizationId: "org-1",
      actorId: "admin-1",
      run: {
        id: "run-1",
        organization_id: "org-1",
        employee_id: "emp-1",
        payroll_month: "2026-11",
        run_version: 1,
        status: "PAYOUT_PENDING",
        policy_version: "2026.3.0",
        input_fingerprint: "fp-1",
        calculation_breakdown: {} as any,
        source_snapshot: {},
        exceptions: [],
        has_blocking_exceptions: false,
        actual_worked_days: 25,
        paid_leave_days: 0,
        unpaid_days: 0,
        payable_working_days: 25,
        gross_pay: 25000,
        total_deductions: 0,
        net_pay: 25000,
        payment_method: "upi",
        masked_payment_destination: "ra***@okaxis",
        payout_idempotency_key: "idem-1",
        payout_reference: null,
        approved_by: "admin-1",
        approved_at: null,
        paid_at: null,
        supersedes_run_id: null,
        revision_reason: null,
        created_by: "admin-1",
        created_at: "2026-11-30T00:00:00Z",
        updated_at: "2026-11-30T00:00:00Z",
      },
    });
    expect(res.sent).toBe(true);
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });
});
