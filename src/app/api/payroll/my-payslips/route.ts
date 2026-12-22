import { NextRequest, NextResponse } from "next/server";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import { fetchPublishedEmployeePayslips } from "@/features/payroll/persistence";
import { isMissingPayrollTableError } from "@/features/payroll/server/payroll-data-loader";
import { isLocalDevDemoPayrollAllowed } from "@/features/payroll/server/dev-demo-store";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    skipOnboardingCheck: false,
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  const { searchParams } = new URL(request.url);
  const requestedMonth = String(searchParams.get("month") || "").trim();

  try {
    const db = getAdminClient() as any;

    let publishedPayslips: any[] = [];
    let migrationPending = false;
    try {
      publishedPayslips = await fetchPublishedEmployeePayslips({
        db,
        organizationId: auth.context.organizationId,
        employeeId: auth.context.userId,
      });
    } catch (err) {
      if (isMissingPayrollTableError(err)) {
        if (isLocalDevDemoPayrollAllowed()) {
          return NextResponse.json({
            employee: {
              id: auth.context.userId,
              fullName: auth.context.employee?.full_name || auth.context.email,
              email: auth.context.email,
            },
            payslips: [],
            notifications: [],
            migrationPending: false,
          });
        }
        migrationPending = true;
      } else {
        throw err;
      }
    }

    // Return only sanitized published payslip fields (never raw unmasked payout credentials or source internals)
    const sanitizedPayslips = publishedPayslips
      .filter((p) => !requestedMonth || p.payroll_month === requestedMonth)
      .map((p) => ({
        id: p.id,
        payroll_month: p.payroll_month,
        run_version: p.run_version,
        status: p.status,
        policy_version: p.policy_version,
        actual_worked_days: Number(p.actual_worked_days || 0),
        paid_leave_days: Number(p.paid_leave_days || 0),
        unpaid_days: Number(p.unpaid_days || 0),
        payable_working_days: Number(p.payable_working_days || 0),
        gross_pay: Number(p.gross_pay || 0),
        total_deductions: Number(p.total_deductions || 0),
        net_pay: Number(p.net_pay || 0),
        payment_method: p.payment_method,
        masked_payment_destination: p.masked_payment_destination || "Masked",
        payout_reference: p.payout_reference || null,
        paid_at: p.paid_at || null,
        calculation_breakdown: p.calculation_breakdown
          ? {
              calendar: p.calculation_breakdown.calendar,
              quotas: p.calculation_breakdown.quotas,
              dailyRate: p.calculation_breakdown.dailyRate,
              proratedBaseSalary: p.calculation_breakdown.proratedBaseSalary,
              lopAmount: p.calculation_breakdown.lopAmount,
              otherDeductionsTotal: p.calculation_breakdown.otherDeductionsTotal,
              earnings: p.calculation_breakdown.earnings,
              deductions: p.calculation_breakdown.deductions,
              divisorDays: p.calculation_breakdown.divisorDays,
              payoutDayOfMonth: p.calculation_breakdown.payoutDayOfMonth,
              expectedPayoutDate: p.calculation_breakdown.expectedPayoutDate,
              kpiIncentive: p.calculation_breakdown.kpiIncentive
                ? {
                    enabled: Boolean(p.calculation_breakdown.kpiIncentive.enabled),
                    applied: Boolean(p.calculation_breakdown.kpiIncentive.applied),
                    incentiveAmount: Number(
                      p.calculation_breakdown.kpiIncentive.incentiveAmount || 0
                    ),
                    formulaNote: p.calculation_breakdown.kpiIncentive.formulaNote || "",
                  }
                : null,
            }
          : null,
      }));

    // Fetch employee's own payroll notifications
    const { data: notifRows, error: notifErr } = await db
      .from("notifications")
      .select("id, title, body, link, created_at, read_at")
      .eq("organization_id", auth.context.organizationId)
      .eq("user_id", auth.context.userId)
      .in("type", ["payroll_published", "payroll_payout"])
      .order("created_at", { ascending: false })
      .limit(15);

    if (notifErr) {
      console.error("[my-payslips] Failed to load payroll notifications:", notifErr);
    }

    return NextResponse.json({
      employee: {
        id: auth.context.userId,
        fullName: auth.context.employee?.full_name || auth.context.email,
        email: auth.context.email,
      },
      payslips: sanitizedPayslips,
      notifications: notifRows || [],
      migrationPending,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load published payslips." },
      { status: 500 }
    );
  }
}
