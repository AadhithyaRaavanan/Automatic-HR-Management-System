import type { EmployeeRole } from "@/types/database.types";
import {
  DEFAULT_ZENXEA_POLICY_CONFIG,
  ZenXeaPolicyConfig,
} from "./policy-config";

/**
 * Normalizes role labels (including display aliases such as "HR Manager",
 * "Department Manager", and "Team Lead") to canonical EmployeeRole values.
 */
export function normalizeSystemRole(raw?: unknown): EmployeeRole {
  const compact = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");

  if (compact === "superadmin" || compact === "admin") return "admin";
  if (compact === "hr" || compact === "hrmanager" || compact === "humanresources") {
    return "hr";
  }
  if (compact === "manager" || compact === "departmentmanager" || compact === "deptmanager") {
    return "manager";
  }
  if (compact === "teamlead" || compact === "lead") {
    return "team_lead";
  }
  return "employee";
}

export function isHrOrAdminRole(raw?: unknown): boolean {
  const role = normalizeSystemRole(raw);
  return role === "hr" || role === "admin";
}

export function canAccessHrLeaveHub(raw?: unknown): boolean {
  return isHrOrAdminRole(raw);
}

export function canConfigureLeavePolicy(raw?: unknown): boolean {
  return isHrOrAdminRole(raw);
}

export function canAdjustLeaveBalances(raw?: unknown): boolean {
  return isHrOrAdminRole(raw);
}

export function canReviewLateArrivals(raw?: unknown): boolean {
  return isHrOrAdminRole(raw);
}

export interface LeaveApprovalCheckInput {
  actorRole?: unknown;
  actorId: string;
  targetEmployeeId: string;
  isDirectManager?: boolean;
  isDepartmentHead?: boolean;
  isTeamLeadOfEmployee?: boolean;
  isActiveDelegate?: boolean;
  allowSingleAdminSelfApproval?: boolean;
  config?: ZenXeaPolicyConfig;
}

export function canApproveLeaveRequest(input: LeaveApprovalCheckInput): boolean {
  const role = normalizeSystemRole(input.actorRole);
  const cfg = input.config || DEFAULT_ZENXEA_POLICY_CONFIG;

  if (!input.actorId || !input.targetEmployeeId) return false;
  if (input.actorId === input.targetEmployeeId) {
    return Boolean(role === "admin" && input.allowSingleAdminSelfApproval);
  }

  if (role === "hr" || role === "admin") {
    return true;
  }

  if (role === "manager") {
    return Boolean(
      input.isDirectManager || input.isDepartmentHead || input.isActiveDelegate
    );
  }

  if (role === "team_lead") {
    const teamLeadPermittedByPolicy = cfg.approvalChainMode !== "hr_or_admin";
    return Boolean(
      input.isActiveDelegate ||
        (teamLeadPermittedByPolicy && input.isTeamLeadOfEmployee)
    );
  }

  return false;
}

export interface TeamCalendarVisibilityInput {
  viewerRole?: unknown;
  viewerId: string;
  targetEmployeeId: string;
  isDirectReport?: boolean;
  sameDepartment?: boolean;
  sameTeam?: boolean;
  config?: ZenXeaPolicyConfig;
}

/**
 * Evaluates whether `viewerId` may see `targetEmployeeId` on leave/team calendars,
 * preserving conservative TBD defaults until HR enables broader sharing.
 */
export function canViewTeamLeaveCalendar(input: TeamCalendarVisibilityInput): boolean {
  if (!input.viewerId || !input.targetEmployeeId) return false;
  if (input.viewerId === input.targetEmployeeId) return true;

  const role = normalizeSystemRole(input.viewerRole);
  if (role === "hr" || role === "admin") return true;

  const mode = (input.config || DEFAULT_ZENXEA_POLICY_CONFIG).teamCalendarSharingMode;
  if (mode === "off") {
    return false;
  }

  const isLeaderOfTarget =
    (role === "manager" && Boolean(input.isDirectReport || input.sameDepartment)) ||
    (role === "team_lead" && Boolean(input.isDirectReport || input.sameTeam));

  if (mode === "tbd" || mode === "managers_and_hr") {
    return isLeaderOfTarget;
  }

  if (mode === "same_team_or_department") {
    return Boolean(isLeaderOfTarget || input.sameDepartment || input.sameTeam);
  }

  if (mode === "organization") {
    return true;
  }

  return false;
}

export interface SensitiveVisibilityInput {
  viewerRole?: unknown;
  viewerId: string;
  targetEmployeeId: string;
  isDirectApprover?: boolean;
  config?: ZenXeaPolicyConfig;
}

export function canViewLeaveReason(input: SensitiveVisibilityInput): boolean {
  if (!input.viewerId || !input.targetEmployeeId) return false;
  if (input.viewerId === input.targetEmployeeId) return true;

  const role = normalizeSystemRole(input.viewerRole);
  if (role === "hr" || role === "admin") return true;

  const mode = (input.config || DEFAULT_ZENXEA_POLICY_CONFIG).leaveReasonVisibilityMode;
  if (mode === "owner_and_hr_only") {
    return false;
  }

  // "tbd", "owner_approver_and_hr", "hide_from_peers":
  // Direct scoped approvers can review reasons; regular peers never see private reasons.
  return Boolean(
    input.isDirectApprover && (role === "manager" || role === "team_lead")
  );
}

export function canViewLeaveDocument(input: SensitiveVisibilityInput): boolean {
  if (!input.viewerId || !input.targetEmployeeId) return false;
  if (input.viewerId === input.targetEmployeeId) return true;

  const role = normalizeSystemRole(input.viewerRole);
  if (role === "hr" || role === "admin") return true;

  const mode = (input.config || DEFAULT_ZENXEA_POLICY_CONFIG).leaveDocumentVisibilityMode;
  if (mode === "owner_and_hr_only") {
    return false;
  }

  // "tbd" or "owner_approver_and_hr": scoped direct approvers only (never arbitrary peers or other managers)
  return Boolean(
    input.isDirectApprover && (role === "manager" || role === "team_lead")
  );
}

export function sanitizeLeaveRequestForViewer<T extends Record<string, any>>(params: {
  request: T;
  viewerRole?: unknown;
  viewerId: string;
  isDirectApprover?: boolean;
  config?: ZenXeaPolicyConfig;
}): T & { reason_redacted?: boolean } {
  const { request, viewerRole, viewerId, isDirectApprover, config } = params;
  const allowReason = canViewLeaveReason({
    viewerRole,
    viewerId,
    targetEmployeeId: String(request?.employee_id || ""),
    isDirectApprover,
    config,
  });

  if (allowReason) {
    return { ...request, reason_redacted: false };
  }

  return {
    ...request,
    reason: null,
    review_note: null,
    reason_redacted: true,
  };
}
