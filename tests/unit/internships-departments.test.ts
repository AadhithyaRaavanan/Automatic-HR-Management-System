import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const {
  mockRequireApprovedUser,
  mockAdminFrom,
  mockResolveUserOrganizationId,
} = vi.hoisted(() => ({
  mockRequireApprovedUser: vi.fn(),
  mockAdminFrom: vi.fn(),
  mockResolveUserOrganizationId: vi.fn(),
}));

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: (...args: any[]) => mockRequireApprovedUser(...args),
}));

vi.mock("@/features/auth/admin-guard", () => ({
  verifyAdminRouteCaller: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({
    from: (...args: any[]) => mockAdminFrom(...args),
  }),
  supabaseAdmin: {
    from: (...args: any[]) => mockAdminFrom(...args),
  },
}));

vi.mock("@/features/ems/teams-store", () => ({
  resolveUserOrganizationId: (...args: any[]) => mockResolveUserOrganizationId(...args),
}));

import { GET } from "@/app/api/ems/internships/route";
import {
  buildInternshipDepartmentOptions,
  filterInternshipRecords,
} from "@/features/ems/internships-filters";
import {
  ensureMissingDepartments,
  parseCliArgs,
} from "../../scripts/add-missing-departments.mjs";

const ORG_ID = "11111111-2222-3333-4444-555555555555";

function createFakeSupabaseForDepartments(options: {
  orgExists?: boolean;
  initialDepartments?: Array<{ id: string; name: string; code?: string }>;
  missingOptionalColumns?: boolean;
} = {}) {
  const depts = [...(options.initialDepartments || [])];
  let seq = 1;

  return {
    depts,
    client: {
      from: (table: string) => {
        const state: any = {
          filters: {},
          action: "select",
          payload: null,
        };

        const run = async (mode: "single" | "maybeSingle" | "list") => {
          if (table === "organizations") {
            const found =
              options.orgExists !== false && state.filters.id === ORG_ID
                ? { id: ORG_ID, name: "Zen Xea Technologies" }
                : null;
            return { data: found, error: null };
          }

          if (table === "departments") {
            if (state.action === "insert") {
              if (
                options.missingOptionalColumns &&
                ("parent_department_id" in state.payload || "department_head_id" in state.payload)
              ) {
                const missingCol =
                  "parent_department_id" in state.payload
                    ? "parent_department_id"
                    : "department_head_id";
                return {
                  data: null,
                  error: {
                    code: "PGRST204",
                    message: `Could not find the '${missingCol}' column of 'departments' in the schema cache`,
                  },
                };
              }
              const duplicate = depts.find(
                (d) =>
                  d.organization_id === state.payload.organization_id &&
                  d.code &&
                  state.payload.code &&
                  d.code.toUpperCase() === state.payload.code.toUpperCase()
              );
              if (duplicate) {
                return {
                  data: null,
                  error: { code: "23505", message: "duplicate key value violates unique constraint" },
                };
              }
              const row = { id: `dept-${seq++}`, ...state.payload };
              depts.push(row);
              return { data: row, error: null };
            }

            const matched = depts.filter((d) =>
              Object.entries(state.filters).every(([k, v]) => d[k] === v)
            );
            return mode === "list"
              ? { data: matched, error: null }
              : { data: matched[0] ?? null, error: null };
          }

          return { data: null, error: null };
        };

        const chain: any = {
          select: () => chain,
          eq: (col: string, val: any) => {
            state.filters[col] = val;
            return chain;
          },
          insert: (payload: any) => {
            state.action = "insert";
            state.payload = payload;
            return chain;
          },
          single: () => run("single"),
          maybeSingle: () => run("maybeSingle"),
          then: (resolve: any, reject: any) => run("list").then(resolve, reject),
        };
        return chain;
      },
    },
  };
}

describe("Missing organization departments script & internships filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "admin-1" },
      role: "admin",
      userId: "admin-1",
    });
    mockResolveUserOrganizationId.mockResolvedValue(ORG_ID);
  });

  it("requires explicit valid organization_id and parses CLI flags safely", async () => {
    const parsed = parseCliArgs(["--org-id", ORG_ID, "--dry-run", "--departments", "Engineering:ENG,Sales:SALES"]);
    expect(parsed.organizationId).toBe(ORG_ID);
    expect(parsed.dryRun).toBe(true);
    expect(parsed.departments).toEqual([
      { name: "Engineering", code: "ENG" },
      { name: "Sales", code: "SALES" },
    ]);

    const fake = createFakeSupabaseForDepartments({ orgExists: true });
    await expect(
      ensureMissingDepartments(fake.client, { organizationId: "not-a-uuid" })
    ).rejects.toThrow(/Invalid or missing organization_id/i);
  });

  it("idempotently inserts only missing departments without duplicating names or codes and handles missing optional columns", async () => {
    const fake = createFakeSupabaseForDepartments({
      orgExists: true,
      missingOptionalColumns: true,
      initialDepartments: [
        { id: "d1", organization_id: ORG_ID, name: "Human Resources", code: "HR" } as any,
        { id: "d2", organization_id: ORG_ID, name: "Management", code: "ZENXEA-MANAGE" } as any,
        { id: "d3", organization_id: ORG_ID, name: "Marketing", code: "ZENXEA-DM" } as any,
      ],
    });

    const result = await ensureMissingDepartments(fake.client, {
      organizationId: ORG_ID,
      departments: [
        { name: "Human Resources", code: "HR" },
        { name: "management", code: "MGMT" },
        { name: "Marketing Ops", code: "ZENXEA-DM" },
        { name: "Tech", code: "ZENXEA-TECH" },
        { name: "Quality Assurance", code: "QA" },
      ],
    });

    expect(result.inserted).toHaveLength(2);
    expect(result.inserted.map((d: any) => d.name)).toEqual(["Tech", "Quality Assurance"]);
    expect(result.skipped).toEqual([
      { name: "Human Resources", code: "HR", reason: "name already exists" },
      { name: "management", code: "MGMT", reason: "name already exists" },
      { name: "Marketing Ops", code: "ZENXEA-DM", reason: "code already exists" },
    ]);

    // Running a second time inserts nothing
    const secondRun = await ensureMissingDepartments(fake.client, {
      organizationId: ORG_ID,
      departments: [
        { name: "Tech", code: "ZENXEA-TECH" },
        { name: "Quality Assurance", code: "QA" },
      ],
    });
    expect(secondRun.inserted).toHaveLength(0);
    expect(secondRun.skipped).toHaveLength(2);
  });

  it("returns all active organization departments from /api/ems/internships and populates filter options cleanly", async () => {
    const orgDepts = [
      { id: "d0", name: "Zen Xea Root", code: "ROOT" },
      { id: "d1", name: "Human Resources", code: "HR" },
      { id: "d2", name: "Management", code: "ZENXEA-MANAGE" },
      { id: "d3", name: "Marketing", code: "ZENXEA-DM" },
      { id: "d4", name: "Quality Assurance", code: "QA" },
      { id: "d5", name: "Sales", code: "ZENXEA-SALES" },
      { id: "d6", name: "Tech", code: "ZENXEA-TECH" },
    ];

    const tableInternships = [
      {
        id: "int-1",
        employee_id: "e1",
        status: "Active",
        employee: {
          id: "e1",
          full_name: "K Keerthana",
          email: "keerthana@zenxea.com",
          department_id: "d1",
          departments: { name: "Human Resources" },
        },
        mentor: null,
      },
      {
        id: "int-2",
        employee_id: "e2",
        status: "Active",
        employee: {
          id: "e2",
          full_name: "Sanjay Kumar",
          email: "sanjay@zenxea.com",
          department_id: "d3",
          departments: { name: "Marketing" },
        },
        mentor: { id: "m1", full_name: "Lead" },
      },
    ];

    mockAdminFrom.mockImplementation((table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        ilike: () => chain,
        in: () => chain,
        order: () => {
          if (table === "departments") {
            return Promise.resolve({ data: orgDepts, error: null });
          }
          if (table === "internships") {
            return Promise.resolve({ data: tableInternships, error: null });
          }
          return Promise.resolve({ data: [], error: null });
        },
        then: (resolve: any, reject: any) => {
          if (table === "departments") {
            return Promise.resolve({ data: orgDepts, error: null }).then(resolve, reject);
          }
          if (table === "job_titles" || table === "employees") {
            return Promise.resolve({ data: [], error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };
      return chain;
    });

    const res = await GET(new NextRequest("http://localhost:3000/api/ems/internships"));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.internships).toHaveLength(2);
    expect(json.departments.map((d: any) => d.name)).toEqual([
      "Human Resources",
      "Management",
      "Marketing",
      "Quality Assurance",
      "Sales",
      "Tech",
    ]);

    const options = buildInternshipDepartmentOptions(json.departments, json.internships);
    expect(options).toEqual([
      "Human Resources",
      "Management",
      "Marketing",
      "Quality Assurance",
      "Sales",
      "Tech",
    ]);

    expect(
      filterInternshipRecords(json.internships, {
        search: "",
        selectedDept: "Marketing",
        mentorFilter: "all",
      }).map((i) => i.employee.full_name)
    ).toEqual(["Sanjay Kumar"]);

    expect(
      filterInternshipRecords(json.internships, {
        search: "",
        selectedDept: "Tech",
        mentorFilter: "all",
      })
    ).toHaveLength(0);
  });
});
