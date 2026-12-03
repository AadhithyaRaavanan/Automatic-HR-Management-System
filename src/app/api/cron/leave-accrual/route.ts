import { NextRequest, NextResponse } from "next/server";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import { notify } from "@/features/notifications/notify";
import { getEmployeeWorkDate } from "@/lib/date/timezone";
import {
  insertAuditLogSafe,
  loadZenXeaPolicyConfig,
  normalizeOrgRecordUuid,
  ZenXeaPolicyConfig,
} from "@/features/leave/policy-config";
import {
  computeMonthlyAccrualCredit,
  normalizeLeaveCategoryCode,
  recordLeaveLedgerEntry,
} from "@/features/leave/zenxea-leave-engine";

export const dynamic = "force-dynamic";

function isMissingColumnError(err: any): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  return (
    code === "PGRST204" ||
    code === "42703" ||
    /column .* does not exist|schema cache/i.test(msg)
  );
}

async function fetchActiveEmployeesSafe(db: any): Promise<any[]> {
  const selectCandidates = [
    "id, organization_id, full_name, email, timezone, hire_date, joining_date, status",
    "id, organization_id, full_name, email, timezone, hire_date, status",
    "id, organization_id, full_name, email, timezone, status",
    "id, organization_id, full_name, email, status",
  ];
  for (const cols of selectCandidates) {
    const res = await db.from("employees").select(cols).eq("status", "active");
    if (!res?.error) return (res?.data || []) as any[];
    if (!isMissingColumnError(res.error)) return [];
  }
  return [];
}

/**
 * Monthly Leave Accrual & Cap Automation Engine
 * - Runs per organization and per employee local timezone (no hardcoded orgId or server month).
 * - Keeps EL, CL, SL strictly separate (1 day/month = 12 days/year each, 36 days/year total).
 * - Enforces EL 45-day maximum accumulation cap & configurable 12-month eligibility handling.
 * - Enforces idempotency via immutable audit_logs & balance ledger entries.
 */
export async function POST(request: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = request.headers.get("authorization");
    const secretHeader = request.headers.get("x-cron-secret");

    if (cronSecret) {
      const isAuthorized =
        authHeader === `Bearer ${cronSecret}` || secretHeader === cronSecret;
      if (!isAuthorized) {
        return NextResponse.json({ error: "Unauthorized cron execution" }, { status: 401 });
      }
    }

    const db = (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;

    const [employees, leaveTypesRes, hrUsersRes] = await Promise.all([
      fetchActiveEmployeesSafe(db),
      db
        .from("leave_types")
        .select("id, organization_id, code, name, is_active")
        .in("code", ["EL", "PL", "CL", "SL"]),
      db
        .from("organization_members")
        .select("user_id, organization_id")
        .in("role", ["hr", "admin"])
        .eq("status", "active"),
    ]);

    const leaveTypes = ((leaveTypesRes?.data || []) as any[]).filter(
      (lt) => lt.is_active !== false
    );
    const hrUsers = (hrUsersRes?.data || []) as any[];

    if (employees.length === 0 || leaveTypes.length === 0) {
      return NextResponse.json({
        message: "No active employees or leave types found",
        processed_credits: 0,
      });
    }

    const policyCache = new Map<string, ZenXeaPolicyConfig>();
    const getOrgPolicy = async (orgId: string) => {
      if (!policyCache.has(orgId)) {
        policyCache.set(orgId, await loadZenXeaPolicyConfig(db, orgId));
      }
      return policyCache.get(orgId)!;
    };

    const now = new Date();
    let processedCount = 0;
    let skippedCount = 0;
    let cappedCount = 0;
    const creditedEmployeeIds: string[] = [];

    for (const emp of employees) {
      const orgId = normalizeOrgRecordUuid(emp.organization_id);
      const policy = await getOrgPolicy(orgId);
      const effectiveTz =
        emp.timezone && emp.timezone !== "UTC" ? emp.timezone : "Asia/Kolkata";
      const referenceLocalDate = getEmployeeWorkDate(effectiveTz, now);
      const yearMonth = referenceLocalDate.slice(0, 7);
      const curYear = referenceLocalDate.slice(0, 4);
      const periodStart = `${curYear}-01-01`;
      const periodEnd = `${curYear}-12-31`;
      const empJoinStr = emp.joining_date || emp.hire_date || null;

      // Match leave types scoped to employee's org (or global fallback types)
      const orgTypes = leaveTypes.filter(
        (lt) => !lt.organization_id || normalizeOrgRecordUuid(lt.organization_id) === orgId
      );
      const typesForEmployee = orgTypes.length > 0 ? orgTypes : leaveTypes;

      // Deduplicate canonical categories so EL & legacy PL don't double-credit
      const seenCategories = new Set<string>();
      for (const lt of typesForEmployee) {
        const canonicalCode = normalizeLeaveCategoryCode(lt.code);
        if (!["EL", "CL", "SL"].includes(canonicalCode) || seenCategories.has(canonicalCode)) {
          continue;
        }
        seenCategories.add(canonicalCode);

        const dedupeKey = `leave_accrual_${emp.id}_${canonicalCode}_${yearMonth}`;

        // Idempotency check against audit_logs
        try {
          const { data: existingAudit } = await db
            .from("audit_logs")
            .select("id")
            .eq("action", "LEAVE_MONTHLY_ACCRUED")
            .eq("table_name", "leave_balances")
            .eq("record_id", emp.id)
            .contains("new_data", { dedupe_key: dedupeKey })
            .maybeSingle();

          if (existingAudit) {
            skippedCount++;
            continue;
          }
        } catch {}

        // Fetch existing annual balance row for this category strictly separately
        let { data: bal } = await db
          .from("leave_balances")
          .select("*")
          .eq("employee_id", emp.id)
          .eq("leave_type_id", lt.id)
          .eq("period_start", periodStart)
          .eq("period_end", periodEnd)
          .maybeSingle();

        const currentAllocated = Number(bal?.allocated || 0);
        const currentCarriedForward = Number(bal?.carried_forward || 0);
        const currentAdjusted = Number(bal?.adjusted || 0);
        const currentUsed = Number(bal?.used || 0);

        const accrualEval = computeMonthlyAccrualCredit({
          categoryCode: canonicalCode,
          currentAllocated,
          currentCarriedForward,
          currentAdjusted,
          currentUsed,
          joiningDate: empJoinStr,
          referenceLocalDate,
          config: policy,
        });

        if (accrualEval.blockedByServiceEligibility || accrualEval.credit <= 0) {
          if (accrualEval.cappedByElMax) {
            cappedCount++;
            await recordLeaveLedgerEntry(db, {
              dedupeKey: `leave_accrual_cap_${emp.id}_${canonicalCode}_${yearMonth}`,
              organizationId: orgId,
              employeeId: emp.id,
              leaveBalanceId: bal?.id || null,
              leaveTypeId: lt.id,
              leaveTypeCode: canonicalCode,
              entryType: "cap_skip",
              delta: 0,
              balanceBefore: Math.max(
                0,
                currentCarriedForward + currentAllocated + currentAdjusted - currentUsed
              ),
              balanceAfter: Math.max(
                0,
                currentCarriedForward + currentAllocated + currentAdjusted - currentUsed
              ),
              actorId: emp.id,
              reason: accrualEval.reason,
              metadata: { year_month: yearMonth, timezone: effectiveTz },
            });
          } else {
            skippedCount++;
          }
          continue;
        }

        const nextAllocated = Number((currentAllocated + accrualEval.credit).toFixed(2));
        const availBefore = Math.max(
          0,
          currentCarriedForward + currentAllocated + currentAdjusted - currentUsed
        );
        const availAfter = availBefore + accrualEval.credit;
        const nowIso = now.toISOString();

        if (!bal) {
          const { data: newBal } = await db
            .from("leave_balances")
            .insert({
              organization_id: orgId,
              employee_id: emp.id,
              leave_type_id: lt.id,
              period_start: periodStart,
              period_end: periodEnd,
              allocated: accrualEval.credit,
              used: 0,
              carried_forward: 0,
              adjusted: 0,
            })
            .select()
            .single();
          bal = newBal;
        } else {
          const updateRes = await db
            .from("leave_balances")
            .update({ allocated: nextAllocated, updated_at: nowIso })
            .eq("id", bal.id);
          if (updateRes?.error && isMissingColumnError(updateRes.error)) {
            await db
              .from("leave_balances")
              .update({ allocated: nextAllocated })
              .eq("id", bal.id);
          }
        }

        await insertAuditLogSafe(db, {
          organization_id: orgId,
          actor_id: emp.id,
          action: "LEAVE_MONTHLY_ACCRUED",
          table_name: "leave_balances",
          record_id: emp.id,
          old_data: { leave_type: canonicalCode, prev_allocated: currentAllocated },
          new_data: {
            leave_type: canonicalCode,
            amount: accrualEval.credit,
            year_month: yearMonth,
            timezone: effectiveTz,
            capped_by_el_max: accrualEval.cappedByElMax,
            flagged_service_eligibility: accrualEval.flaggedServiceEligibility,
            dedupe_key: dedupeKey,
            accrued_at: nowIso,
          },
        });

        await recordLeaveLedgerEntry(db, {
          dedupeKey,
          organizationId: orgId,
          employeeId: emp.id,
          leaveBalanceId: bal?.id || null,
          leaveTypeId: lt.id,
          leaveTypeCode: canonicalCode,
          entryType: "accrual",
          delta: accrualEval.credit,
          balanceBefore: availBefore,
          balanceAfter: availAfter,
          actorId: emp.id,
          reason: accrualEval.reason,
          metadata: {
            year_month: yearMonth,
            timezone: effectiveTz,
            capped_by_el_max: accrualEval.cappedByElMax,
          },
        });

        try {
          const adjPayload = {
            organization_id: orgId,
            employee_id: emp.id,
            leave_type_id: lt.id,
            adjusted_by: emp.id,
            amount: accrualEval.credit,
            reason: `Monthly ${canonicalCode} allocation for ${yearMonth}`,
            idempotency_key: dedupeKey,
          };
          const adjRes = await db.from("leave_balance_adjustments").insert(adjPayload);
          if (adjRes?.error && isMissingColumnError(adjRes.error)) {
            const { idempotency_key: _omit, ...fallback } = adjPayload;
            await db.from("leave_balance_adjustments").insert(fallback);
          }
        } catch {}

        processedCount++;
        if (!creditedEmployeeIds.includes(emp.id)) {
          creditedEmployeeIds.push(emp.id);
        }
      }
    }

    if (creditedEmployeeIds.length > 0) {
      await notify({
        userIds: creditedEmployeeIds,
        type: "policy_update",
        typeGroup: "leave",
        title: "Monthly Leave Credit Applied",
        body: `Your monthly leave credits (EL, CL, SL) have been processed under Zen Xea policy rules.`,
        link: "/leave",
        entityType: "leave_balances",
      });
    }

    const hrUserIds = hrUsers.map((h: any) => h.user_id).filter(Boolean);
    if (hrUserIds.length > 0) {
      await notify({
        userIds: hrUserIds,
        type: "reminder",
        typeGroup: "leave",
        title: "Monthly Leave Accrual Completed",
        body: `Leave accrual finished: ${processedCount} credits applied, ${cappedCount} capped at 45d EL limit, ${skippedCount} skipped/deduped.`,
        link: "/hr/leave",
        entityType: "leave_balances",
      });
    }

    return NextResponse.json({
      success: true,
      processed_credits: processedCount,
      capped_by_el_max: cappedCount,
      skipped_or_deduped: skippedCount,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Internal server error during leave automation." },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return POST(request);
}
