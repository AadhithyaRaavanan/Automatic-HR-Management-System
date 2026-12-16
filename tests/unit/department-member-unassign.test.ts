import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const mockRevalidatePath = vi.fn();
vi.mock("next/cache", () => ({
  revalidatePath: (...args: any[]) => mockRevalidatePath(...args),
}));

const mockVerifyAdminRouteCaller = vi.fn();
vi.mock("@/features/auth/admin-guard", () => ({
  verifyAdminRouteCaller: (...args: any[]) => mockVerifyAdminRouteCaller(...args),
}));

vi.mock("@/features/auth/tenant-context", () => ({
  verifyTargetEmployeeInOrg: vi.fn(async () => ({ allowed: true })),
}));

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: vi.fn(),
}));

const mockGetSupabaseAdminConfigError = vi.fn();
const mockGetAdminClient = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => mockGetAdminClient(),
  getSupabaseAdminConfigError: () => mockGetSupabaseAdminConfigError(),
  supabaseAdmin: {},
}));

vi.mock("@/lib/supabase/admin-config", () => ({
  getSupabaseAdminConfigError: () => mockGetSupabaseAdminConfigError(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: async () => ({
        data: { user: { id: "admin-1", email: "admin@zenxea.com", app_metadata: { role: "admin" } } },
        error: null,
      }),
    },
  })),
}));

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => true,
}));

vi.mock("@/features/notifications/notify", () => ({
  notify: vi.fn(),
}));

import { POST as updateUserGovernance } from "@/app/api/admin/users/update/route";
import { PATCH as patchEmployee } from "@/app/api/employees/[id]/route";
import {
  GET as getDepartments,
  DELETE as deleteDepartment,
} from "@/app/api/admin/departments/route";
import { DELETE as removeDepartmentMember } from "@/app/api/admin/departments/members/route";

interface MockDbState {
  departments: Array<Record<string, any>>;
  employees: Array<Record<string, any>>;
  organization_members: Array<Record<string, any>>;
  job_titles: Array<Record<string, any>>;
  onboarding_profiles: Array<Record<string, any>>;
}

function createStatefulMockDb(
  initial: MockDbState,
  options?: {
    missingColumns?: Record<string, string[]>;
    failUpdateOnTable?: { table: string; error: { code: string; message: string } };
  }
) {
  const state: MockDbState = {
    departments: initial.departments.map((r) => ({ ...r })),
    employees: initial.employees.map((r) => ({ ...r })),
    organization_members: initial.organization_members.map((r) => ({ ...r })),
    job_titles: initial.job_titles.map((r) => ({ ...r })),
    onboarding_profiles: initial.onboarding_profiles.map((r) => ({ ...r })),
  };

  function getRows(table: string): Array<Record<string, any>> {
    return ((state as any)[table] ||= []);
  }

  function applyFilters(rows: Array<Record<string, any>>, filters: Array<[string, any, string?]>) {
    return rows.filter((row) =>
      filters.every(([col, val, mode]) => {
        if (mode === "ilike" && typeof val === "string" && val.endsWith("%")) {
          const prefix = val.slice(0, -1).toLowerCase();
          return String(row[col] ?? "").toLowerCase().startsWith(prefix);
        }
        return row[col] === val;
      })
    );
  }

  const from = vi.fn((table: string) => {
    const makeChain = (op: string, payload?: any, selectOpts?: any) => {
      const filters: Array<[string, any, string?]> = [];
      const chain: any = {
        select: vi.fn((_cols?: string, opts?: any) => makeChain("select", undefined, opts)),
        update: vi.fn((upd: any) => makeChain("update", upd)),
        delete: vi.fn(() => makeChain("delete")),
        insert: vi.fn(async (ins: any) => {
          const rows = getRows(table);
          const arr = Array.isArray(ins) ? ins : [ins];
          rows.push(...arr);
          return { data: arr, error: null };
        }),
        order: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        ilike: vi.fn((col: string, val: string) => {
          filters.push([col, val, "ilike"]);
          return chain;
        }),
        eq: vi.fn((col: string, val: any) => {
          filters.push([col, val]);
          return chain;
        }),
        maybeSingle: vi.fn(async () => {
          const matches = applyFilters(getRows(table), filters);
          return { data: matches[0] ?? null, error: null };
        }),
        single: vi.fn(async () => {
          const matches = applyFilters(getRows(table), filters);
          return { data: matches[0] ?? null, error: null };
        }),
        then: (resolve: any) => {
          const rows = getRows(table);
          const matched = applyFilters(rows, filters);

          if (op === "select") {
            if (selectOpts?.head) {
              return resolve({ data: null, count: matched.length, error: null });
            }
            return resolve({ data: matched.map((r) => ({ ...r })), error: null });
          }

          if (op === "update" && payload) {
            if (options?.failUpdateOnTable?.table === table) {
              return resolve({ data: null, error: options.failUpdateOnTable.error });
            }
            const disallowed = options?.missingColumns?.[table] || [];
            for (const col of Object.keys(payload)) {
              if (disallowed.includes(col)) {
                return resolve({
                  data: null,
                  error: {
                    code: "PGRST204",
                    message: `Could not find the '${col}' column of '${table}' in the schema cache`,
                  },
                });
              }
            }
            for (const row of matched) {
              Object.assign(row, payload);
            }
            return resolve({ data: matched, error: null });
          }

          if (op === "delete") {
            (state as any)[table] = rows.filter((row) => !matched.includes(row));
            return resolve({ data: matched, error: null });
          }

          return resolve({ data: null, error: null });
        },
      };
      return chain;
    };

    return makeChain("init");
  });

  const auth = {
    getUser: vi.fn(async () => ({
      data: { user: { id: "admin-1", email: "admin@zenxea.com", app_metadata: { role: "admin" } } },
      error: null,
    })),
  };

  return { client: { from, auth }, state };
}

describe("Department member unassignment, count recomputation & deletion unblocking", () => {
  const adminContext = {
    userId: "admin-1",
    organizationId: "org-1",
    role: "admin",
    aal: "aal2",
    email: "admin@zenxea.com",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSupabaseAdminConfigError.mockReturnValue(null);
    mockVerifyAdminRouteCaller.mockResolvedValue({ context: adminContext });
  });

  it("persists departmentId: null in /api/admin/users/update even when optional columns are missing from schema cache, and clears department head", async () => {
    const { client, state } = createStatefulMockDb(
      {
        departments: [
          {
            id: "dept-qa",
            name: "Quality Assurance",
            code: "QA",
            organization_id: "org-1",
            parent_department_id: null,
            department_head_id: "emp-1",
          },
        ],
        employees: [
          {
            id: "emp-1",
            full_name: "Priya Sharma",
            email: "priya@zenxea.com",
            organization_id: "org-1",
            department_id: "dept-qa",
            status: "active",
          },
        ],
        organization_members: [
          {
            user_id: "emp-1",
            organization_id: "org-1",
            department_id: "dept-qa",
            role: "employee",
            status: "active",
          },
        ],
        job_titles: [],
        onboarding_profiles: [],
      },
      {
        missingColumns: {
          employees: ["updated_at"],
          organization_members: ["updated_at", "shift_start_time", "shift_end_time"],
          departments: ["updated_at"],
        },
      }
    );
    mockGetAdminClient.mockReturnValue(client);

    const req = new NextRequest("http://localhost:3000/api/admin/users/update", {
      method: "POST",
      body: JSON.stringify({
        userId: "emp-1",
        departmentId: null,
        shiftStartTime: "09:00",
        shiftEndTime: "18:00",
      }),
    });

    const res = await updateUserGovernance(req);
    expect(res.status).toBe(200);
    expect(state.employees[0].department_id).toBeNull();
    expect(state.organization_members[0].department_id).toBeNull();
    expect(state.departments[0].department_head_id).toBeNull();
  });

  it("never silently swallows real DB update failures even in demo mode", async () => {
    const { client, state } = createStatefulMockDb(
      {
        departments: [
          {
            id: "dept-qa",
            name: "Quality Assurance",
            code: "QA",
            organization_id: "org-1",
            department_head_id: null,
          },
        ],
        employees: [
          {
            id: "emp-1",
            full_name: "Priya Sharma",
            email: "priya@zenxea.com",
            organization_id: "org-1",
            department_id: "dept-qa",
            status: "active",
          },
        ],
        organization_members: [],
        job_titles: [],
        onboarding_profiles: [],
      },
      {
        failUpdateOnTable: {
          table: "employees",
          error: { code: "42501", message: "permission denied for table employees" },
        },
      }
    );
    mockGetAdminClient.mockReturnValue(client);

    const req = new NextRequest("http://localhost:3000/api/admin/users/update", {
      method: "POST",
      body: JSON.stringify({
        userId: "emp-1",
        departmentId: null,
      }),
    });

    const res = await updateUserGovernance(req);
    const json = await res.json();
    expect(res.status).toBe(500);
    expect(json.error).toContain("permission denied");
    expect(state.employees[0].department_id).toBe("dept-qa");
  });

  it("syncs organization_members and clears stale department_head_id when unassigning via PATCH /api/employees/[id]", async () => {
    const { client, state } = createStatefulMockDb({
      departments: [
        {
          id: "dept-qa",
          name: "Quality Assurance",
          code: "QA",
          organization_id: "org-1",
          department_head_id: "emp-1",
        },
      ],
      employees: [
        {
          id: "emp-1",
          full_name: "Priya Sharma",
          email: "priya@zenxea.com",
          organization_id: "org-1",
          department_id: "dept-qa",
          status: "active",
        },
      ],
      organization_members: [
        {
          user_id: "emp-1",
          organization_id: "org-1",
          department_id: "dept-qa",
          role: "employee",
          status: "active",
        },
      ],
      job_titles: [],
      onboarding_profiles: [{ user_id: "emp-1", education_details: {} }],
    });
    mockGetAdminClient.mockReturnValue(client);

    const req = new NextRequest("http://localhost:3000/api/employees/emp-1", {
      method: "PATCH",
      body: JSON.stringify({ department_id: "" }),
    });
    const res = await patchEmployee(req, { params: { id: "emp-1" } });
    expect(res.status).toBe(200);
    expect(state.employees[0].department_id).toBeNull();
    expect(state.organization_members[0].department_id).toBeNull();
    expect(state.departments[0].department_head_id).toBeNull();
  });

  it("recomputes memberCount from 1 to 0 (org-scoped) after removing a member and unblocks DELETE /api/admin/departments", async () => {
    const { client, state } = createStatefulMockDb({
      departments: [
        {
          id: "dept-qa",
          name: "Quality Assurance",
          code: "QA",
          organization_id: "org-1",
          parent_department_id: null,
          department_head_id: "emp-1",
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
      employees: [
        {
          id: "emp-1",
          full_name: "Priya Sharma",
          email: "priya@zenxea.com",
          organization_id: "org-1",
          department_id: "dept-qa",
          status: "active",
        },
        {
          // Employee in another org sharing same department id shouldn't leak into org-1 count
          id: "emp-other-org",
          full_name: "Other Org User",
          email: "other@example.com",
          organization_id: "org-2",
          department_id: "dept-qa",
          status: "active",
        },
      ],
      organization_members: [
        {
          user_id: "admin-1",
          organization_id: "org-1",
          department_id: null,
          role: "admin",
          status: "active",
        },
        {
          user_id: "emp-1",
          organization_id: "org-1",
          department_id: "dept-qa",
          role: "employee",
          status: "active",
        },
      ],
      job_titles: [],
      onboarding_profiles: [],
    });
    const rpc = vi.fn(async (fnName: string, args: Record<string, any>) => {
      if (fnName === "admin_delete_department") {
        const idx = state.departments.findIndex(
          (d) => d.id === args?.p_department_id && d.organization_id === adminContext.organizationId
        );
        if (idx >= 0) {
          state.departments.splice(idx, 1);
          return { data: { deleted: true }, error: null };
        }
        return { data: null, error: { code: "02000", message: "Department not found" } };
      }
      return { data: null, error: null };
    });
    mockVerifyAdminRouteCaller.mockResolvedValue({
      context: adminContext,
      supabase: { rpc },
    });
    mockGetAdminClient.mockReturnValue(client);

    // 1. Before removal: GET shows 1 member (org-2 excluded)
    const initialGetRes = await getDepartments(
      new NextRequest("http://localhost:3000/api/admin/departments", { method: "GET" })
    );
    const initialGetJson = await initialGetRes.json();
    expect(initialGetRes.status).toBe(200);
    expect(initialGetJson.departments[0].memberCount).toBe(1);
    expect(initialGetJson.departments[0].members).toHaveLength(1);

    // 2. Unassign member via DELETE /api/admin/departments/members
    const removeRes = await removeDepartmentMember(
      new NextRequest(
        "http://localhost:3000/api/admin/departments/members?departmentId=dept-qa&employeeId=emp-1",
        { method: "DELETE" }
      )
    );
    const removeJson = await removeRes.json();
    expect(removeRes.status).toBe(200);
    expect(removeJson.memberCount).toBe(0);
    expect(removeJson.members).toEqual([]);
    expect(state.employees[0].department_id).toBeNull();
    expect(state.organization_members[1].department_id).toBeNull();
    expect(state.departments[0].department_head_id).toBeNull();

    // 3. Reload: GET reports 0 members and null headId
    const reloadedGetRes = await getDepartments(
      new NextRequest("http://localhost:3000/api/admin/departments", { method: "GET" })
    );
    const reloadedGetJson = await reloadedGetRes.json();
    expect(reloadedGetRes.status).toBe(200);
    expect(reloadedGetJson.departments[0].memberCount).toBe(0);
    expect(reloadedGetJson.departments[0].members).toEqual([]);
    expect(reloadedGetJson.departments[0].headId).toBeNull();

    // 4. Deleting the now-empty department succeeds
    const deleteRes = await deleteDepartment(
      new NextRequest("http://localhost:3000/api/admin/departments?id=dept-qa", {
        method: "DELETE",
      })
    );
    const deleteJson = await deleteRes.json();
    expect(deleteRes.status).toBe(200);
    expect(deleteJson).toEqual({ success: true, deletedId: "dept-qa" });
    expect(rpc).toHaveBeenCalledWith("admin_delete_department", { p_department_id: "dept-qa" });
    expect(state.departments).toHaveLength(0);
  });
});
