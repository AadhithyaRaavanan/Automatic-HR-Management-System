import "server-only";

import { getAdminClient } from "@/lib/supabase/admin";
import { getHrUsers } from "@/features/notifications/recipients";
import { calculateEmployeePayroll } from "@/features/payroll/engine";
import {
  computePayrollInputFingerprint,
  upsertPayrollDraftSnapshot,
} from "@/features/payroll/persistence";
import {
  listOrgPayrollDirectory,
  loadEmployeePayrollInput,
} from "./payroll-data-loader";
import { notifyPayrollTransition } from "./payroll-notifications";

export interface ScheduledDraftJobOptions {
  db?: any;
  monthKey?: string;
  enabled?: boolean;
  organizationId?: string;
}

export interface ScheduledEmployeeDraftResult {
  employeeId: string;
  ok: boolean;
  action: "upserted" | "skipped_finalized" | "error";
  status?: string;
  error?: string;
}

export function isPayrollSchedulerEnabled(explicitEnabled?: boolean): boolean {
  if (typeof explicitEnabled === "boolean") return explicitEnabled;
  return process.env.PAYROLL_AUTO_DRAFT_ENABLED !== "false";
}

/**
 * Resolves the previous completed payroll month in Asia/Kolkata (after monthly cutoff).
 */
export function resolveDefaultCutoffMonthKey(now = new Date()): string {
  const kolkata = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  let year = kolkata.getFullYear();
  let month = kolkata.getMonth(); // 0-based current month => previous 1-based month!
  if (month === 0) {
    month = 12;
    year -= 1;
  }
  return `${year}-${String(month).padStart(2, "0")}`;
}

/**
 * Scheduled monthly payroll draft generation job.
 * - Toggleable via PAYROLL_AUTO_DRAFT_ENABLED or options.enabled.
 * - Isolates failures per employee so one error never blocks valid drafts for peers.
 * - Idempotent across retries (never double-consumes leave or overwrites APPROVED/PAID runs).
 */
export async function runScheduledMonthlyPayrollDrafts(
  options: ScheduledDraftJobOptions = {}
): Promise<{
  skipped: boolean;
  reason?: string;
  monthKey: string;
  orgsProcessed: number;
  employeesProcessed: number;
  employeesSucceeded: number;
  employeesFailed: number;
  results: ScheduledEmployeeDraftResult[];
}> {
  const monthKey = options.monthKey || resolveDefaultCutoffMonthKey();

  if (!isPayrollSchedulerEnabled(options.enabled)) {
    return {
      skipped: true,
      reason: "PAYROLL_AUTO_DRAFT_DISABLED",
      monthKey,
      orgsProcessed: 0,
      employeesProcessed: 0,
      employeesSucceeded: 0,
      employeesFailed: 0,
      results: [],
    };
  }

  const db = options.db || (getAdminClient() as any);

  let orgQuery = db
    .from("organizations")
    .select("id, name, status")
    .in("status", ["active", "trial"]);

  if (options.organizationId) {
    orgQuery = orgQuery.eq("id", options.organizationId);
  }

  const { data: orgs, error: orgErr } = await orgQuery;
  if (orgErr) {
    throw new Error(orgErr.message || "Failed to query active organizations for payroll drafts.");
  }

  const results: ScheduledEmployeeDraftResult[] = [];
  let orgsProcessed = 0;

  for (const org of orgs || []) {
    orgsProcessed++;
    const orgId = String(org.id);
    const hrUserIds = await getHrUsers(orgId).catch(() => [] as string[]);

    let directoryEmployees: Array<{ employeeId: string }> = [];
    try {
      const dir = await listOrgPayrollDirectory(db, orgId);
      if (dir.migrationPending) continue;
      directoryEmployees = dir.employees;
    } catch {
      continue;
    }

    for (const emp of directoryEmployees) {
      try {
        const loaded = await loadEmployeePayrollInput({
          db,
          organizationId: orgId,
          employeeId: emp.employeeId,
          monthKey,
        });

        const calculation = calculateEmployeePayroll(loaded.input);
        const inputFingerprint = computePayrollInputFingerprint(loaded.input);

        const upsertRes = await upsertPayrollDraftSnapshot({
          db,
          organizationId: orgId,
          actorId: hrUserIds[0] || emp.employeeId,
          calculation,
          inputFingerprint,
          paymentMethod: loaded.paymentMethod,
          maskedPaymentDestination: loaded.maskedPaymentDestination,
        });

        if (!upsertRes.ok) {
          if (upsertRes.code === "SNAPSHOT_IMMUTABLE") {
            results.push({
              employeeId: emp.employeeId,
              ok: true,
              action: "skipped_finalized",
            });
          } else {
            results.push({
              employeeId: emp.employeeId,
              ok: false,
              action: "error",
              error: upsertRes.error,
            });
          }
          continue;
        }

        if (upsertRes.data.status === "NEEDS_REVIEW") {
          await notifyPayrollTransition({
            organizationId: orgId,
            run: upsertRes.data,
            hrUserIds,
          });
        }

        results.push({
          employeeId: emp.employeeId,
          ok: true,
          action: "upserted",
          status: upsertRes.data.status,
        });
      } catch (empErr: any) {
        // Isolate error per employee; log audit exception without halting peer employees
        try {
          await db.from("payroll_audit_logs").insert({
            organization_id: orgId,
            employee_id: emp.employeeId,
            payroll_month: monthKey,
            action: "SCHEDULED_DRAFT_ERROR",
            details: { message: empErr?.message || "Unexpected calculation failure" },
          });
        } catch {}

        results.push({
          employeeId: emp.employeeId,
          ok: false,
          action: "error",
          error: empErr?.message || "Unexpected calculation failure",
        });
      }
    }
  }

  return {
    skipped: false,
    monthKey,
    orgsProcessed,
    employeesProcessed: results.length,
    employeesSucceeded: results.filter((r) => r.ok).length,
    employeesFailed: results.filter((r) => !r.ok).length,
    results,
  };
}
