import { NextRequest, NextResponse } from "next/server";
import {
  resolveTenantCaller,
  verifyTargetEmployeeInOrg,
} from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import { calculateEmployeePayroll } from "@/features/payroll/engine";
import {
  computePayrollInputFingerprint,
  createPayrollRevision,
  detectStalePayrollInputs,
  getLatestRunForMonth,
  getPriorPaidRunsForMonth,
  transitionPayrollRunStatus,
  upsertPayrollDraftSnapshot,
} from "@/features/payroll/persistence";
import {
  computePostPaymentRevisionDelta,
  isPayslipPublishedToEmployee,
} from "@/features/payroll/mock-data";
import {
  buildPayrollMonthOverview,
  enrichPayrollExceptions,
  isMissingPayrollTableError,
  listOrgPayrollDirectory,
  loadEmployeePayrollInput,
  summarizePayrollOverviewRow,
} from "@/features/payroll/server/payroll-data-loader";
import { initiatePayrollPayout } from "@/features/payroll/server/payout-reconciliation";
import { notifyPayrollTransition } from "@/features/payroll/server/payroll-notifications";
import {
  createDevDemoRevision,
  getOrComputeDevDemoRunState,
  isDemoEmployeeId,
  isLocalDevDemoPayrollAllowed,
  listDevDemoDirectoryEmployees,
  listDevDemoPriorPaidRuns,
  listDevDemoRunHistory,
  transitionDevDemoRunStatus,
  upsertDevDemoRun,
} from "@/features/payroll/server/dev-demo-store";

export const dynamic = "force-dynamic";

const MONTH_REGEX = /^\d{4}-\d{2}$/;

function formatRevisionList(rows: any[]) {
  return (rows || []).map((r: any) => {
    const bd =
      r.calculation_breakdown && typeof r.calculation_breakdown === "object"
        ? r.calculation_breakdown
        : null;
    const monthlySalary =
      Number(bd?.monthlySalary ?? bd?.monthly_salary ?? 0) ||
      (bd?.dailyRate && bd?.divisorDays ? Math.round(Number(bd.dailyRate) * Number(bd.divisorDays)) : 0);
    return {
      id: r.id,
      run_version: Number(r.run_version || 1),
      status: r.status,
      net_pay: Number(r.net_pay || 0),
      gross_pay: Number(r.gross_pay || 0),
      total_deductions: Number(r.total_deductions || 0),
      unpaid_days: Number(r.unpaid_days || 0),
      payable_working_days: Number(r.payable_working_days ?? bd?.payableWorkingDays ?? 0),
      monthly_salary: monthlySalary,
      divisor_days: Number(bd?.divisorDays ?? bd?.calendar?.scheduledWorkingDays ?? 0),
      input_fingerprint: r.input_fingerprint || null,
      revision_reason: r.revision_reason || null,
      payout_reference: r.payout_reference || null,
      paid_at: r.paid_at || null,
      approved_at: r.approved_at || null,
      approved_by: r.approved_by || null,
      created_by: r.created_by || null,
      created_at: r.created_at || null,
      isPublished: isPayslipPublishedToEmployee(r),
    };
  });
}

async function getRunRevisionsForMonth(
  db: any,
  organizationId: string,
  employeeId: string,
  monthKey: string
) {
  try {
    const res = await db
      .from("payroll_runs")
      .select(
        "id, run_version, status, net_pay, gross_pay, total_deductions, unpaid_days, payable_working_days, calculation_breakdown, input_fingerprint, revision_reason, payout_reference, paid_at, approved_at, approved_by, created_by, created_at"
      )
      .eq("organization_id", organizationId)
      .eq("employee_id", employeeId)
      .eq("payroll_month", monthKey)
      .order("run_version", { ascending: false });
    if (res?.error) return [];
    const rows = Array.isArray(res?.data) ? res.data : res?.data ? [res.data] : [];
    return formatRevisionList(rows);
  } catch {
    return [];
  }
}

async function getLatestRunRow(
  db: any,
  organizationId: string,
  employeeId: string,
  monthKey: string
) {
  const res = await db
    .from("payroll_runs")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("employee_id", employeeId)
    .eq("payroll_month", monthKey)
    .order("run_version", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (res?.error && isMissingPayrollTableError(res.error)) {
    return { run: null, migrationPending: true };
  }
  return { run: res?.data || null, migrationPending: false };
}

export async function GET(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin", "hr"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  const { searchParams } = new URL(request.url);
  const employeeId = String(searchParams.get("employee_id") || "").trim();
  const monthKey = String(searchParams.get("month") || "").trim();

  if (!employeeId || !MONTH_REGEX.test(monthKey)) {
    return NextResponse.json(
      { error: "Valid employee_id and month (YYYY-MM) are required." },
      { status: 400 }
    );
  }

  if (isLocalDevDemoPayrollAllowed() && isDemoEmployeeId(employeeId)) {
    const demoState = getOrComputeDevDemoRunState({
      organizationId: auth.context.organizationId,
      employeeId,
      monthKey,
    });
    const priorPaid = listDevDemoPriorPaidRuns(employeeId, monthKey, demoState.run?.id);
    const revisionSummary = computePostPaymentRevisionDelta({
      revisedNetPay: demoState.run ? Number(demoState.run.net_pay || 0) : demoState.liveCalculation.netPay,
      priorPaidRuns: priorPaid.map((r) => ({
        net_pay: Number(r.net_pay || 0),
        version: r.run_version,
        status: r.status,
      })),
    });
    return NextResponse.json({
      run: demoState.run,
      migrationPending: false,
      isStale: demoState.isStale,
      liveCalculation: demoState.liveCalculation,
      revisionSummary,
      revisions: formatRevisionList(listDevDemoRunHistory(employeeId, monthKey)),
      exceptions: enrichPayrollExceptions(
        demoState.liveCalculation.exceptions,
        monthKey,
        employeeId
      ),
      paymentMethod: "net_banking",
      maskedPaymentDestination: "Bank on file",
    });
  }

  const targetCheck = await verifyTargetEmployeeInOrg(auth.context, employeeId);
  if (!targetCheck.allowed) {
    return NextResponse.json(
      { error: "Forbidden: Target employee is outside your organization." },
      { status: 403 }
    );
  }

  try {
    const db = getAdminClient() as any;
    const [{ run, migrationPending }, loaded] = await Promise.all([
      getLatestRunRow(db, auth.context.organizationId, employeeId, monthKey),
      loadEmployeePayrollInput({
        db,
        organizationId: auth.context.organizationId,
        employeeId,
        monthKey,
      }),
    ]);

    const liveCalculation = calculateEmployeePayroll(loaded.input);
    const currentFingerprint = computePayrollInputFingerprint(loaded.input);
    const isStale = run
      ? detectStalePayrollInputs(run, currentFingerprint).isStale
      : false;

    const exceptions = enrichPayrollExceptions(
      run && !isStale && Array.isArray(run.exceptions)
        ? (run.exceptions as any)
        : liveCalculation.exceptions,
      monthKey,
      employeeId
    );

    const priorPaidRuns = await getPriorPaidRunsForMonth(
      db,
      auth.context.organizationId,
      employeeId,
      monthKey,
      run?.id
    );
    const revisionSummary = computePostPaymentRevisionDelta({
      revisedNetPay: run ? Number(run.net_pay || 0) : liveCalculation.netPay,
      priorPaidRuns: priorPaidRuns.map((r) => ({
        net_pay: Number(r.net_pay || 0),
        version: r.run_version,
        status: r.status,
      })),
    });

    const revisions = await getRunRevisionsForMonth(
      db,
      auth.context.organizationId,
      employeeId,
      monthKey
    );

    return NextResponse.json({
      run,
      migrationPending,
      isStale,
      liveCalculation,
      revisionSummary,
      revisions,
      exceptions,
      paymentMethod: loaded.paymentMethod,
      maskedPaymentDestination: loaded.maskedPaymentDestination,
    });
  } catch (err: any) {
    if (
      isLocalDevDemoPayrollAllowed() &&
      (isDemoEmployeeId(employeeId) || isMissingPayrollTableError(err))
    ) {
      const demoState = getOrComputeDevDemoRunState({
        organizationId: auth.context.organizationId,
        employeeId,
        monthKey,
      });
      return NextResponse.json({
        run: demoState.run,
        migrationPending: false,
        isStale: demoState.isStale,
        liveCalculation: demoState.liveCalculation,
        exceptions: enrichPayrollExceptions(
          demoState.liveCalculation.exceptions,
          monthKey,
          employeeId
        ),
        paymentMethod: "net_banking",
        maskedPaymentDestination: "Bank on file",
      });
    }
    return NextResponse.json(
      { error: err?.message || "Failed to load payroll run." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin", "hr"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  try {
    const body = await request.json();
    const action = String(body.action || "").trim().toLowerCase();
    const monthKey = String(body.monthKey || body.month || "").trim();
    const employeeId = String(body.employeeId || "").trim();
    const batch = Boolean(body.batch);

    if (!MONTH_REGEX.test(monthKey)) {
      return NextResponse.json(
        { error: "Valid monthKey (YYYY-MM) is required." },
        { status: 400 }
      );
    }

    const db = getAdminClient() as any;

    // 1. Batch Recalculate for all active employees in org
    if (action === "calculate" && batch) {
      const directory = await listOrgPayrollDirectory(db, auth.context.organizationId).catch(() => ({
        employees: [],
        migrationPending: true,
      }));
      if (
        isLocalDevDemoPayrollAllowed() &&
        (directory.migrationPending || directory.employees.length === 0)
      ) {
        const demoEmployees = listDevDemoDirectoryEmployees();
        const results = demoEmployees.map((emp) => {
          const res = upsertDevDemoRun({
            organizationId: auth.context.organizationId,
            employeeId: emp.employeeId,
            monthKey,
            actorId: auth.context.userId,
          });
          return res.ok
            ? {
                employeeId: emp.employeeId,
                fullName: emp.fullName,
                ok: true,
                status: res.run.status,
                netPay: res.run.net_pay,
              }
            : {
                employeeId: emp.employeeId,
                fullName: emp.fullName,
                ok: false,
                error: res.error,
              };
        });
        const overview = demoEmployees.map((emp) => {
          const state = getOrComputeDevDemoRunState({
            organizationId: auth.context.organizationId,
            employeeId: emp.employeeId,
            monthKey,
          });
          return summarizePayrollOverviewRow({
            employee: emp,
            monthKey,
            run: state.run,
            calculation: state.liveCalculation,
          });
        });
        return NextResponse.json({ batch: true, results, overview });
      }
      const results: Array<{
        employeeId: string;
        fullName: string;
        ok: boolean;
        status?: string;
        netPay?: number;
        error?: string;
      }> = [];

      const CHUNK_SIZE = 6;
      for (let i = 0; i < directory.employees.length; i += CHUNK_SIZE) {
        const chunk = directory.employees.slice(i, i + CHUNK_SIZE);
        const chunkResults = await Promise.all(
          chunk.map(async (emp) => {
            try {
              const loaded = await loadEmployeePayrollInput({
                db,
                organizationId: auth.context.organizationId,
                employeeId: emp.employeeId,
                monthKey,
              });
              const calculation = calculateEmployeePayroll(loaded.input);
              const inputFingerprint = computePayrollInputFingerprint(loaded.input);
              const upsertRes = await upsertPayrollDraftSnapshot({
                db,
                organizationId: auth.context.organizationId,
                actorId: auth.context.userId,
                calculation,
                inputFingerprint,
                paymentMethod: loaded.paymentMethod,
                maskedPaymentDestination: loaded.maskedPaymentDestination,
              });

              return upsertRes.ok
                ? {
                    employeeId: emp.employeeId,
                    fullName: emp.fullName,
                    ok: true,
                    status: upsertRes.data.status,
                    netPay: upsertRes.data.net_pay,
                  }
                : {
                    employeeId: emp.employeeId,
                    fullName: emp.fullName,
                    ok: false,
                    error: upsertRes.error,
                  };
            } catch (err: any) {
              return {
                employeeId: emp.employeeId,
                fullName: emp.fullName,
                ok: false,
                error: err?.message || "Calculation failed",
              };
            }
          })
        );
        results.push(...chunkResults);
      }

      const overviewRes = await buildPayrollMonthOverview({
        db,
        organizationId: auth.context.organizationId,
        monthKey,
        employeesOverride: directory.employees,
      }).catch(() => ({ rows: [] }));

      return NextResponse.json({ batch: true, results, overview: overviewRes.rows });
    }

    // 1b. Batch Approve Ready runs for selected/all employees in org
    if (action === "approve" && batch) {
      const targetIds: string[] = Array.isArray(body.employeeIds)
        ? body.employeeIds.map((id: any) => String(id || "").trim()).filter(Boolean)
        : [];
      const directory = await listOrgPayrollDirectory(db, auth.context.organizationId).catch(() => ({
        employees: [],
        migrationPending: true,
      }));
      const targetEmployees =
        targetIds.length > 0
          ? directory.employees.filter((e) => targetIds.includes(e.employeeId))
          : directory.employees;

      const results: Array<{
        employeeId: string;
        fullName: string;
        ok: boolean;
        status?: string;
        code?: string;
        reason?: string;
      }> = [];

      for (const emp of targetEmployees) {
        if (emp.employeeId === auth.context.userId) {
          results.push({
            employeeId: emp.employeeId,
            fullName: emp.fullName,
            ok: false,
            code: "SELF_APPROVAL_FORBIDDEN",
            reason: "Maker-checker separation prohibits approving your own payroll run.",
          });
          continue;
        }
        try {
          const loaded = await loadEmployeePayrollInput({
            db,
            organizationId: auth.context.organizationId,
            employeeId: emp.employeeId,
            monthKey,
          });
          const calculation = calculateEmployeePayroll(loaded.input);
          const inputFingerprint = computePayrollInputFingerprint(loaded.input);
          const existingDraftRes = await getLatestRunForMonth(
            db,
            auth.context.organizationId,
            emp.employeeId,
            monthKey
          );
          if (existingDraftRes.error) {
            results.push({
              employeeId: emp.employeeId,
              fullName: emp.fullName,
              ok: false,
              code: "DB_ERROR",
              reason: existingDraftRes.error.message || "Failed to load existing payroll draft.",
            });
            continue;
          }
          const existingDraft = existingDraftRes.data;
          if (!existingDraft) {
            results.push({
              employeeId: emp.employeeId,
              fullName: emp.fullName,
              ok: false,
              code: "DRAFT_REQUIRED",
              reason: "No calculated draft exists for this employee; calculate payroll before approving.",
            });
            continue;
          }
          if (existingDraft.created_by && existingDraft.created_by === auth.context.userId) {
            results.push({
              employeeId: emp.employeeId,
              fullName: emp.fullName,
              ok: false,
              code: "SELF_APPROVAL_FORBIDDEN",
              reason: "Maker-checker separation prohibits approving a payroll run you created.",
            });
            continue;
          }
          if (existingDraft.status !== "DRAFT" && existingDraft.status !== "NEEDS_REVIEW") {
            results.push({
              employeeId: emp.employeeId,
              fullName: emp.fullName,
              ok: false,
              code: "INVALID_TRANSITION",
              reason: `Payroll run is already ${existingDraft.status} and cannot be batch-approved.`,
            });
            continue;
          }
          if (existingDraft.input_fingerprint !== inputFingerprint) {
            results.push({
              employeeId: emp.employeeId,
              fullName: emp.fullName,
              ok: false,
              code: "STALE_INPUTS",
              reason:
                "Payroll inputs changed since draft was calculated; recalculate before approving.",
            });
            continue;
          }
          const approveRes = await transitionPayrollRunStatus({
            db,
            organizationId: auth.context.organizationId,
            runId: existingDraft.id,
            actorId: auth.context.userId,
            toStatus: "APPROVED",
            currentInputFingerprint: inputFingerprint,
          });
          if (!approveRes.ok) {
            results.push({
              employeeId: emp.employeeId,
              fullName: emp.fullName,
              ok: false,
              code: approveRes.code || "APPROVE_FAILED",
              reason: approveRes.error,
            });
            continue;
          }
          results.push({
            employeeId: emp.employeeId,
            fullName: emp.fullName,
            ok: true,
            status: approveRes.data.status,
          });
        } catch (err: any) {
          results.push({
            employeeId: emp.employeeId,
            fullName: emp.fullName,
            ok: false,
            code: "APPROVE_ERROR",
            reason: err?.message || "Unexpected error during approval.",
          });
        }
      }

      const overviewRes = await buildPayrollMonthOverview({
        db,
        organizationId: auth.context.organizationId,
        monthKey,
        employeesOverride: directory.employees,
      }).catch(() => ({ rows: [] }));

      const approvedCount = results.filter((r) => r.ok).length;
      const skipped = results.filter((r) => !r.ok);

      return NextResponse.json({
        batch: true,
        action: "approve",
        approvedCount,
        skippedCount: skipped.length,
        results,
        skipped,
        overview: overviewRes.rows,
      });
    }

    if (!employeeId) {
      return NextResponse.json({ error: "employeeId is required." }, { status: 400 });
    }

    if (isLocalDevDemoPayrollAllowed() && isDemoEmployeeId(employeeId)) {
      if (action === "calculate") {
        const res = upsertDevDemoRun({
          organizationId: auth.context.organizationId,
          employeeId,
          monthKey,
          actorId: auth.context.userId,
        });
        if (!res.ok) {
          const status = res.code === "SNAPSHOT_IMMUTABLE" ? 409 : 400;
          return NextResponse.json({ error: res.error, code: res.code }, { status });
        }
        const priorPaid = listDevDemoPriorPaidRuns(employeeId, monthKey, res.run.id);
        const revisionSummary = computePostPaymentRevisionDelta({
          revisedNetPay: Number(res.run.net_pay || 0),
          priorPaidRuns: priorPaid.map((r) => ({
            net_pay: Number(r.net_pay || 0),
            version: r.run_version,
            status: r.status,
          })),
        });
        const demoEmp = listDevDemoDirectoryEmployees().find((e) => e.employeeId === employeeId);
        const overviewRow = demoEmp
          ? summarizePayrollOverviewRow({
              employee: demoEmp,
              monthKey,
              run: res.run,
              calculation: res.liveCalculation,
            })
          : null;
        return NextResponse.json({
          run: res.run,
          isStale: false,
          liveCalculation: res.liveCalculation,
          revisionSummary,
          revisions: formatRevisionList(listDevDemoRunHistory(employeeId, monthKey)),
          exceptions: enrichPayrollExceptions(
            res.liveCalculation.exceptions,
            monthKey,
            employeeId
          ),
          overviewRow,
          paymentMethod: "net_banking",
          maskedPaymentDestination: "Bank on file",
        });
      }
      if (action === "approve") {
        if (employeeId === auth.context.userId) {
          return NextResponse.json(
            {
              error: "Forbidden: Maker-checker separation prohibits approving your own payroll run.",
              code: "SELF_APPROVAL_FORBIDDEN",
            },
            { status: 403 }
          );
        }
        const runId = String(body.runId || "").trim();
        const updated = runId
          ? transitionDevDemoRunStatus({
              runId,
              nextStatus: "APPROVED",
              actorId: auth.context.userId,
            })
          : null;
        if (!updated) {
          return NextResponse.json({ error: "Draft run not found." }, { status: 400 });
        }
        return NextResponse.json({
          run: updated,
          revisions: formatRevisionList(listDevDemoRunHistory(employeeId, monthKey)),
        });
      }
      if (action === "publish") {
        if (employeeId === auth.context.userId) {
          return NextResponse.json(
            {
              error:
                "Forbidden: Maker-checker separation prohibits initiating payout for your own payroll run.",
              code: "SELF_PAYOUT_FORBIDDEN",
            },
            { status: 403 }
          );
        }
        const runId = String(body.runId || "").trim();
        const demoState = getOrComputeDevDemoRunState({
          organizationId: auth.context.organizationId,
          employeeId,
          monthKey,
        });
        const priorPaid = listDevDemoPriorPaidRuns(employeeId, monthKey, runId || demoState.run?.id);
        const delta = computePostPaymentRevisionDelta({
          revisedNetPay: demoState.run
            ? Number(demoState.run.net_pay || 0)
            : demoState.liveCalculation.netPay,
          priorPaidRuns: priorPaid.map((r) => ({
            net_pay: Number(r.net_pay || 0),
            version: r.run_version,
            status: r.status,
          })),
        });
        if (delta.hasPriorPaid && delta.payableDelta <= 0) {
          return NextResponse.json(
            {
              error:
                delta.recoveryDue > 0
                  ? `Payout blocked: ₹${delta.priorPaidAmount.toLocaleString("en-IN")} was already paid on a prior revision and revised net pay is lower by ₹${delta.recoveryDue.toLocaleString("en-IN")}.`
                  : `Payout blocked: ₹${delta.priorPaidAmount.toLocaleString("en-IN")} was already paid on a prior revision with ₹0 remaining payable delta.`,
              code: "NO_PAYABLE_DELTA",
            },
            { status: 409 }
          );
        }
        const updated = runId
          ? transitionDevDemoRunStatus({
              runId,
              nextStatus: "PAYOUT_PENDING",
              actorId: auth.context.userId,
            })
          : null;
        if (!updated) {
          return NextResponse.json({ error: "Approved run not found." }, { status: 400 });
        }
        return NextResponse.json({
          run: updated,
          idempotentReplay: false,
          awaitingSettlement: true,
        });
      }
      if (action === "revise") {
        const revisionReason = String(body.revisionReason || "").trim();
        const rev = createDevDemoRevision({
          organizationId: auth.context.organizationId,
          employeeId,
          monthKey,
          actorId: auth.context.userId,
          revisionReason,
        });
        const priorPaid = listDevDemoPriorPaidRuns(employeeId, monthKey, rev.run.id);
        const revisionSummary = computePostPaymentRevisionDelta({
          revisedNetPay: Number(rev.run.net_pay || 0),
          priorPaidRuns: priorPaid.map((r) => ({
            net_pay: Number(r.net_pay || 0),
            version: r.run_version,
            status: r.status,
          })),
        });
        return NextResponse.json({
          run: rev.run,
          isStale: false,
          liveCalculation: rev.liveCalculation,
          revisionSummary,
          revisions: formatRevisionList(listDevDemoRunHistory(employeeId, monthKey)),
          exceptions: enrichPayrollExceptions(
            rev.liveCalculation.exceptions,
            monthKey,
            employeeId
          ),
        });
      }
    }

    const targetCheck = await verifyTargetEmployeeInOrg(auth.context, employeeId);
    if (!targetCheck.allowed) {
      return NextResponse.json(
        { error: "Forbidden: Target employee is outside your organization." },
        { status: 403 }
      );
    }

    // 2. Single-Employee Calculate / Recalculate Draft (with optional HR/Admin KPI Incentive override)
    if (action === "calculate" || action === "kpi_override") {
      const rawOverride = body.kpiIncentiveOverride;
      let kpiOverride:
        | { amount?: number | null; reason?: string | null; actorId?: string | null; clear?: boolean }
        | null = null;

      if (rawOverride && typeof rawOverride === "object") {
        if (rawOverride.clear) {
          kpiOverride = { clear: true };
        } else {
          const overrideAmount = Number(rawOverride.amount);
          const overrideReason = String(rawOverride.reason || "").trim();
          if (!Number.isFinite(overrideAmount) || overrideAmount < 0) {
            return NextResponse.json(
              { error: "KPI incentive override amount must be zero or positive." },
              { status: 400 }
            );
          }
          if (overrideReason.length < 5) {
            return NextResponse.json(
              { error: "KPI incentive override reason must be at least 5 characters." },
              { status: 400 }
            );
          }
          kpiOverride = {
            amount: overrideAmount,
            reason: overrideReason,
            actorId: auth.context.userId,
          };
        }
      } else if (action === "kpi_override") {
        return NextResponse.json(
          { error: "kpiIncentiveOverride payload is required." },
          { status: 400 }
        );
      }

      const loaded = await loadEmployeePayrollInput({
        db,
        organizationId: auth.context.organizationId,
        employeeId,
        monthKey,
        kpiOverride,
      });
      const calculation = calculateEmployeePayroll(loaded.input);
      const inputFingerprint = computePayrollInputFingerprint(loaded.input);

      const upsertRes = await upsertPayrollDraftSnapshot({
        db,
        organizationId: auth.context.organizationId,
        actorId: auth.context.userId,
        calculation,
        inputFingerprint,
        paymentMethod: loaded.paymentMethod,
        maskedPaymentDestination: loaded.maskedPaymentDestination,
      });

      if (!upsertRes.ok) {
        const status = upsertRes.code === "SNAPSHOT_IMMUTABLE" ? 409 : 400;
        return NextResponse.json(
          { error: upsertRes.error, code: upsertRes.code },
          { status }
        );
      }

      if (upsertRes.data.status === "NEEDS_REVIEW") {
        await notifyPayrollTransition({
          organizationId: auth.context.organizationId,
          run: upsertRes.data,
          actorId: auth.context.userId,
        });
      }

      const priorPaidRuns = await getPriorPaidRunsForMonth(
        db,
        auth.context.organizationId,
        employeeId,
        monthKey,
        upsertRes.data.id
      );
      const revisionSummary = computePostPaymentRevisionDelta({
        revisedNetPay: Number(upsertRes.data.net_pay || 0),
        priorPaidRuns: priorPaidRuns.map((r) => ({
          net_pay: Number(r.net_pay || 0),
          version: r.run_version,
          status: r.status,
        })),
      });

      const revisions = await getRunRevisionsForMonth(
        db,
        auth.context.organizationId,
        employeeId,
        monthKey
      );

      const overviewRow = summarizePayrollOverviewRow({
        employee: {
          employeeId,
          fullName: loaded.input.employee.full_name,
          email: loaded.input.employee.email || "",
          department: "",
          designation: "",
          joinedOn: loaded.input.employee.joined_on,
          status: loaded.input.employee.status || "active",
          profile: {
            id: loaded.input.salaryProfile?.id || null,
            monthlySalary: Number(loaded.input.salaryProfile?.monthly_salary || 0),
            paymentMethod: loaded.paymentMethod || "net_banking",
            netBankingRail: "IMPS",
            upiId: "",
            upiIdMasked: "",
            bankName: "",
            accountHolder: "",
            maskedAccount: "",
            ifsc: "",
            updatedAt: "",
          },
        },
        monthKey,
        run: upsertRes.data,
        calculation,
      });

      return NextResponse.json({
        run: upsertRes.data,
        isStale: false,
        liveCalculation: calculation,
        revisionSummary,
        revisions,
        exceptions: enrichPayrollExceptions(calculation.exceptions, monthKey, employeeId),
        overviewRow,
        paymentMethod: loaded.paymentMethod,
        maskedPaymentDestination: loaded.maskedPaymentDestination,
      });
    }

    // 3. Approve Draft Snapshot (blocks if unresolved exceptions or stale inputs)
    if (action === "approve") {
      const runId = String(body.runId || "").trim();
      if (!runId) {
        return NextResponse.json({ error: "runId is required for approval." }, { status: 400 });
      }
      if (employeeId === auth.context.userId) {
        return NextResponse.json(
          {
            error: "Forbidden: Maker-checker separation prohibits approving your own payroll run.",
            code: "SELF_APPROVAL_FORBIDDEN",
          },
          { status: 403 }
        );
      }
      const { data: targetRunRow } = await db
        .from("payroll_runs")
        .select("id, employee_id, created_by")
        .eq("id", runId)
        .eq("organization_id", auth.context.organizationId)
        .maybeSingle();
      if (
        targetRunRow &&
        (targetRunRow.employee_id === auth.context.userId ||
          targetRunRow.created_by === auth.context.userId)
      ) {
        return NextResponse.json(
          {
            error: "Forbidden: Maker-checker separation prohibits approving a payroll run you created or own.",
            code: "SELF_APPROVAL_FORBIDDEN",
          },
          { status: 403 }
        );
      }
      const loaded = await loadEmployeePayrollInput({
        db,
        organizationId: auth.context.organizationId,
        employeeId,
        monthKey,
      });
      const currentInputFingerprint = computePayrollInputFingerprint(loaded.input);

      const approveRes = await transitionPayrollRunStatus({
        db,
        organizationId: auth.context.organizationId,
        runId,
        actorId: auth.context.userId,
        toStatus: "APPROVED",
        currentInputFingerprint,
      });

      if (!approveRes.ok) {
        const status =
          approveRes.code === "STALE_INPUTS" ||
          approveRes.code === "BLOCKING_EXCEPTIONS" ||
          approveRes.code === "CAS_CONFLICT" ||
          approveRes.code === "PAYOUT_PENDING_LOCKED" ||
          approveRes.code === "RECONCILIATION_REQUIRED_LOCKED"
            ? 409
            : 400;
        return NextResponse.json(
          { error: approveRes.error, code: approveRes.code },
          { status }
        );
      }

      return NextResponse.json({ run: approveRes.data });
    }

    // 4. Initiate Payout (APPROVED -> PAYOUT_PENDING; settlement confirmed separately via /api/payroll/payouts/reconcile)
    if (action === "publish") {
      const runId = String(body.runId || "").trim();
      if (!runId) {
        return NextResponse.json({ error: "runId is required for payout." }, { status: 400 });
      }
      if (employeeId === auth.context.userId) {
        return NextResponse.json(
          {
            error: "Forbidden: Maker-checker separation prohibits initiating payout for your own payroll run.",
            code: "SELF_PAYOUT_FORBIDDEN",
          },
          { status: 403 }
        );
      }

      const initRes = await initiatePayrollPayout({
        db,
        organizationId: auth.context.organizationId,
        runId,
        actorId: auth.context.userId,
        idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
        providerName: body.providerName ? String(body.providerName) : undefined,
      });

      if (!initRes.ok) {
        const status = initRes.code === "NOT_FOUND" ? 404 : 409;
        return NextResponse.json(
          { error: initRes.error, code: initRes.code },
          { status }
        );
      }

      return NextResponse.json({
        run: initRes.run,
        idempotentReplay: initRes.idempotentReplay,
        awaitingSettlement: true,
      });
    }

    // 5. Create Auditable Revision (new run_version superseding APPROVED/PAID snapshot)
    if (action === "revise") {
      const revisionReason = String(body.revisionReason || "").trim();
      const loaded = await loadEmployeePayrollInput({
        db,
        organizationId: auth.context.organizationId,
        employeeId,
        monthKey,
      });
      const calculation = calculateEmployeePayroll(loaded.input);
      const inputFingerprint = computePayrollInputFingerprint(loaded.input);

      const revRes = await createPayrollRevision({
        db,
        organizationId: auth.context.organizationId,
        actorId: auth.context.userId,
        calculation,
        inputFingerprint,
        revisionReason,
        paymentMethod: loaded.paymentMethod,
        maskedPaymentDestination: loaded.maskedPaymentDestination,
      });

      if (!revRes.ok) {
        return NextResponse.json(
          { error: revRes.error, code: revRes.code },
          { status: 400 }
        );
      }

      const priorPaidRuns = await getPriorPaidRunsForMonth(
        db,
        auth.context.organizationId,
        employeeId,
        monthKey,
        revRes.data.id
      );
      const revisionSummary = computePostPaymentRevisionDelta({
        revisedNetPay: Number(revRes.data.net_pay || 0),
        priorPaidRuns: priorPaidRuns.map((r) => ({
          net_pay: Number(r.net_pay || 0),
          version: r.run_version,
          status: r.status,
        })),
      });

      const revisions = await getRunRevisionsForMonth(
        db,
        auth.context.organizationId,
        employeeId,
        monthKey
      );

      return NextResponse.json({
        run: revRes.data,
        isStale: false,
        liveCalculation: calculation,
        revisionSummary,
        revisions,
        exceptions: enrichPayrollExceptions(calculation.exceptions, monthKey, employeeId),
      });
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to execute payroll run action." },
      { status: 500 }
    );
  }
}
