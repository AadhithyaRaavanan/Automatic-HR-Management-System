import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  operations: [] as Array<{ table: string; op: string }>,
  finalizedRuns: [] as any[],
}));

vi.mock("@/lib/supabase/admin-config", () => ({
  getSupabaseAdminConfigError: () => null,
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({
    from: (table: string) => {
      const chain: any = {
        select: () => {
          state.operations.push({ table, op: "select" });
          return chain;
        },
        update: () => {
          state.operations.push({ table, op: "update" });
          return chain;
        },
        delete: () => {
          state.operations.push({ table, op: "delete" });
          return chain;
        },
        insert: () => {
          state.operations.push({ table, op: "insert" });
          return Promise.resolve({ data: null, error: null });
        },
        eq: () => chain,
        in: () => chain,
        ilike: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === "employees") {
            return {
              data: {
                id: "11111111-1111-4111-8111-111111111111",
                organization_id: "org-1",
                full_name: "Test Employee",
                email: "test@zenxea.com",
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        then: (resolve: any) => {
          if (table === "payroll_runs" && state.operations.at(-1)?.op === "select") {
            return Promise.resolve({ data: state.finalizedRuns, error: null }).then(resolve);
          }
          return Promise.resolve({ data: null, error: null }).then(resolve);
        },
      };
      return chain;
    },
    auth: {
      admin: {
        deleteUser: vi.fn().mockResolvedValue({ error: null }),
      },
    },
  }),
}));

import { permanentlyDeleteEmployee } from "@/features/admin/delete-employee";

describe("permanentlyDeleteEmployee payroll_audit_logs safety", () => {
  beforeEach(() => {
    state.operations = [];
    state.finalizedRuns = [];
  });

  const adminContext: any = {
    userId: "admin-1",
    organizationId: "org-1",
    role: "admin",
  };

  it("cleans up payroll_profiles and draft payroll_runs without ever mutating or deleting payroll_audit_logs", async () => {
    const res = await permanentlyDeleteEmployee(
      adminContext,
      "11111111-1111-4111-8111-111111111111"
    );
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);

    expect(state.operations.some((o) => o.table === "payroll_audit_logs")).toBe(false);
    expect(
      state.operations.some((o) => o.table === "payroll_profiles" && o.op === "delete")
    ).toBe(true);
    expect(
      state.operations.some((o) => o.table === "payroll_runs" && o.op === "delete")
    ).toBe(true);
    expect(
      state.operations.some((o) => o.table === "employees" && o.op === "delete")
    ).toBe(true);
  });

  it("returns 409 Conflict when the employee has a finalized payroll snapshot", async () => {
    state.finalizedRuns = [
      { id: "run-paid-1", payroll_month: "2026-11", status: "PAID" },
    ];
    const res = await permanentlyDeleteEmployee(
      adminContext,
      "11111111-1111-4111-8111-111111111111"
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe(409);
    expect(res.error).toContain("finalized payroll snapshot");
    expect(
      state.operations.some((o) => o.table === "employees" && o.op === "delete")
    ).toBe(false);
  });
});
