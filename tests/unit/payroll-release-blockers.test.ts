import { createHmac } from "crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPayrollMonthOverview,
  loadEmployeePayrollInput,
} from "@/features/payroll/server/payroll-data-loader";
import {
  initiatePayrollPayout,
  reconcilePayrollPayout,
} from "@/features/payroll/server/payout-reconciliation";
import { computePostPaymentRevisionDelta } from "@/features/payroll/mock-data";
import { createPayrollRevision } from "@/features/payroll/persistence/payroll-repository";
import { calculateEmployeePayroll } from "@/features/payroll/engine/calculator";

const mockTenantContext = {
  userId: "approver-1",
  organizationId: "org-1",
  role: "admin",
  email: "approver@example.com",
};

vi.mock("@/features/auth/tenant-context", () => ({
  resolveTenantCaller: vi.fn(async () => ({ context: mockTenantContext })),
  verifyTargetEmployeeInOrg: vi.fn(async () => ({ allowed: true })),
}));

const mockAdminDb: any = { from: vi.fn(), rpc: vi.fn() };
vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => mockAdminDb,
  // Used by the notification helpers; every query resolves to an empty result.
  supabaseAdmin: {
    from: () => {
      const chain: any = new Proxy(
        {},
        {
          get: (_target, prop) =>
            prop === "then"
              ? (resolve: (value: unknown) => void) => resolve({ data: null, error: null })
              : () => chain,
        }
      );
      return chain;
    },
  },
}));

vi.mock("@/features/payroll/server/dev-demo-store", () => ({
  isLocalDevDemoPayrollAllowed: () => false,
}));

describe("Payroll Release Blockers (H9, M11, H4, H6, H8)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("H9: retries employee select without exit_date while preserving employment_category, office days, and designation", async () => {
    const db: any = {
      from: (table: string) => {
        if (table === "employees") {
          return {
            select: (cols: string) => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => {
                    if (cols.includes("exit_date")) {
                      return {
                        data: null,
                        error: { message: 'column employees.exit_date does not exist' },
                      };
                    }
                    return {
                      data: {
                        id: "emp-1",
                        full_name: "Riya",
                        email: "riya@example.com",
                        joined_on: "2026-01-01",
                        status: "active",
                        timezone: "Asia/Kolkata",
                        expected_office_days: [1, 2, 3, 4, 5, 6],
                        employment_category: "intern",
                        job_titles: { title_name: "Tech Intern" },
                      },
                      error: null,
                    };
                  },
                }),
              }),
            }),
          };
        }
        if (table === "payroll_profiles") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({
                        data: { id: "prof-1", employee_id: "emp-1", monthly_salary: 5000 },
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "payroll_settings" || table === "onboarding_profiles") {
          return {
            select: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                gte: () => ({
                  lte: async () => ({ data: [], error: null }),
                }),
                lte: () => ({
                  gte: async () => ({ data: [], error: null }),
                }),
              }),
              lte: () => ({
                gte: async () => ({ data: [], error: null }),
              }),
              gte: () => ({
                lte: async () => ({ data: [], error: null }),
              }),
            }),
          }),
        };
      },
    };

    const loaded = await loadEmployeePayrollInput({
      db,
      organizationId: "org-1",
      employeeId: "emp-1",
      monthKey: "2026-11",
    });

    expect(loaded.input.employee.employment_category).toBe("intern");
    expect(loaded.input.employee.designation).toBe("Tech Intern");
    expect(loaded.input.employee.expected_office_days).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("H9: buildPayrollMonthOverview applies inactive filter even when employeesOverride is provided", async () => {
    const db: any = {
      from: (table: string) => {
        if (table === "payroll_runs") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  order: async () => ({ data: [], error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "payroll_settings") {
          return {
            select: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
            }),
          };
        }
        if (table === "employees") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: "emp-active",
                      full_name: "Active User",
                      email: "active@example.com",
                      joined_on: "2026-01-01",
                      status: "active",
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "payroll_profiles") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({
                        data: { id: "prof-1", employee_id: "emp-active", monthly_salary: 20000 },
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "onboarding_profiles") {
          return {
            select: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                gte: () => ({ lte: async () => ({ data: [], error: null }) }),
                lte: () => ({ gte: async () => ({ data: [], error: null }) }),
              }),
              lte: () => ({ gte: async () => ({ data: [], error: null }) }),
              gte: () => ({ lte: async () => ({ data: [], error: null }) }),
            }),
          }),
        };
      },
    };

    const overview = await buildPayrollMonthOverview({
      db,
      organizationId: "org-1",
      monthKey: "2026-11",
      employeesOverride: [
        {
          employeeId: "emp-active",
          fullName: "Active User",
          email: "active@example.com",
          department: "Engineering",
          designation: "Engineer",
          joinedOn: "2026-01-01",
          status: "active",
          profile: {
            id: "prof-1",
            monthlySalary: 20000,
            paymentMethod: "upi",
            upiId: "",
            upiIdMasked: "",
            bankName: "",
            accountHolder: "Active User",
            maskedAccount: "",
            ifsc: "",
            updatedAt: "",
          },
        },
        {
          employeeId: "emp-inactive",
          fullName: "Old Inactive",
          email: "old@example.com",
          department: "Engineering",
          designation: "Engineer",
          joinedOn: "2025-01-01",
          exitDate: "2026-09-01",
          status: "inactive",
          profile: {
            id: "prof-2",
            monthlySalary: 20000,
            paymentMethod: "upi",
            upiId: "",
            upiIdMasked: "",
            bankName: "",
            accountHolder: "Old Inactive",
            maskedAccount: "",
            ifsc: "",
            updatedAt: "",
          },
        },
      ],
    });

    expect(overview.rows.map((r) => r.employeeId)).toEqual(["emp-active"]);
  });

  it("M11: rejects mismatched webhook event header, does not commit event_id on transient failure, and routes late SETTLED to RECONCILIATION_REQUIRED", async () => {
    process.env.PAYROLL_WEBHOOK_SECRET = "test-secret";
    const { POST } = await import("@/app/api/payroll/payouts/reconcile/route");

    const ts = String(Math.floor(Date.now() / 1000));
    const payload = JSON.stringify({
      organizationId: "org-1",
      runId: "run-1",
      eventId: "evt-signed-1",
      providerStatus: "SETTLED",
      paymentReference: "UTR777777",
      settledAmount: 20000,
    });
    const sig = createHmac("sha256", "test-secret").update(`${ts}.${payload}`).digest("hex");

    // 1. Mismatched unsigned header -> 400 EVENT_ID_MISMATCH
    const mismatchReq = new NextRequest("http://localhost:3000/api/payroll/payouts/reconcile", {
      method: "POST",
      body: payload,
      headers: {
        "x-payroll-webhook-signature": sig,
        "x-payroll-webhook-timestamp": ts,
        "x-payroll-webhook-event-id": "evt-spoofed",
      },
    });
    const mismatchRes = await POST(mismatchReq);
    expect(mismatchRes.status).toBe(400);
    expect((await mismatchRes.json()).code).toBe("EVENT_ID_MISMATCH");

    // Remove unused duplicate mock block and test late SETTLED directly via reconcilePayrollPayout
    let lateSelIdx = 0;
    const lateRes = await reconcilePayrollPayout({
      db: {
        from: (table: string) => {
          if (table === "payroll_audit_logs") {
            return { insert: async () => ({ error: null }) };
          }
          return {
            select: () => {
              lateSelIdx += 1;
              if (lateSelIdx === 1 || lateSelIdx === 4) {
                return {
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({
                        data: {
                          id: "run-late",
                          organization_id: "org-1",
                          employee_id: "emp-2",
                          payroll_month: "2026-11",
                          run_version: 1,
                          status: "FAILED",
                          net_pay: 20000,
                        },
                        error: null,
                      }),
                    }),
                  }),
                };
              }
              if (lateSelIdx === 2) {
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
            update: (patch: any) => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    select: () => ({
                      single: async () => ({
                        data: {
                          id: "run-late",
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
            }),
          };
        },
      },
      organizationId: "org-1",
      runId: "run-late",
      actorId: null,
      providerStatus: "SETTLED",
      paymentReference: "UTR777777",
      settledAmount: 20000,
    });
    expect(lateRes.ok).toBe(true);
    if (lateRes.ok) {
      expect(lateRes.run.status).toBe("RECONCILIATION_REQUIRED");
    }

    // Transient failure on POST /api/payroll/payouts/reconcile does NOT commit event_id
    let eventCommitted = false;
    mockAdminDb.from = (table: string) => {
      if (table === "payout_webhook_events") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: eventCommitted ? { id: "evt-row" } : null,
                  error: null,
                }),
              }),
            }),
          }),
          insert: async () => {
            eventCommitted = true;
            return { error: null };
          },
        };
      }
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: null,
                error: null,
              }),
            }),
          }),
        }),
      };
    };

    const failedAttemptReq = new NextRequest(
      "http://localhost:3000/api/payroll/payouts/reconcile",
      {
        method: "POST",
        body: payload,
        headers: {
          "x-payroll-webhook-signature": sig,
          "x-payroll-webhook-timestamp": ts,
          "x-payroll-webhook-event-id": "evt-signed-1",
        },
      }
    );
    const failedAttemptRes = await POST(failedAttemptReq);
    expect(failedAttemptRes.status).toBe(404);
    expect(eventCommitted).toBe(false);
  });

  it("H4 & H6: enforces maker-checker on created_by/approved_by and rejects batch approve without an existing matching draft", async () => {
    const makerDb: any = {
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
                  status: "APPROVED",
                  created_by: "creator-1",
                  approved_by: "approver-1",
                  net_pay: 20000,
                },
                error: null,
              }),
            }),
          }),
        }),
      }),
    };

    const initByApprover = await initiatePayrollPayout({
      db: makerDb,
      organizationId: "org-1",
      runId: "run-1",
      actorId: "approver-1",
    });
    expect(initByApprover.ok).toBe(false);
    if (!initByApprover.ok) expect(initByApprover.code).toBe("SELF_PAYOUT_FORBIDDEN");

    const recByCreator = await reconcilePayrollPayout({
      db: makerDb,
      organizationId: "org-1",
      runId: "run-1",
      actorId: "creator-1",
      callerRole: "admin",
      providerStatus: "SETTLED",
      paymentReference: "UTR123456",
      settledAmount: 20000,
    });
    expect(recByCreator.ok).toBe(false);
    if (!recByCreator.ok) expect(recByCreator.code).toBe("SELF_VERIFICATION_FORBIDDEN");

    // H6: batch approve rejects missing draft with DRAFT_REQUIRED
    const { POST } = await import("@/app/api/payroll/runs/route");
    mockAdminDb.from = (table: string) => {
      if (table === "employees") {
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({
                data: [
                  {
                    id: "emp-2",
                    full_name: "Emp Two",
                    email: "emp2@example.com",
                    joined_on: "2026-01-01",
                    status: "active",
                  },
                ],
                error: null,
              }),
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "emp-2",
                    full_name: "Emp Two",
                    email: "emp2@example.com",
                    joined_on: "2026-01-01",
                    status: "active",
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === "payroll_runs") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () => ({
                      maybeSingle: async () => ({ data: null, error: null }),
                    }),
                  }),
                }),
              }),
              order: () => ({
                order: async () => ({ data: [], error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "payroll_settings") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        };
      }
      if (table === "payroll_profiles") {
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({
                data: [{ id: "p-1", employee_id: "emp-2", monthly_salary: 20000 }],
                error: null,
              }),
              eq: () => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({
                      data: { id: "p-1", employee_id: "emp-2", monthly_salary: 20000 },
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "onboarding_profiles") {
        return {
          select: () => ({
            in: async () => ({ data: [], error: null }),
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              gte: () => ({ lte: async () => ({ data: [], error: null }) }),
              lte: () => ({ gte: async () => ({ data: [], error: null }) }),
            }),
            lte: () => ({ gte: async () => ({ data: [], error: null }) }),
            gte: () => ({ lte: async () => ({ data: [], error: null }) }),
            in: () => ({ order: async () => ({ data: [], error: null }) }),
          }),
        }),
      };
    };

    const batchReq = new NextRequest("http://localhost:3000/api/payroll/runs", {
      method: "POST",
      body: JSON.stringify({
        action: "approve",
        batch: true,
        monthKey: "2026-11",
        employeeIds: ["emp-2"],
      }),
    });
    const batchRes = await POST(batchReq);
    const batchJson = await batchRes.json();
    expect(batchJson.approvedCount).toBe(0);
    expect(batchJson.skipped[0].code).toBe("DRAFT_REQUIRED");
  });

  it("H8: computePostPaymentRevisionDelta does not double-count earlier PAID versions and createPayrollRevision blocks RECONCILIATION_REQUIRED", async () => {
    const delta = computePostPaymentRevisionDelta({
      revisedNetPay: 36500,
      priorPaidRuns: [
        { version: 1, net_pay: 32900, status: "PAID" },
        { version: 2, net_pay: 35000, status: "PAID" },
      ],
    });
    expect(delta.priorPaidAmount).toBe(35000);
    expect(delta.payableDelta).toBe(1500);
    expect(delta.priorPaidVersion).toBe(2);

    const reconDb: any = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({
                      data: { id: "run-1", status: "RECONCILIATION_REQUIRED", run_version: 1 },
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
    const calc = calculateEmployeePayroll({
      monthKey: "2026-11",
      asOfDate: "2026-12-01",
      employee: { id: "emp-1", full_name: "Emp", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-1", employee_id: "emp-1", monthly_salary: 20000 },
      attendanceDays: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
    });
    const revRes = await createPayrollRevision({
      db: reconDb,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: calc,
      inputFingerprint: "fp-1",
      revisionReason: "Retry revision",
    });
    expect(revRes.ok).toBe(false);
    if (!revRes.ok) expect(revRes.code).toBe("RECONCILIATION_REQUIRED_LOCKED");
  });
});
