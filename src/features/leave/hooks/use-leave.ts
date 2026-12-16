"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import {
  LeaveType,
  LeavePolicy,
  LeaveBalance,
  LeaveRequest,
  LeaveAdjustment,
  CompanyDayOff,
} from "../types";
import { toast } from "sonner";
import { isDemoModeEnabled } from "@/lib/config/demo";
import { getStoredUsers } from "@/lib/storage/demo-store";
import {
  deduplicateLeaveBalances,
  deduplicateLeaveTypes,
  ensureSeparateCategoryBalances,
} from "../leave-balances";
import {
  DEFAULT_ZENXEA_POLICY_CONFIG,
  mergeZenXeaPolicyConfig,
  ZenXeaPolicyConfig,
} from "../policy-config";
import {
  computeLeaveBalanceBreakdown,
  countPolicyLeaveDays,
  deriveLeaveLedgerFromState,
  isUnpaidLeaveCategory,
  normalizeLeaveCategoryCode,
  normalizeLedgerRecordsForView,
  type LeaveLedgerEntryInput,
  type LeaveLedgerRecord,
} from "../zenxea-leave-engine";
import type { LateArrivalEventRecord } from "@/features/attendance/late-arrival";

const mockLeaveTypes: LeaveType[] = [
  { id: "00000000-0000-0000-0000-000000000001", organization_id: "00000000-0000-0000-0000-000000000001", name: "Casual Leave", code: "CL", description: "1 day/month (12 days/year), 1-day advance notice for foreseeable absences", is_paid: true, is_active: true },
  { id: "00000000-0000-0000-0000-000000000002", organization_id: "00000000-0000-0000-0000-000000000001", name: "Sick Leave", code: "SL", description: "1 day/month (12 days/year), urgent & retrospective illness supported", is_paid: true, is_active: true },
  { id: "00000000-0000-0000-0000-000000000003", organization_id: "00000000-0000-0000-0000-000000000001", name: "Earned Leave", code: "EL", description: "1 day/month (12 days/year), 45-day max accumulation cap", is_paid: true, is_active: true },
];

async function fetchLeaveView<T>(
  supabase: ReturnType<typeof createClient>,
  queryString: string
): Promise<T | null> {
  if (typeof fetch !== "function") return null;
  try {
    const headers: Record<string, string> = {};
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers.Authorization = `Bearer ${session.access_token}`;
      }
    } catch {}
    const res = await fetch(`/api/leave/requests?${queryString}`, {
      headers,
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function useLeaveTypes() {
  const supabase = createClient();
  return useQuery<LeaveType[]>({
    queryKey: ["leave-types"],
    queryFn: async () => {
      if (isDemoModeEnabled()) return mockLeaveTypes;
      const { data, error } = await supabase
        .from("leave_types")
        .select("*")
        .eq("is_active", true)
        .order("name");
      if (!error && Array.isArray(data) && data.length > 0) {
        return deduplicateLeaveTypes(data as LeaveType[], {
          filterUnconfiguredUnpaid: false,
        });
      }
      const apiRes = await fetchLeaveView<{ leaveTypes?: LeaveType[] }>(
        supabase,
        "view=types"
      );
      if (Array.isArray(apiRes?.leaveTypes) && apiRes.leaveTypes.length > 0) {
        return deduplicateLeaveTypes(apiRes.leaveTypes, {
          filterUnconfiguredUnpaid: false,
        });
      }
      if (error) {
        if (
          error.code === "PGRST205" ||
          error.code === "42P01" ||
          error.code === "42501" ||
          /does not exist|schema cache|permission denied/i.test(error.message || "")
        ) {
          return mockLeaveTypes;
        }
        throw error;
      }
      return mockLeaveTypes;
    },
  });
}

export function useLeavePolicies() {
  const supabase = createClient();
  const buildDefaultPolicies = () => {
    const curYear = new Date().getFullYear();
    return mockLeaveTypes.map((lt) => ({
      id: `pol-${lt.id}`,
      organization_id: lt.organization_id,
      leave_type_id: lt.id,
      yearly_quota: 12,
      monthly_cap: 1,
      carry_forward_max: lt.code === "EL" ? 45 : 0,
      probation_allowed: true,
      effective_from: `${curYear}-01-01`,
      leave_types: lt,
    }));
  };

  return useQuery<LeavePolicy[]>({
    queryKey: ["leave-policies"],
    queryFn: async () => {
      if (isDemoModeEnabled()) return buildDefaultPolicies();
      const { data, error } = await supabase
        .from("leave_policies")
        .select(`
          *,
          leave_types:leave_type_id (*)
        `)
        .order("created_at");
      if (!error && Array.isArray(data) && data.length > 0) {
        return data as LeavePolicy[];
      }
      const apiRes = await fetchLeaveView<{ policies?: LeavePolicy[] }>(
        supabase,
        "view=policies"
      );
      if (Array.isArray(apiRes?.policies) && apiRes.policies.length > 0) {
        return apiRes.policies;
      }
      if (error) {
        if (
          error.code === "PGRST205" ||
          error.code === "42P01" ||
          error.code === "42501" ||
          /does not exist|schema cache|permission denied/i.test(error.message || "")
        ) {
          return buildDefaultPolicies();
        }
        throw error;
      }
      return [];
    },
  });
}

export function useLeaveBalances(
  employeeId?: string,
  options?: { selfOnly?: boolean; organizationId?: string | null }
) {
  const supabase = createClient();
  const queryClient = useQueryClient();
  const selfOnly = Boolean(options?.selfOnly);
  const organizationId = options?.organizationId || undefined;

  return useQuery<LeaveBalance[]>({
    queryKey: ["leave-balances", employeeId || null, selfOnly ? "self" : "all", organizationId || null],
    queryFn: async () => {
      let targetEmployeeId = employeeId;
      let targetOrgId = organizationId;

      if (isDemoModeEnabled()) {
        const curYear = new Date().getFullYear();
        const storedRequests = getDemoRequests();
        const storedAdjustments = getDemoAdjustments();
        const identity = await resolveDemoSessionIdentity(supabase);

        const buildForEmployee = (empId: string, empEmail?: string | null): LeaveBalance[] => {
          const matchesEmp = (recordEmpId?: string | null, recordEmail?: string | null) => {
            if (recordEmpId === empId) return true;
            if (
              empId === identity.userId &&
              recordEmpId &&
              recordEmpId.startsWith("emp-") &&
              (!recordEmail || !identity.email || recordEmail === identity.email)
            ) {
              return true;
            }
            if (empEmail && recordEmail && empEmail === recordEmail) return true;
            return false;
          };

          const usedByCat = new Map<string, number>();
          for (const req of storedRequests) {
            if (req.status === "approved" && matchesEmp(req.employee_id, req.employees?.email)) {
              const cat = normalizeLeaveCategoryCode(req.leave_types?.code || (req.leave_type_id === mockLeaveTypes[0].id ? "CL" : req.leave_type_id === mockLeaveTypes[1].id ? "SL" : "EL"));
              usedByCat.set(cat, (usedByCat.get(cat) || 0) + Number(req.total_days || 0));
            }
          }

          const adjByCat = new Map<string, number>();
          for (const adj of storedAdjustments) {
            if (matchesEmp(adj.employee_id, null)) {
              const cat = normalizeLeaveCategoryCode(adj.leave_type_code || (adj.leave_type_id === mockLeaveTypes[0].id ? "CL" : adj.leave_type_id === mockLeaveTypes[1].id ? "SL" : "EL"));
              adjByCat.set(cat, (adjByCat.get(cat) || 0) + Number(adj.amount || 0));
            }
          }

          return mockLeaveTypes.map((lt, idx) => {
            const cat = normalizeLeaveCategoryCode(lt.code);
            return {
              id: `bal-${empId}-${idx + 1}`,
              organization_id: "00000000-0000-0000-0000-000000000001",
              employee_id: empId,
              leave_type_id: lt.id,
              allocated: 12,
              used: usedByCat.get(cat) || 0,
              carried_forward: 0,
              adjusted: adjByCat.get(cat) || 0,
              period_start: `${curYear}-01-01`,
              period_end: `${curYear}-12-31`,
              leave_types: lt,
            } as LeaveBalance;
          });
        };

        if (targetEmployeeId) {
          return buildForEmployee(targetEmployeeId, identity.email);
        }

        // Organization-wide workforce balances: cover all DB employees, stored users, session user, & request authors
        const employeeMap = new Map<string, string | null>();
        employeeMap.set(identity.userId, identity.email);
        try {
          const { data: dbEmps } = await supabase
            .from("employees")
            .select("id, email")
            .eq("status", "active");
          for (const e of (dbEmps || []) as any[]) {
            if (e?.id) employeeMap.set(e.id, e.email || null);
          }
        } catch {}
        for (const u of getStoredUsers()) {
          if (u?.id && !employeeMap.has(u.id)) {
            employeeMap.set(u.id, u.email || null);
          }
        }
        for (const req of storedRequests) {
          if (req.employee_id && !employeeMap.has(req.employee_id)) {
            employeeMap.set(req.employee_id, req.employees?.email || null);
          }
        }
        for (const adj of storedAdjustments) {
          if (adj.employee_id && !employeeMap.has(adj.employee_id)) {
            employeeMap.set(adj.employee_id, null);
          }
        }

        const allRows: LeaveBalance[] = [];
        employeeMap.forEach((empEmail, empId) => {
          allRows.push(...buildForEmployee(empId, empEmail));
        });
        return allRows;
      }

      const getCachedLeaveTypes = () =>
        (queryClient.getQueryData(["leave-types"]) as LeaveType[] | undefined) || mockLeaveTypes;

      if (selfOnly && !targetEmployeeId) {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        targetEmployeeId =
          session?.user?.id ||
          (await supabase.auth.getUser().catch(() => null))?.data?.user?.id ||
          undefined;
        if (!targetEmployeeId) {
          return ensureSeparateCategoryBalances(
            [],
            getCachedLeaveTypes(),
            undefined,
            targetOrgId
          );
        }
      }

      let query = supabase
        .from("leave_balances")
        .select(`
          *,
          leave_types:leave_type_id (*)
        `);

      if (targetEmployeeId) {
        query = query.eq("employee_id", targetEmployeeId);
      }
      if (targetOrgId) {
        query = query.eq("organization_id", targetOrgId);
      }

      const { data, error } = await query;
      if (!error && Array.isArray(data) && data.length > 0) {
        const rows = (data as LeaveBalance[]).filter(
          (row) => row.leave_types?.is_active !== false
        );
        return selfOnly || targetEmployeeId
          ? ensureSeparateCategoryBalances(rows, getCachedLeaveTypes(), targetEmployeeId, targetOrgId)
          : rows;
      }

      const balParams = new URLSearchParams({ view: "balances" });
      if (selfOnly) balParams.set("selfOnly", "true");
      if (targetEmployeeId) balParams.set("employeeId", targetEmployeeId);
      const apiRes = await fetchLeaveView<{ balances?: LeaveBalance[] }>(
        supabase,
        balParams.toString()
      );
      if (Array.isArray(apiRes?.balances) && apiRes.balances.length > 0) {
        const rows = apiRes.balances.filter(
          (row) => row.leave_types?.is_active !== false
        );
        return selfOnly || targetEmployeeId
          ? ensureSeparateCategoryBalances(rows, getCachedLeaveTypes(), targetEmployeeId, targetOrgId)
          : rows;
      }

      if (error) {
        if (
          error.code === "PGRST205" ||
          error.code === "42P01" ||
          error.code === "42501" ||
          /does not exist|schema cache|permission denied/i.test(error.message || "")
        ) {
          return selfOnly || targetEmployeeId
            ? ensureSeparateCategoryBalances([], getCachedLeaveTypes(), targetEmployeeId, targetOrgId)
            : [];
        }
        throw error;
      }
      return selfOnly || targetEmployeeId
        ? ensureSeparateCategoryBalances([], getCachedLeaveTypes(), targetEmployeeId, targetOrgId)
        : [];
    },
  });
}

const defaultDemoRequests: LeaveRequest[] = [];

function getDemoRequests(): LeaveRequest[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("remotehr_demo_leave_requests");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Cleanse legacy hardcoded fake demo requests from earlier session
        const cleaned = parsed.filter(
          (r: any) =>
            !r.id?.startsWith("lr-demo-") &&
            r.reason !== "Family event and personal commitment" &&
            r.reason !== "Doctor appointment in morning"
        );
        if (cleaned.length !== parsed.length) {
          localStorage.setItem("remotehr_demo_leave_requests", JSON.stringify(cleaned));
        }
        return cleaned;
      }
    }
  } catch {}
  return [];
}

function saveDemoRequests(requests: LeaveRequest[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem("remotehr_demo_leave_requests", JSON.stringify(requests));
    window.dispatchEvent(new Event("remotehr_storage_change"));
  } catch {}
}

interface DemoAdjustmentItem {
  id: string;
  organization_id: string;
  employee_id: string;
  leave_type_id: string;
  leave_type_code: string;
  amount: number;
  reason: string;
  adjusted_by: string;
  idempotency_key: string;
  created_at: string;
}

function getDemoAdjustments(): DemoAdjustmentItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("remotehr_demo_leave_adjustments");
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveDemoAdjustments(items: DemoAdjustmentItem[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem("remotehr_demo_leave_adjustments", JSON.stringify(items));
  } catch {}
}

function getDemoLedger(): LeaveLedgerRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem("remotehr_demo_leave_ledger");
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendDemoLedgerEntry(
  entry: LeaveLedgerEntryInput & { id?: string; recordedAt?: string }
) {
  if (typeof window === "undefined") return;
  try {
    const current = getDemoLedger();
    if (current.some((e) => e.dedupeKey === entry.dedupeKey)) {
      return; // Prevent duplicate deductions/reversals on retry
    }
    const normalized = normalizeLedgerRecordsForView([
      {
        ...entry,
        id: entry.id || entry.dedupeKey,
        recordedAt: entry.recordedAt || new Date().toISOString(),
      },
    ])[0];
    if (!normalized) return;
    localStorage.setItem("remotehr_demo_leave_ledger", JSON.stringify([normalized, ...current]));
  } catch {}
}

async function resolveDemoSessionIdentity(supabase: any): Promise<{
  userId: string;
  role: string;
  name: string;
  email: string;
}> {
  const currentRole =
    typeof window !== "undefined"
      ? localStorage.getItem("remotehr_cached_role") || "employee"
      : "employee";
  const currentName =
    typeof window !== "undefined"
      ? localStorage.getItem("remotehr_cached_name") || "Active User"
      : "Active User";
  const currentEmail =
    typeof window !== "undefined"
      ? localStorage.getItem("remotehr_cached_email") || `${currentRole}@remotehr.io`
      : `${currentRole}@remotehr.io`;

  let sessionUserId: string | null = null;
  let sessionEmail: string | null = null;
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session?.user?.id) {
      sessionUserId = session.user.id;
      sessionEmail = session.user.email || null;
    }
  } catch {}

  return {
    userId: sessionUserId || `emp-${currentRole}`,
    role: currentRole,
    name: currentName,
    email: sessionEmail || currentEmail,
  };
}

export function useLeaveRequests(
  status?: string,
  options?: { selfOnly?: boolean; employeeId?: string | null }
) {
  const supabase = createClient();
  const selfOnly = Boolean(options?.selfOnly);
  const employeeId = options?.employeeId || undefined;

  return useQuery<LeaveRequest[]>({
    queryKey: ["leave-requests", status, selfOnly ? "self" : "all", employeeId || null],
    queryFn: async () => {
      if (isDemoModeEnabled()) {
        const stored = getDemoRequests();
        if (status && status !== "all") {
          return stored.filter((r) => r.status === status);
        }
        return stored;
      }

      let targetEmployeeId = employeeId;
      if (selfOnly && !targetEmployeeId) {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        targetEmployeeId =
          session?.user?.id ||
          (await supabase.auth.getUser().catch(() => null))?.data?.user?.id ||
          undefined;
        if (!targetEmployeeId) {
          return [];
        }
      }

      let query = supabase
        .from("leave_requests")
        .select(`
          *,
          leave_types:leave_type_id (*),
          employees:employee_id (id, full_name, email, department_id)
        `)
        .order("created_at", { ascending: false });

      if (targetEmployeeId) {
        query = query.eq("employee_id", targetEmployeeId);
      }

      if (status && status !== "all") {
        query = query.eq("status", status);
      }

      const { data, error } = await query;
      if (!error && Array.isArray(data) && data.length > 0) {
        return data as LeaveRequest[];
      }

      const reqParams = new URLSearchParams({ view: "requests" });
      if (selfOnly) reqParams.set("selfOnly", "true");
      if (targetEmployeeId) reqParams.set("employeeId", targetEmployeeId);
      if (status && status !== "all") reqParams.set("status", status);
      const apiRes = await fetchLeaveView<{ requests?: LeaveRequest[] }>(
        supabase,
        reqParams.toString()
      );
      if (Array.isArray(apiRes?.requests)) {
        return apiRes.requests;
      }

      if (error) {
        if (
          error.code === "PGRST205" ||
          error.code === "42P01" ||
          error.code === "42501" ||
          /does not exist|schema cache|permission denied/i.test(error.message || "")
        ) {
          return [];
        }
        throw error;
      }
      return [];
    },
  });
}

export function useCompanyDaysOff() {
  const supabase = createClient();
  return useQuery<CompanyDayOff[]>({
    queryKey: ["company-days-off"],
    queryFn: async () => {
      if (isDemoModeEnabled()) return [];
      const { data, error } = await supabase
        .from("company_days_off")
        .select(`
          *,
          departments:department_id (name)
        `)
        .order("date", { ascending: false });
      if (error) {
        if (
          error.code === "PGRST205" ||
          error.code === "42P01" ||
          error.code === "42501" ||
          /does not exist|schema cache|permission denied/i.test(error.message || "")
        ) {
          return [];
        }
        throw error;
      }
      return (data || []) as CompanyDayOff[];
    },
  });
}

export function useRequestLeave() {
  const supabase = createClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      leaveTypeId,
      startDate,
      endDate,
      dayPart = "full",
      totalDays,
      reason,
    }: {
      leaveTypeId: string;
      startDate: string;
      endDate: string;
      dayPart?: "full" | "first_half" | "second_half";
      totalDays?: number;
      reason: string;
    }) => {
      if (isDemoModeEnabled()) {
        const currentList = getDemoRequests();
        const cachedTypes = (queryClient.getQueryData(["leave-types"]) as LeaveType[] | undefined) || [];
        const selectedType =
          cachedTypes.find((lt) => lt.id === leaveTypeId) ||
          mockLeaveTypes.find((lt) => lt.id === leaveTypeId) ||
          mockLeaveTypes[0];
        const cachedPolicy =
          (queryClient.getQueryData(["zenxea-policy-config"]) as ZenXeaPolicyConfig | undefined) ||
          DEFAULT_ZENXEA_POLICY_CONFIG;
        const cachedHolidays =
          (queryClient.getQueryData(["holidays"]) as Array<{ date: string }> | undefined) || [];
        const calculated = countPolicyLeaveDays({
          startDate,
          endDate,
          dayPart,
          categoryCode: selectedType?.code || "EL",
          holidays: cachedHolidays,
          config: cachedPolicy,
        });
        const resolvedTotalDays =
          typeof totalDays === "number" && Number.isFinite(totalDays) && totalDays > 0
            ? totalDays
            : calculated.deductibleDays > 0
            ? calculated.deductibleDays
            : dayPart === "full"
            ? 1
            : 0.5;

        const identity = await resolveDemoSessionIdentity(supabase);
        const newReq: LeaveRequest = {
          id: `lr-${Date.now()}`,
          organization_id: "00000000-0000-0000-0000-000000000001",
          employee_id: identity.userId,
          leave_type_id: leaveTypeId,
          start_date: startDate,
          end_date: endDate,
          total_days: resolvedTotalDays,
          day_part: dayPart,
          reason,
          status: "pending",
          created_at: new Date().toISOString(),
          leave_types: selectedType,
          employees: {
            id: identity.userId,
            full_name: identity.name,
            email: identity.email,
            department_id: "general",
          },
        };
        const updated = [newReq, ...currentList];
        saveDemoRequests(updated);
        return { success: true, request: newReq };
      }

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}

      const cachedTypes = (queryClient.getQueryData(["leave-types"]) as LeaveType[] | undefined) || [];
      const selectedType =
        cachedTypes.find((lt) => lt.id === leaveTypeId) ||
        mockLeaveTypes.find((lt) => lt.id === leaveTypeId);

      const res = await fetch("/api/leave/requests", {
        method: "POST",
        headers,
        body: JSON.stringify({
          leaveTypeId,
          leaveTypeCode: selectedType?.code,
          startDate,
          endDate,
          dayPart,
          totalDays,
          reason,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || "Failed to submit leave request");
      }
      return json;
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
      queryClient.invalidateQueries({ queryKey: ["leave-balances"] });
      queryClient.invalidateQueries({ queryKey: ["leave-ledger"] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["attendance"] });
      queryClient.invalidateQueries({ queryKey: ["regularizations"] });
      const warningFlag = data?.evaluation?.flags?.find((f: any) => f.severity === "warning");
      if (warningFlag?.message) {
        toast.success("Leave request submitted (flagged for HR review)", {
          description: warningFlag.message,
        });
      } else {
        toast.success("Leave request submitted successfully");
      }
    },
    onError: (err: any) => {
      toast.error(err.message || "Failed to submit leave request");
    },
  });
}

export function useApproveLeave() {
  const supabase = createClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      requestId,
      reviewNote,
    }: {
      requestId: string;
      reviewNote: string;
    }) => {
      const cleanId = String(requestId || "").trim();
      const trimmedNote = String(reviewNote || "").trim();
      if (trimmedNote.length < 5) {
        throw new Error("A decision note of at least 5 characters is strictly required.");
      }

      if (isDemoModeEnabled()) {
        const list = getDemoRequests();
        const targetReq = list.find((r) => r.id === cleanId);
        if (targetReq || cleanId.startsWith("lr-")) {
          if (targetReq && targetReq.status !== "pending") {
            throw new Error(`Conflict: Leave request has already been ${targetReq.status}.`);
          }
          const nowIso = new Date().toISOString();
          const updated = list.map((r) =>
            r.id === cleanId
              ? {
                  ...r,
                  status: "approved" as const,
                  review_note: trimmedNote,
                  reviewed_at: nowIso,
                }
              : r
          );
          saveDemoRequests(updated);

          if (targetReq && !isUnpaidLeaveCategory(targetReq.leave_types?.code, (targetReq.leave_types as any)?.is_paid)) {
            const cat = normalizeLeaveCategoryCode(targetReq.leave_types?.code);
            const days = Number(targetReq.total_days || 0);
            appendDemoLedgerEntry({
              dedupeKey: `leave_approve:${cleanId}`,
              organizationId: targetReq.organization_id,
              employeeId: targetReq.employee_id,
              leaveTypeId: targetReq.leave_type_id,
              leaveTypeCode: cat,
              entryType: "approved_deduction",
              canonicalType: "debit",
              delta: -days,
              balanceBefore: 0,
              balanceAfter: 0,
              requestId: cleanId,
              leaveRequestId: cleanId,
              fromDate: targetReq.start_date,
              toDate: targetReq.end_date,
              days,
              reasonCode: "LEAVE_APPROVED",
              operationId: `leave:${cleanId}`,
              effectiveDate: targetReq.start_date,
              postedDate: nowIso.slice(0, 10),
              reason: trimmedNote || "Approved leave",
              recordedAt: nowIso,
            });
          }

          return { success: true, status: "approved", review_note: trimmedNote };
        }
      }

      const idempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${cleanId}-approve-${Date.now()}`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      };
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}

      const res = await fetch("/api/leave/review", {
        method: "POST",
        cache: "no-store",
        headers,
        body: JSON.stringify({
          requestId: cleanId,
          action: "approve",
          reviewNote: trimmedNote,
          idempotencyKey,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to approve leave request.");
      }

      if (isDemoModeEnabled()) {
        const list = getDemoRequests();
        const updated = list.map((r) =>
          r.id === cleanId
            ? {
                ...r,
                status: "approved" as const,
                review_note: trimmedNote,
                reviewed_at: new Date().toISOString(),
              }
            : r
        );
        saveDemoRequests(updated);
      }
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
      queryClient.invalidateQueries({ queryKey: ["leave-balances"] });
      queryClient.invalidateQueries({ queryKey: ["leave-ledger"] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.invalidateQueries({ queryKey: ["attendance"] });
      toast.success("Leave approved successfully");
    },
    onError: (err: any) => {
      toast.error(err.message || "Failed to approve leave");
    },
  });
}

export function useRejectLeave() {
  const supabase = createClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      requestId,
      reviewNote,
    }: {
      requestId: string;
      reviewNote: string;
    }) => {
      const cleanId = String(requestId || "").trim();
      const trimmedNote = String(reviewNote || "").trim();
      if (trimmedNote.length < 5) {
        throw new Error("A decision note of at least 5 characters is strictly required.");
      }

      if (isDemoModeEnabled()) {
        const list = getDemoRequests();
        const existsInDemo = list.some((r) => r.id === cleanId);
        if (existsInDemo || cleanId.startsWith("lr-")) {
          const updated = list.map((r) =>
            r.id === cleanId
              ? {
                  ...r,
                  status: "rejected" as const,
                  review_note: trimmedNote,
                  reviewed_at: new Date().toISOString(),
                }
              : r
          );
          saveDemoRequests(updated);
          return { success: true, status: "rejected", review_note: trimmedNote };
        }
      }

      const idempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${cleanId}-reject-${Date.now()}`;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      };
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}

      const res = await fetch("/api/leave/review", {
        method: "POST",
        cache: "no-store",
        headers,
        body: JSON.stringify({
          requestId: cleanId,
          action: "reject",
          reviewNote: trimmedNote,
          idempotencyKey,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to reject leave request.");
      }

      if (isDemoModeEnabled()) {
        const list = getDemoRequests();
        const updated = list.map((r) =>
          r.id === cleanId
            ? {
                ...r,
                status: "rejected" as const,
                review_note: trimmedNote,
                reviewed_at: new Date().toISOString(),
              }
            : r
        );
        saveDemoRequests(updated);
      }
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
      queryClient.invalidateQueries({ queryKey: ["leave-balances"] });
      queryClient.invalidateQueries({ queryKey: ["leave-ledger"] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      toast.info("Leave request rejected");
    },
    onError: (err: any) => {
      toast.error(err.message || "Failed to reject leave");
    },
  });
}

export function useCancelLeave() {
  const supabase = createClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      requestId,
      reason,
    }: {
      requestId: string;
      reason?: string;
    }) => {
      if (isDemoModeEnabled()) {
        const list = getDemoRequests();
        const targetReq = list.find((r) => r.id === requestId);
        const nowIso = new Date().toISOString();
        const wasApproved = targetReq?.status === "approved";

        if (targetReq && !["pending", "approved"].includes(targetReq.status)) {
          throw new Error(`Cannot cancel a leave request that is already ${targetReq.status}.`);
        }

        const updated = list.map((r) =>
          r.id === requestId
            ? {
                ...r,
                status: "cancelled" as const,
                cancelled_at: nowIso,
                review_note:
                  wasApproved
                    ? `${r.review_note ? `${r.review_note} | ` : ""}Approved earlier | Cancelled: ${
                        reason || "Cancelled by employee"
                      }`
                    : reason || r.review_note,
              }
            : r
        );
        saveDemoRequests(updated);

        let reversedDays = 0;
        if (
          wasApproved &&
          targetReq &&
          !isUnpaidLeaveCategory(targetReq.leave_types?.code, (targetReq.leave_types as any)?.is_paid)
        ) {
          const cat = normalizeLeaveCategoryCode(targetReq.leave_types?.code);
          reversedDays = Number(targetReq.total_days || 0);
          appendDemoLedgerEntry({
            dedupeKey: `leave_cancel_reversal:${requestId}`,
            organizationId: targetReq.organization_id,
            employeeId: targetReq.employee_id,
            leaveTypeId: targetReq.leave_type_id,
            leaveTypeCode: cat,
            entryType: "cancellation_reversal",
            canonicalType: "reversal",
            delta: reversedDays,
            balanceBefore: 0,
            balanceAfter: 0,
            requestId,
            leaveRequestId: requestId,
            fromDate: targetReq.start_date,
            toDate: targetReq.end_date,
            days: reversedDays,
            reasonCode: "LEAVE_CANCELLED",
            operationId: `leave:${requestId}`,
            effectiveDate: targetReq.start_date,
            postedDate: nowIso.slice(0, 10),
            reason: reason || "Cancelled by employee",
            recordedAt: nowIso,
          });
        }

        return {
          success: true,
          reversed_days: reversedDays,
          message: "Leave cancelled successfully",
        };
      }

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}

      const res = await fetch("/api/leave/requests", {
        method: "PATCH",
        headers,
        body: JSON.stringify({ requestId, reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to cancel leave request");
      }
      return data;
    },
    onSuccess: (data: any, vars: any) => {
      queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
      queryClient.invalidateQueries({ queryKey: ["leave-balances"] });
      queryClient.invalidateQueries({ queryKey: ["leave-ledger"] });
      queryClient.invalidateQueries({ queryKey: ["attendance"] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
      if (Number(data?.reversed_days || 0) > 0) {
        toast.success(`Leave cancelled & ${data.reversed_days}d restored to balance`);
      } else {
        toast.success("Leave cancelled successfully");
      }

      fetch("/api/leave/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "cancelled",
          requestId: vars.requestId,
          reason: vars.reason,
        }),
      }).catch(() => {});
    },
    onError: (err: any) => {
      toast.error(err.message || "Failed to cancel leave");
    },
  });
}

export function useHRAssignLeave() {
  const supabase = createClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      employeeIds,
      leaveTypeId,
      startDate,
      endDate,
      dayPart = "full",
      reason = "",
      overrideBalance = false,
    }: {
      employeeIds: string[];
      leaveTypeId: string;
      startDate: string;
      endDate: string;
      dayPart?: "full" | "first_half" | "second_half";
      reason?: string;
      overrideBalance?: boolean;
    }) => {
      const { data, error } = await (supabase.rpc as any)("hr_assign_leave", {
        p_employee_ids: employeeIds,
        p_leave_type_id: leaveTypeId,
        p_start_date: startDate,
        p_end_date: endDate,
        p_day_part: dayPart,
        p_reason: reason,
        p_override_balance: overrideBalance,
      });
      if (error && isDemoModeEnabled()) {
        return { success: true };
      }
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["leave-requests"] });
      queryClient.invalidateQueries({ queryKey: ["leave-balances"] });
      queryClient.invalidateQueries({ queryKey: ["leave-ledger"] });
      toast.success("Leave assigned successfully");
    },
    onError: (err: any) => {
      toast.error(err.message || "Failed to assign leave");
    },
  });
}

export function useHRAdjustBalance() {
  const supabase = createClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      employeeId,
      leaveTypeId,
      amount,
      reason,
    }: {
      employeeId: string;
      leaveTypeId: string;
      amount: number;
      reason: string;
    }) => {
      if (isDemoModeEnabled()) {
        const cachedTypes = (queryClient.getQueryData(["leave-types"]) as LeaveType[] | undefined) || [];
        const lt =
          cachedTypes.find((t) => t.id === leaveTypeId) ||
          mockLeaveTypes.find((t) => t.id === leaveTypeId);
        const cat = normalizeLeaveCategoryCode(lt?.code || "EL");
        if (isUnpaidLeaveCategory(cat, lt?.is_paid)) {
          throw new Error("Unpaid leave tracks usage only and cannot hold an adjustable paid balance.");
        }
        const nowIso = new Date().toISOString();
        const key = `hr_adj_${employeeId}_${cat}_${Date.now()}`;
        const item: DemoAdjustmentItem = {
          id: key,
          organization_id: "00000000-0000-0000-0000-000000000001",
          employee_id: employeeId,
          leave_type_id: leaveTypeId,
          leave_type_code: cat,
          amount: Number(amount),
          reason,
          adjusted_by: "hr-admin",
          idempotency_key: key,
          created_at: nowIso,
        };
        saveDemoAdjustments([item, ...getDemoAdjustments()]);
        appendDemoLedgerEntry({
          dedupeKey: key,
          organizationId: item.organization_id,
          employeeId,
          leaveTypeId,
          leaveTypeCode: cat,
          entryType: "adjustment",
          canonicalType: "adjustment",
          delta: Number(amount),
          balanceBefore: 0,
          balanceAfter: 0,
          days: Math.abs(Number(amount)),
          reasonCode: "HR_MANUAL_ADJUSTMENT",
          operationId: `adj:${key}`,
          effectiveDate: nowIso.slice(0, 10),
          postedDate: nowIso.slice(0, 10),
          reason,
          recordedAt: nowIso,
        });
        return { success: true };
      }

      const { data, error } = await (supabase.rpc as any)("hr_adjust_balance", {
        p_employee_id: employeeId,
        p_leave_type_id: leaveTypeId,
        p_amount: amount,
        p_reason: reason,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_data: any, vars: any) => {
      queryClient.invalidateQueries({ queryKey: ["leave-balances"] });
      queryClient.invalidateQueries({ queryKey: ["leave-ledger"] });
      toast.success("Leave balance adjusted successfully");

      fetch("/api/leave/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "adjusted",
          targetEmployeeId: vars.employeeId,
          amount: vars.amount,
          reason: vars.reason,
        }),
      }).catch(() => {});
    },
    onError: (err: any) => {
      toast.error(err.message || "Failed to adjust balance");
    },
  });
}

export function useDeclareCompanyDayOff() {
  const supabase = createClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      date,
      title,
      departmentId,
    }: {
      date: string;
      title: string;
      departmentId?: string | null;
    }) => {
      const { data, error } = await (supabase.rpc as any)("declare_company_day_off", {
        p_date: date,
        p_title: title,
        p_department_id: departmentId || undefined,
      });
      if (error && isDemoModeEnabled()) {
        return { success: true };
      }
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["company-days-off"] });
      queryClient.invalidateQueries({ queryKey: ["holidays"] });
      toast.success("Company day off declared successfully");
    },
    onError: (err: any) => {
      toast.error(err.message || "Failed to declare company day off");
    },
  });
}

const POLICY_STORAGE_KEY = "remotehr_zenxea_policy_config";

function readClientPolicyCache(): ZenXeaPolicyConfig | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(POLICY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, parsed);
  } catch {
    return null;
  }
}

function writeClientPolicyCache(config: ZenXeaPolicyConfig) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(POLICY_STORAGE_KEY, JSON.stringify(config));
  } catch {}
}

export function useZenXeaPolicyConfig() {
  const supabase = createClient();
  return useQuery<ZenXeaPolicyConfig>({
    queryKey: ["zenxea-policy-config"],
    queryFn: async () => {
      const localCached = readClientPolicyCache();
      if (isDemoModeEnabled()) {
        return localCached || DEFAULT_ZENXEA_POLICY_CONFIG;
      }

      const headers: Record<string, string> = {};
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}
      const res = await fetch("/api/leave/policy-settings", { headers, cache: "no-store" });
      if (!res.ok) return localCached || DEFAULT_ZENXEA_POLICY_CONFIG;
      const json = await res.json().catch(() => ({}));
      const serverConfig = (json.config || DEFAULT_ZENXEA_POLICY_CONFIG) as ZenXeaPolicyConfig;

      if (
        localCached?.updatedAt &&
        (!serverConfig.updatedAt || localCached.updatedAt > serverConfig.updatedAt)
      ) {
        return localCached;
      }
      return serverConfig;
    },
  });
}

export function useUpdateZenXeaPolicyConfig() {
  const supabase = createClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (patch: Partial<ZenXeaPolicyConfig>) => {
      const nextLocal = mergeZenXeaPolicyConfig(
        readClientPolicyCache() || DEFAULT_ZENXEA_POLICY_CONFIG,
        {
          ...patch,
          updatedAt: new Date().toISOString(),
        }
      );

      if (isDemoModeEnabled()) {
        writeClientPolicyCache(nextLocal);
        return nextLocal;
      }

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}
      const res = await fetch("/api/leave/policy-settings", {
        method: "PUT",
        headers,
        body: JSON.stringify(patch),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = String(json.error || "");
        if (/permission denied|audit_logs|schema cache|does not exist/i.test(errMsg)) {
          writeClientPolicyCache(nextLocal);
          return nextLocal;
        }
        throw new Error(json.error || "Failed to update Zen Xea policy rules");
      }
      const savedConfig = (json.config || nextLocal) as ZenXeaPolicyConfig;
      writeClientPolicyCache(savedConfig);
      return savedConfig;
    },
    onSuccess: (savedConfig) => {
      queryClient.setQueryData(["zenxea-policy-config"], savedConfig);
      queryClient.invalidateQueries({ queryKey: ["zenxea-policy-config"] });
      queryClient.invalidateQueries({ queryKey: ["leave-balances"] });
      queryClient.invalidateQueries({ queryKey: ["late-arrivals"] });
    },
    onError: (err: any) => {
      toast.error(err.message || "Failed to update policy settings");
    },
  });
}

export function useLeaveLedger(employeeId?: string | null) {
  const supabase = createClient();
  const queryClient = useQueryClient();
  return useQuery<LeaveLedgerRecord[]>({
    queryKey: ["leave-ledger", employeeId || "self"],
    queryFn: async () => {
      if (isDemoModeEnabled()) {
        const identity = await resolveDemoSessionIdentity(supabase);
        const curYear = new Date().getFullYear();
        const storedReqs = getDemoRequests();
        const storedAdjs = getDemoAdjustments();
        const storedLedger = getDemoLedger();

        const targetEmpIds = new Set<string>();
        if (employeeId) {
          targetEmpIds.add(employeeId);
        } else {
          targetEmpIds.add(identity.userId);
          for (const u of getStoredUsers()) {
            if (u?.id) targetEmpIds.add(u.id);
          }
          for (const r of storedReqs) {
            if (r.employee_id) targetEmpIds.add(r.employee_id);
          }
          for (const a of storedAdjs) {
            if (a.employee_id) targetEmpIds.add(a.employee_id);
          }
        }

        // Normalize legacy emp-* demo records to target employeeId when viewing self ledger
        const normalizedReqs = storedReqs.map((r) =>
          employeeId &&
          employeeId === identity.userId &&
          r.employee_id?.startsWith("emp-")
            ? { ...r, employee_id: employeeId }
            : r
        );
        const normalizedAdjs = storedAdjs.map((a) =>
          employeeId &&
          employeeId === identity.userId &&
          a.employee_id?.startsWith("emp-")
            ? { ...a, employee_id: employeeId }
            : a
        );
        const normalizedExisting = storedLedger.map((e) =>
          employeeId &&
          employeeId === identity.userId &&
          e.employeeId?.startsWith("emp-")
            ? { ...e, employeeId }
            : e
        );

        const baseBalances = Array.from(targetEmpIds).flatMap((empId) =>
          mockLeaveTypes.map((lt) => ({
            id: `bal-${empId}-${lt.code}`,
            organization_id: "00000000-0000-0000-0000-000000000001",
            employee_id: empId,
            leave_type_id: lt.id,
            allocated: 12,
            carried_forward: 0,
            adjusted: 0,
            used: 0,
            period_start: `${curYear}-01-01`,
            leave_types: lt,
          }))
        );

        return deriveLeaveLedgerFromState({
          balances: baseBalances,
          requests: normalizedReqs,
          adjustments: normalizedAdjs,
          existingEntries: normalizedExisting,
          employeeId: employeeId || null,
        });
      }

      const headers: Record<string, string> = {};
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}
      const qs = employeeId ? `&employeeId=${encodeURIComponent(employeeId)}` : "";
      const res = await fetch(`/api/leave/requests?view=ledger${qs}`, {
        headers,
        cache: "no-store",
      });
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        if (Array.isArray(json.entries)) {
          return json.entries as LeaveLedgerRecord[];
        }
      }

      // Final client-side fallback using cached balances & requests if server ledger was restricted
      const cachedBals =
        (queryClient.getQueryData(["leave-balances", employeeId || null, employeeId ? "self" : "all", null]) as LeaveBalance[] | undefined) ||
        (queryClient.getQueryData(["leave-balances", null, "all", null]) as LeaveBalance[] | undefined) ||
        [];
      const cachedReqs =
        (queryClient.getQueryData(["leave-requests", "all", "all", null]) as LeaveRequest[] | undefined) ||
        [];
      if (cachedBals.length > 0 || cachedReqs.length > 0) {
        return deriveLeaveLedgerFromState({
          balances: cachedBals,
          requests: cachedReqs,
          employeeId: employeeId || null,
        });
      }
      return [];
    },
  });
}

export interface LateArrivalsPayload {
  local_month: string;
  timezone: string;
  grace_threshold_minutes: number;
  monthly_grace_allowance: number;
  grace_used_count: number;
  grace_remaining: number;
  auto_leave_deduction_enabled: boolean;
  events: LateArrivalEventRecord[];
}

export function useLateArrivals(scope: "self" | "organization" = "self") {
  const supabase = createClient();
  return useQuery<LateArrivalsPayload | null>({
    queryKey: ["late-arrivals", scope],
    queryFn: async () => {
      if (isDemoModeEnabled()) return null;
      const headers: Record<string, string> = {};
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}
      const res = await fetch(`/api/attendance/late-arrivals?scope=${scope}`, {
        headers,
        cache: "no-store",
      });
      if (!res.ok) return null;
      return (await res.json()) as LateArrivalsPayload;
    },
  });
}

export function useReviewLateArrival() {
  const supabase = createClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      eventId: string;
      hrReviewStatus: "pending" | "approved" | "excused" | "flagged";
      hrReviewNotes: string;
    }) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}
      const res = await fetch("/api/attendance/late-arrivals", {
        method: "PATCH",
        headers,
        body: JSON.stringify(input),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || "Failed to save HR review");
      }
      return json;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["late-arrivals"] });
      toast.success("HR review saved for late-arrival event");
    },
    onError: (err: any) => {
      toast.error(err.message || "Failed to save HR review");
    },
  });
}

export interface HrLeaveEmployeeOption {
  id: string;
  full_name: string;
  email: string;
  status?: string | null;
  role?: string | null;
}

const INACTIVE_EMP_STATUSES = new Set([
  "inactive",
  "deactivated",
  "suspended",
  "terminated",
]);

function normalizeHrEmployeeRows(rows: any[]): HrLeaveEmployeeOption[] {
  const seen = new Set<string>();
  const out: HrLeaveEmployeeOption[] = [];
  for (const row of rows || []) {
    const id = String(row?.id || "").trim();
    if (!id || seen.has(id)) continue;
    const status = String(row?.status || "active").trim().toLowerCase();
    if (INACTIVE_EMP_STATUSES.has(status)) continue;
    seen.add(id);
    const email = String(row?.email || "").trim();
    const fullName = String(row?.full_name || row?.name || email || "Employee").trim();
    out.push({
      id,
      full_name: fullName,
      email,
      status: row?.status || "active",
      role: row?.role || null,
    });
  }
  return out.sort((a, b) => a.full_name.localeCompare(b.full_name));
}

export async function fetchHrOrganizationEmployees(params: {
  supabase: ReturnType<typeof createClient>;
  organizationId?: string | null;
}): Promise<HrLeaveEmployeeOption[]> {
  const { supabase, organizationId } = params;

  if (isDemoModeEnabled()) {
    const stored = normalizeHrEmployeeRows(
      getStoredUsers().map((u) => ({
        id: u.id,
        full_name: u.name,
        email: u.email,
        status: u.status,
        role: u.role,
      }))
    );
    if (stored.length > 0) return stored;
  }

  let apiErrorMessage: string | null = null;
  if (typeof fetch === "function") {
    try {
      const headers: Record<string, string> = {};
      if (organizationId) {
        headers["x-organization-id"] = organizationId;
      }
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.access_token) {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      } catch {}

      const res = await fetch("/api/employees", {
        headers,
        cache: "no-store",
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(json?.employees)) {
        return normalizeHrEmployeeRows(json.employees);
      }
      apiErrorMessage =
        json?.error || `Failed to load organization employees (${res.status}).`;
    } catch (err: any) {
      apiErrorMessage = err?.message || "Failed to reach employees API.";
    }
  }

  // Fallback to direct org-scoped query only if API unavailable or unauthorized via fetch mock
  try {
    let q = (supabase as any)
      .from("employees")
      .select("id, full_name, email, status, organization_id")
      .order("full_name");
    if (organizationId && typeof q.eq === "function") {
      q = q.eq("organization_id", organizationId);
    }
    const { data, error } = await q;
    if (!error && Array.isArray(data) && data.length > 0) {
      return normalizeHrEmployeeRows(data);
    }
    if (error && !apiErrorMessage) {
      apiErrorMessage = error.message;
    }
  } catch (err: any) {
    if (!apiErrorMessage) {
      apiErrorMessage = err?.message || "Failed to load employees.";
    }
  }

  if (apiErrorMessage) {
    throw new Error(apiErrorMessage);
  }
  return [];
}

export function useHrLeaveEmployees(
  organizationId?: string | null,
  enabled = true
) {
  const supabase = createClient();
  return useQuery<HrLeaveEmployeeOption[]>({
    queryKey: ["hr-leave-employees", organizationId || "default"],
    enabled,
    queryFn: () => fetchHrOrganizationEmployees({ supabase, organizationId }),
  });
}
