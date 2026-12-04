import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";

const { mockRequireApprovedUser, mockGetAdminClient } = vi.hoisted(() => ({
  mockRequireApprovedUser: vi.fn(),
  mockGetAdminClient: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@/features/auth/require-approved-user", () => ({
  requireApprovedUser: (...args: any[]) => mockRequireApprovedUser(...args),
}));

vi.mock("@/features/notifications/notify", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

let mockAdminDb: any = {};
vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => mockGetAdminClient(),
  supabaseAdmin: new Proxy(
    {},
    {
      get(_t, prop) {
        return mockAdminDb[prop];
      },
    }
  ),
}));

import {
  canAccessHrLeaveHub,
  canAdjustLeaveBalances,
  canApproveLeaveRequest,
  canConfigureLeavePolicy,
  canReviewLateArrivals,
  canViewLeaveDocument,
  canViewLeaveReason,
  canViewTeamLeaveCalendar,
  normalizeSystemRole,
  sanitizeLeaveRequestForViewer,
} from "@/features/leave/role-permissions";
import {
  DEFAULT_ZENXEA_POLICY_CONFIG,
  mergeZenXeaPolicyConfig,
} from "@/features/leave/policy-config";
import { PUT as policySettingsPut } from "@/app/api/leave/policy-settings/route";
import { PATCH as lateArrivalsPatch } from "@/app/api/attendance/late-arrivals/route";
import { POST as leaveNotifyPost } from "@/app/api/leave/notify/route";
import { GET as leaveRequestsGet } from "@/app/api/leave/requests/route";

function createRoleScopedDb(role: string, userId: string) {
  const sampleRequests = [
    {
      id: "req-emp-1",
      employee_id: "emp-1",
      organization_id: "org-1",
      status: "approved",
      start_date: "2026-12-10",
      end_date: "2026-12-11",
      total_days: 2,
      reason: "Medical surgery recovery",
      review_note: "Confidential medical verification",
      employees: { id: "emp-1", full_name: "Emp One", department_id: "dept-1" },
      leave_types: { code: "SL", name: "Sick Leave" },
    },
    {
      id: "req-emp-2",
      employee_id: "emp-2",
      organization_id: "org-1",
      status: "approved",
      start_date: "2026-12-12",
      end_date: "2026-12-12",
      total_days: 1,
      reason: "Personal family matter",
      review_note: "Approved",
      employees: { id: "emp-2", full_name: "Emp Two", department_id: "dept-1" },
      leave_types: { code: "CL", name: "Casual Leave" },
    },
    {
      id: "req-emp-3",
      employee_id: "emp-3",
      organization_id: "org-1",
      status: "approved",
      start_date: "2026-12-15",
      end_date: "2026-12-15",
      total_days: 1,
      reason: "Private leave outside dept",
      review_note: "Approved",
      employees: { id: "emp-3", full_name: "Emp Three", department_id: "dept-2" },
      leave_types: { code: "EL", name: "Earned Leave" },
    },
  ];

  const db = {
    from: vi.fn((table: string) => {
      let filterEmpId: string | null = null;
      let filterDeptId: string | null = null;
      let filterManagerId: string | null = null;
      let filterTeamLeadId: string | null = null;
      let filterTeamIds: string[] | null = null;

      const resolveRows = () => {
        if (table === "organization_members") {
          return [{ role, organization_id: "org-1", status: "active" }];
        }
        if (table === "employees") {
          if (filterEmpId === userId) {
            return [{ id: userId, organization_id: "org-1", department_id: "dept-1" }];
          }
          if (filterManagerId === "mgr-1") {
            return [{ id: "emp-1" }];
          }
          if (filterDeptId === "dept-1") {
            return [{ id: "emp-1" }, { id: "emp-2" }];
          }
          return [];
        }
        if (table === "teams") {
          if (filterTeamLeadId === "tl-1") return [{ id: "team-1", team_lead_id: "tl-1" }];
          return [];
        }
        if (table === "team_members") {
          if (filterTeamIds?.includes("team-1") || filterEmpId === "emp-1" || filterEmpId === "emp-2") {
            return [
              { team_id: "team-1", employee_id: "emp-1" },
              { team_id: "team-1", employee_id: "emp-2" },
            ];
          }
          return [];
        }
        if (table === "leave_requests") {
          return filterEmpId
            ? sampleRequests.filter((r) => r.employee_id === filterEmpId)
            : sampleRequests;
        }
        return [];
      };

      const chain: any = {
        select: () => chain,
        eq: (col: string, val: any) => {
          if (col === "employee_id" || col === "user_id" || col === "id") filterEmpId = val;
          if (col === "department_id") filterDeptId = val;
          if (col === "manager_id") filterManagerId = val;
          if (col === "team_lead_id") filterTeamLeadId = val;
          return chain;
        },
        in: (col: string, vals: any[]) => {
          if (col === "team_id") filterTeamIds = vals;
          return chain;
        },
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          const rows = resolveRows();
          return { data: rows[0] || null, error: null };
        },
        then: (resolve: any) => resolve({ data: resolveRows(), error: null }),
      };
      return chain;
    }),
  };

  return db;
}

describe("Section 6: Roles & Permissions across Leave, HR Hub, and Visibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("normalizes all 5 system roles and enforces HR/Admin-only gates", () => {
    expect(normalizeSystemRole("Admin")).toBe("admin");
    expect(normalizeSystemRole("HR Manager")).toBe("hr");
    expect(normalizeSystemRole("Department Manager")).toBe("manager");
    expect(normalizeSystemRole("Team Lead")).toBe("team_lead");
    expect(normalizeSystemRole("Employee")).toBe("employee");

    for (const r of ["admin", "hr"] as const) {
      expect(canAccessHrLeaveHub(r)).toBe(true);
      expect(canConfigureLeavePolicy(r)).toBe(true);
      expect(canAdjustLeaveBalances(r)).toBe(true);
      expect(canReviewLateArrivals(r)).toBe(true);
    }

    for (const r of ["manager", "team_lead", "employee"] as const) {
      expect(canAccessHrLeaveHub(r)).toBe(false);
      expect(canConfigureLeavePolicy(r)).toBe(false);
      expect(canAdjustLeaveBalances(r)).toBe(false);
      expect(canReviewLateArrivals(r)).toBe(false);
    }
  });

  it("enforces 403 for Employee, Team Lead, and Manager on policy config, late-arrival review, and balance-adjust notify routes", async () => {
    for (const nonHrRole of ["employee", "team_lead", "manager"] as const) {
      const db = createRoleScopedDb(nonHrRole, `${nonHrRole}-1`);
      mockGetAdminClient.mockReturnValue(db);
      mockAdminDb = db;
      mockRequireApprovedUser.mockResolvedValue({
        user: { id: `${nonHrRole}-1`, email: `${nonHrRole}@zenxea.com` },
        role: nonHrRole,
        userId: `${nonHrRole}-1`,
        organizationId: "org-1",
        supabase: db,
      });

      const policyRes = await policySettingsPut(
        new NextRequest("http://localhost:3000/api/leave/policy-settings", {
          method: "PUT",
          body: JSON.stringify({ elMonthlyAccrualDays: 2 }),
        })
      );
      expect(policyRes.status).toBe(403);

      const lateRes = await lateArrivalsPatch(
        new NextRequest("http://localhost:3000/api/attendance/late-arrivals", {
          method: "PATCH",
          body: JSON.stringify({
            eventId: "late-1",
            hrReviewStatus: "excused",
            hrReviewNotes: "Trying without HR access",
          }),
        })
      );
      expect(lateRes.status).toBe(403);

      const notifyAdjRes = await leaveNotifyPost(
        new NextRequest("http://localhost:3000/api/leave/notify", {
          method: "POST",
          body: JSON.stringify({
            event: "adjusted",
            targetEmployeeId: "emp-2",
            amount: 5,
            reason: "Unauthorized spoof",
          }),
        })
      );
      expect(notifyAdjRes.status).toBe(403);
    }
  });

  it("keeps team calendar sharing and private reason/document visibility TBD-safe by default and honors configured flags", () => {
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.teamCalendarSharingMode).toBe("tbd");
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.leaveReasonVisibilityMode).toBe("tbd");
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.leaveDocumentVisibilityMode).toBe("tbd");

    // Default TBD: peer employees cannot view each other's calendars or private reasons/docs
    expect(
      canViewTeamLeaveCalendar({
        viewerRole: "employee",
        viewerId: "emp-1",
        targetEmployeeId: "emp-2",
        sameTeam: true,
        sameDepartment: true,
        config: DEFAULT_ZENXEA_POLICY_CONFIG,
      })
    ).toBe(false);

    // Owner always views own reason & doc
    expect(
      canViewLeaveReason({
        viewerRole: "employee",
        viewerId: "emp-1",
        targetEmployeeId: "emp-1",
        config: DEFAULT_ZENXEA_POLICY_CONFIG,
      })
    ).toBe(true);

    // Direct approver vs non-approver manager visibility
    expect(
      canViewLeaveDocument({
        viewerRole: "manager",
        viewerId: "mgr-other",
        targetEmployeeId: "emp-1",
        isDirectApprover: false,
        config: DEFAULT_ZENXEA_POLICY_CONFIG,
      })
    ).toBe(false);
    expect(
      canViewLeaveDocument({
        viewerRole: "manager",
        viewerId: "mgr-1",
        targetEmployeeId: "emp-1",
        isDirectApprover: true,
        config: DEFAULT_ZENXEA_POLICY_CONFIG,
      })
    ).toBe(true);

    // Enabling same_team_or_department shares calendar dates while hiding private leave reasons from peers
    const sharedTeamConfig = mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, {
      teamCalendarSharingMode: "same_team_or_department",
      leaveReasonVisibilityMode: "owner_and_hr_only",
      leaveDocumentVisibilityMode: "owner_and_hr_only",
    });
    expect(
      canViewTeamLeaveCalendar({
        viewerRole: "employee",
        viewerId: "emp-2",
        targetEmployeeId: "emp-1",
        sameTeam: true,
        config: sharedTeamConfig,
      })
    ).toBe(true);

    const sanitized = sanitizeLeaveRequestForViewer({
      request: { id: "req-1", employee_id: "emp-1", reason: "Hospitalization", review_note: "Private note" },
      viewerRole: "employee",
      viewerId: "emp-2",
      config: sharedTeamConfig,
    });
    expect(sanitized.reason).toBeNull();
    expect(sanitized.review_note).toBeNull();
    expect(sanitized.reason_redacted).toBe(true);

    // HR/Admin can still inspect documents even under owner_and_hr_only
    expect(
      canViewLeaveDocument({
        viewerRole: "hr",
        viewerId: "hr-1",
        targetEmployeeId: "emp-1",
        config: sharedTeamConfig,
      })
    ).toBe(true);
    expect(
      canViewLeaveDocument({
        viewerRole: "manager",
        viewerId: "mgr-1",
        targetEmployeeId: "emp-1",
        isDirectApprover: true,
        config: sharedTeamConfig,
      })
    ).toBe(false);
  });

  it("enforces role scoping on GET /api/leave/requests for Employees, Managers, and Team Leads", async () => {
    // 1. Employee querying another employee's requests or team_calendar under default TBD receives only self
    const empDb = createRoleScopedDb("employee", "emp-1");
    mockGetAdminClient.mockReturnValue(empDb);
    mockAdminDb = empDb;
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "emp-1" },
      role: "employee",
      userId: "emp-1",
      organizationId: "org-1",
      supabase: empDb,
    });

    const empReqRes = await leaveRequestsGet(
      new NextRequest("http://localhost:3000/api/leave/requests?view=requests&employeeId=emp-2")
    );
    const empReqJson = await empReqRes.json();
    expect(empReqRes.status).toBe(200);
    expect(empReqJson.requests.every((r: any) => r.employee_id === "emp-1")).toBe(true);

    // 2. Team Lead viewing scoped team calendar sees team-1 peers, with reasons hidden unless direct approver
    const tlDb = createRoleScopedDb("team_lead", "tl-1");
    mockGetAdminClient.mockReturnValue(tlDb);
    mockAdminDb = tlDb;
    mockRequireApprovedUser.mockResolvedValue({
      user: { id: "tl-1" },
      role: "team_lead",
      userId: "tl-1",
      organizationId: "org-1",
      supabase: tlDb,
    });

    const tlCalRes = await leaveRequestsGet(
      new NextRequest("http://localhost:3000/api/leave/requests?view=team_calendar")
    );
    const tlCalJson = await tlCalRes.json();
    expect(tlCalRes.status).toBe(200);
    expect(tlCalJson.requests.map((r: any) => r.employee_id)).toEqual(["emp-1", "emp-2"]);
    expect(tlCalJson.requests.some((r: any) => r.employee_id === "emp-3")).toBe(false);

    // 3. Approval authorization respects separation of duties & policy approval chain
    expect(
      canApproveLeaveRequest({
        actorRole: "team_lead",
        actorId: "tl-1",
        targetEmployeeId: "emp-1",
        isTeamLeadOfEmployee: true,
        config: mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, {
          approvalChainMode: "manager_then_hr",
        }),
      })
    ).toBe(true);
    expect(
      canApproveLeaveRequest({
        actorRole: "manager",
        actorId: "mgr-1",
        targetEmployeeId: "mgr-1",
        isDirectManager: true,
      })
    ).toBe(false);
  });

  it("relaxes AAL2 check on hr_adjust_balance temporarily with TODO(restore-aal2) while preserving role, org, and separation-of-duties guards", () => {
    const hardeningSql = fs.readFileSync(
      path.resolve(process.cwd(), "supabase/migrations/20261108000016_final_review_hardening.sql"),
      "utf8"
    );
    const forwardSql = fs.readFileSync(
      path.resolve(process.cwd(), "supabase/migrations/20261204000001_temp_relax_hr_adjust_aal2.sql"),
      "utf8"
    );

    for (const sql of [hardeningSql, forwardSql]) {
      expect(sql).toContain("TODO(restore-aal2)");
      expect(sql).toContain("v_caller_role NOT IN ('hr', 'admin')");
      expect(sql).toContain("IF p_employee_id = v_caller_id THEN");
      expect(sql).toContain("organization_id = v_caller_org");
    }

    // Active statement in forward migration must not raise MFA AAL2 exception during testing
    const activeLines = forwardSql
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    expect(activeLines).not.toContain("MFA AAL2 verification required to adjust leave balances.");
  });
});
