"use client";

import * as React from "react";
import {
  Bell,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Lock,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Modal } from "@/components/ui/modal";
import {
  PayrollRunStatus,
  formatInr,
  formatMonthKeyLabel,
  formatPayrollDate,
  formatPayrollDateLong,
  getVerifiedProviderReference,
  splitPayrollLopAndDeductions,
} from "@/features/payroll/mock-data";
import { downloadPayslipPdf } from "@/features/payroll/payslip-pdf";
import { PayrollPeriodSelector } from "@/features/payroll/components/payroll-period-selector";
import { PaymentProviderBadge } from "@/features/payroll/components/payment-provider-badge";

interface SanitizedPublishedPayslip {
  id: string;
  payroll_month: string;
  run_version: number;
  status: PayrollRunStatus;
  policy_version: string;
  actual_worked_days: number;
  paid_leave_days: number;
  unpaid_days: number;
  payable_working_days: number;
  gross_pay: number;
  total_deductions: number;
  net_pay: number;
  payment_method: string | null;
  masked_payment_destination: string;
  payout_reference: string | null;
  paid_at: string | null;
  calculation_breakdown: {
    calendar?: {
      calendarDays: number;
      uniquePaidNonWorkingDates: string[];
      scheduledWorkingDays: number;
    };
    quotas?: Array<{
      code: string;
      annualEntitled: number;
      priorUsed: number;
      redeemedInMonth: number;
      remainingAfterMonth: number;
    }>;
    dailyRate?: number;
    proratedBaseSalary?: number;
    lopAmount?: number;
    otherDeductionsTotal?: number;
    earnings?: Array<{ code?: string; label?: string; amount?: number }>;
    deductions?: Array<{ code?: string; amount?: number }>;
    divisorDays?: number;
    payoutDayOfMonth?: number;
    expectedPayoutDate?: string | null;
    kpiIncentive?: {
      enabled?: boolean;
      applied?: boolean;
      incentiveAmount?: number;
      formulaNote?: string;
    } | null;
  } | null;
}

interface EmployeeNotification {
  id: string;
  title: string;
  body: string;
  created_at: string;
}

export function MyPayslipsView() {
  const [selectedMonthKey, setSelectedMonthKey] = React.useState<string>("2026-11");
  const [loading, setLoading] = React.useState(true);
  const [migrationPending, setMigrationPending] = React.useState(false);
  const [employeeName, setEmployeeName] = React.useState("Employee");
  const [payslips, setPayslips] = React.useState<SanitizedPublishedPayslip[]>([]);
  const [notifications, setNotifications] = React.useState<EmployeeNotification[]>([]);
  const [alertsOpen, setAlertsOpen] = React.useState(false);

  const monthLabel = React.useMemo(
    () => formatMonthKeyLabel(selectedMonthKey),
    [selectedMonthKey]
  );

  React.useEffect(() => {
    let active = true;
    setLoading(true);
    fetch("/api/payroll/my-payslips", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(res)))
      .then((data) => {
        if (!active) return;
        setMigrationPending(Boolean(data.migrationPending));
        setEmployeeName(data.employee?.fullName || "Employee");
        setPayslips(Array.isArray(data.payslips) ? data.payslips : []);
        setNotifications(Array.isArray(data.notifications) ? data.notifications : []);
      })
      .catch(() => {
        if (!active) return;
        toast.error("Unable to load published payslips.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const currentPayslip = React.useMemo(
    () => payslips.find((p) => p.payroll_month === selectedMonthKey) || null,
    [payslips, selectedMonthKey]
  );

  const verifiedProviderRef = React.useMemo(
    () =>
      getVerifiedProviderReference({
        status: currentPayslip?.status,
        payoutReference: currentPayslip?.payout_reference,
      }),
    [currentPayslip?.status, currentPayslip?.payout_reference]
  );
  const payslipSplit = React.useMemo(() => {
    if (!currentPayslip) return { lopAmount: 0, otherDeductions: 0 };
    return splitPayrollLopAndDeductions({
      totalDeductions: currentPayslip.total_deductions,
      lopAmount: currentPayslip.calculation_breakdown?.lopAmount,
      otherDeductionsTotal: currentPayslip.calculation_breakdown?.otherDeductionsTotal,
      unpaidDays: currentPayslip.unpaid_days,
      dailyRate: currentPayslip.calculation_breakdown?.dailyRate,
      deductions: currentPayslip.calculation_breakdown?.deductions,
    });
  }, [currentPayslip]);

  return (
    <div className="space-y-5">
      {/* Compact Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-card border border-border-light shadow-sm p-4 sm:p-5">
        <div className="min-w-0">
          <h2 className="text-sm font-extrabold text-text-primary">
            Published Payslips — {employeeName}
          </h2>
          <p className="text-[11px] text-text-secondary mt-0.5">
            Only finalized &amp; published payslips for your account are visible here.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <PayrollPeriodSelector
            value={selectedMonthKey}
            onChange={setSelectedMonthKey}
            monthId="payslip-period-month"
            yearId="payslip-period-year"
          />

          {currentPayslip && (
            <button
              type="button"
              onClick={() =>
                downloadPayslipPdf({
                  employeeName,
                  payrollMonth: currentPayslip.payroll_month,
                  runVersion: currentPayslip.run_version,
                  status: currentPayslip.status,
                  paymentMethod: currentPayslip.payment_method,
                  maskedPaymentDestination: currentPayslip.masked_payment_destination,
                  payoutReference: verifiedProviderRef,
                  payoutDateIso:
                    currentPayslip.status === "PAID" && currentPayslip.paid_at
                      ? currentPayslip.paid_at.slice(0, 10)
                      : currentPayslip.calculation_breakdown?.expectedPayoutDate || null,
                  actualWorkedDays: currentPayslip.actual_worked_days,
                  paidLeaveDays: currentPayslip.paid_leave_days,
                  unpaidDays: currentPayslip.unpaid_days,
                  payableWorkingDays: currentPayslip.payable_working_days,
                  divisorDays: currentPayslip.calculation_breakdown?.divisorDays,
                  grossPay: currentPayslip.gross_pay,
                  kpiIncentiveAmount: Number(
                    currentPayslip.calculation_breakdown?.kpiIncentive?.incentiveAmount ??
                      currentPayslip.calculation_breakdown?.earnings?.find(
                        (e) => e.code === "KPI_INCENTIVE"
                      )?.amount ??
                      0
                  ),
                  lopAmount: payslipSplit.lopAmount,
                  otherDeductions: payslipSplit.otherDeductions,
                  totalDeductions: currentPayslip.total_deductions,
                  netPay: currentPayslip.net_pay,
                })
              }
              className="px-3.5 py-2 rounded-xl bg-brand-purple hover:bg-brand-purple-hover text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors shadow-sm"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download PDF</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setAlertsOpen(true)}
            className="px-3.5 py-2 rounded-xl bg-card-subtle hover:bg-card border border-border-light text-xs font-bold text-text-primary inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Bell className="w-3.5 h-3.5 text-brand-purple" />
            <span>Payout Alerts ({notifications.length})</span>
          </button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-4 min-h-[420px]">
          <div className="h-20 rounded-2xl bg-card-subtle animate-pulse" />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="h-24 rounded-2xl bg-card-subtle animate-pulse" />
            <div className="h-24 rounded-2xl bg-card-subtle animate-pulse" />
            <div className="h-24 rounded-2xl bg-card-subtle animate-pulse" />
          </div>
          <div className="h-64 rounded-2xl bg-card-subtle animate-pulse" />
        </div>
      ) : !currentPayslip ? (
        <div className="rounded-2xl bg-card border border-border-light shadow-sm p-8 text-center space-y-2.5">
          <div className="w-10 h-10 rounded-full bg-card-subtle text-text-secondary flex items-center justify-center mx-auto border border-border-light">
            <Lock className="w-4 h-4" />
          </div>
          <h3 className="text-sm font-extrabold text-text-primary">
            {migrationPending
              ? "Payroll Tables Pending Migration"
              : `Payslip Not Published Yet (${monthLabel})`}
          </h3>
          <p className="text-xs text-text-secondary max-w-md mx-auto">
            {migrationPending
              ? "Live Supabase payroll tables have not been migrated yet. Once applied, your published payslips will appear here."
              : `Draft and unapproved runs are hidden from employee view. Once HR/Admin approves and publishes ${monthLabel}, your payslip and payment reference will appear here.`}
          </p>
        </div>
      ) : (
        <>
          {(() => {
            const payoutIso =
              currentPayslip.status === "PAID" && currentPayslip.paid_at
                ? currentPayslip.paid_at.slice(0, 10)
                : currentPayslip.calculation_breakdown?.expectedPayoutDate || null;
            const payoutDateShort = formatPayrollDate(payoutIso);
            const payoutDateLong = formatPayrollDateLong(payoutIso);
            const isPaid = currentPayslip.status === "PAID";

            return (
              <>
                {/* Prominent Payout Schedule & Amount Banner */}
                <div
                  className={cn(
                    "p-4 rounded-2xl border shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3",
                    isPaid
                      ? "bg-emerald-50/75 border-emerald-200"
                      : "bg-brand-purple/5 border-brand-purple/20"
                  )}
                >
                  <div className="flex items-start sm:items-center gap-3">
                    <div
                      className={cn(
                        "w-10 h-10 rounded-xl flex items-center justify-center shrink-0",
                        isPaid
                          ? "bg-emerald-100 text-emerald-700"
                          : "bg-brand-purple/10 text-brand-purple"
                      )}
                    >
                      <CalendarCheck className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-[11px] font-extrabold uppercase tracking-wider text-text-secondary">
                        Payout Schedule &amp; Amount
                      </p>
                      <p className="text-sm sm:text-base font-extrabold text-text-primary mt-0.5 tabular-nums">
                        {isPaid
                          ? `Paid ${formatInr(currentPayslip.net_pay)} on ${payoutDateShort}${
                              verifiedProviderRef ? ` (Ref: ${verifiedProviderRef})` : ""
                            }`
                          : `Processing ${formatInr(currentPayslip.net_pay)} · Est. ${payoutDateShort}`}
                      </p>
                      <p className="text-xs text-text-secondary mt-0.5">
                        {isPaid
                          ? `Settled on ${payoutDateLong}`
                          : `Initiated & awaiting verified provider confirmation (Est. ${payoutDateLong})`}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Top Summary Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="p-4 rounded-2xl bg-card border border-border-light shadow-sm">
                    <p className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">
                      Net Pay ({monthLabel})
                    </p>
                    <p className="text-2xl font-extrabold text-brand-purple mt-1 tabular-nums">
                      {formatInr(currentPayslip.net_pay)}
                    </p>
                    <p className="text-[11px] text-text-secondary mt-0.5 tabular-nums">
                      {currentPayslip.payable_working_days}/
                      {currentPayslip.calculation_breakdown?.divisorDays ||
                        currentPayslip.calculation_breakdown?.calendar?.scheduledWorkingDays ||
                        currentPayslip.payable_working_days}{" "}
                      payable days
                    </p>
                  </div>

                  <div className="p-4 rounded-2xl bg-card border border-border-light shadow-sm">
                    <p className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">
                      Payment Status
                    </p>
                    <div className="mt-1.5 flex items-center gap-2">
                      <span
                        className={cn(
                          "px-2.5 py-0.5 rounded-full text-xs font-extrabold border inline-flex items-center gap-1",
                          isPaid
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : "bg-indigo-50 text-indigo-700 border-indigo-200"
                        )}
                      >
                        {isPaid ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <Clock className="w-3.5 h-3.5" />
                        )}
                        {currentPayslip.status}
                      </span>
                    </div>
                    <p className="text-[11px] font-semibold text-text-primary mt-1.5 tabular-nums">
                      {isPaid ? `Paid on ${payoutDateShort}` : `Processing · Est. ${payoutDateShort}`}
                    </p>
                    <p className="text-[11px] text-text-secondary truncate">
                      {verifiedProviderRef
                        ? `Txn ID: ${verifiedProviderRef}`
                        : "Awaiting verified provider ID"}
                    </p>
                  </div>

                  <div className="p-4 rounded-2xl bg-card border border-border-light shadow-sm">
                    <p className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">
                      {payslipSplit.otherDeductions > 0 ? "LOP & Deductions" : "Loss of Pay (LOP)"}
                    </p>
                    <p className="text-2xl font-extrabold text-amber-700 mt-1 tabular-nums">
                      -{formatInr(
                        payslipSplit.otherDeductions > 0
                          ? currentPayslip.total_deductions
                          : payslipSplit.lopAmount
                      )}
                    </p>
                    <p className="text-[11px] text-text-secondary mt-0.5 tabular-nums">
                      {currentPayslip.unpaid_days}d LOP
                      {payslipSplit.otherDeductions > 0
                        ? ` · Deductions: -${formatInr(payslipSplit.otherDeductions)}`
                        : ""}
                    </p>
                  </div>
                </div>
              </>
            );
          })()}

          {/* Breakdown + Payout Receipt */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-7 rounded-2xl bg-card border border-border-light shadow-sm p-5 space-y-4">
              <div className="flex items-center gap-2 border-b border-border-light pb-3">
                <FileText className="w-4 h-4 text-brand-purple" />
                <h3 className="text-sm font-extrabold text-text-primary">
                  Monthly Payslip Breakdown (v{currentPayslip.run_version})
                </h3>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-card-subtle border border-border-light">
                  <p className="text-[10px] font-bold text-text-secondary uppercase">
                    Calendar / Off
                  </p>
                  <p className="text-base font-extrabold text-text-primary mt-0.5 tabular-nums">
                    {currentPayslip.calculation_breakdown?.calendar?.calendarDays ?? "—"}d /{" "}
                    {currentPayslip.calculation_breakdown?.calendar?.uniquePaidNonWorkingDates
                      ?.length ?? "—"}
                    d
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-card-subtle border border-border-light">
                  <p className="text-[10px] font-bold text-text-secondary uppercase">
                    Worked Days
                  </p>
                  <p className="text-base font-extrabold text-text-primary mt-0.5 tabular-nums">
                    {currentPayslip.actual_worked_days}d
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-card-subtle border border-border-light">
                  <p className="text-[10px] font-bold text-text-secondary uppercase">
                    Paid Leave
                  </p>
                  <p className="text-base font-extrabold text-text-primary mt-0.5 tabular-nums">
                    {currentPayslip.paid_leave_days}d
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-card-subtle border border-border-light">
                  <p className="text-[10px] font-bold text-text-secondary uppercase">
                    Unpaid Days
                  </p>
                  <p className="text-base font-extrabold text-text-primary mt-0.5 tabular-nums">
                    {currentPayslip.unpaid_days}d
                  </p>
                </div>
              </div>

              {currentPayslip.calculation_breakdown?.quotas && (
                <div className="rounded-xl border border-border-light overflow-hidden">
                  <div className="px-3.5 py-2 bg-card-subtle/80 border-b border-border-light text-[11px] font-extrabold text-text-primary">
                    Leave Quota Snapshot (CL / SL / EL)
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[420px] text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-border-light text-[10px] font-bold uppercase text-text-secondary bg-card">
                          <th className="py-2 px-3">Type</th>
                          <th className="py-2 px-2 text-right">Entitled</th>
                          <th className="py-2 px-2 text-right">Prior Used</th>
                          <th className="py-2 px-2 text-right">Redeemed</th>
                          <th className="py-2 px-3 text-right">Remaining</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-light/70">
                        {currentPayslip.calculation_breakdown.quotas.map((q) => (
                          <tr key={q.code}>
                            <td className="py-2 px-3 font-bold text-text-primary">{q.code}</td>
                            <td className="py-2 px-2 text-right tabular-nums">
                              {q.annualEntitled}d
                            </td>
                            <td className="py-2 px-2 text-right tabular-nums text-text-secondary">
                              {q.priorUsed}d
                            </td>
                            <td className="py-2 px-2 text-right tabular-nums text-emerald-700 font-bold">
                              {q.redeemedInMonth}d
                            </td>
                            <td className="py-2 px-3 text-right tabular-nums font-extrabold text-text-primary">
                              {q.remainingAfterMonth}d
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="space-y-2 pt-1 text-xs">
                <div className="flex items-center justify-between py-2 border-b border-border-light/60">
                  <span className="text-text-secondary">Gross Pay Earned</span>
                  <span className="font-bold text-text-primary tabular-nums">
                    {formatInr(currentPayslip.gross_pay)}
                  </span>
                </div>
                {(() => {
                  const kpiAmt = Number(
                    currentPayslip.calculation_breakdown?.kpiIncentive?.incentiveAmount ??
                      currentPayslip.calculation_breakdown?.earnings?.find(
                        (e) => e.code === "KPI_INCENTIVE"
                      )?.amount ??
                      0
                  );
                  if (!(kpiAmt > 0)) return null;
                  return (
                    <div className="flex items-center justify-between py-2 border-b border-border-light/60">
                      <span className="text-text-secondary">
                        KPI Performance Incentive
                        {currentPayslip.calculation_breakdown?.kpiIncentive?.formulaNote
                          ? ` (${currentPayslip.calculation_breakdown.kpiIncentive.formulaNote})`
                          : ""}
                      </span>
                      <span className="font-bold text-emerald-700 tabular-nums">
                        +{formatInr(kpiAmt)}
                      </span>
                    </div>
                  );
                })()}
                {(payslipSplit.lopAmount > 0 || currentPayslip.unpaid_days > 0) && (
                  <div className="flex items-center justify-between py-2 border-b border-border-light/60">
                    <span className="text-text-secondary">
                      Loss of Pay ({currentPayslip.unpaid_days}d LOP)
                    </span>
                    <span className="font-bold text-amber-700 tabular-nums">
                      -{formatInr(payslipSplit.lopAmount)}
                    </span>
                  </div>
                )}
                {payslipSplit.otherDeductions > 0 && (
                  <div className="flex items-center justify-between py-2 border-b border-border-light/60">
                    <span className="text-text-secondary">Other Deductions</span>
                    <span className="font-bold text-rose-600 tabular-nums">
                      -{formatInr(payslipSplit.otherDeductions)}
                    </span>
                  </div>
                )}
                {payslipSplit.lopAmount === 0 &&
                  currentPayslip.unpaid_days === 0 &&
                  payslipSplit.otherDeductions === 0 && (
                    <div className="flex items-center justify-between py-2 border-b border-border-light/60">
                      <span className="text-text-secondary">LOP / Deductions</span>
                      <span className="font-bold text-text-secondary tabular-nums">₹0</span>
                    </div>
                  )}
                <div className="flex items-center justify-between pt-2">
                  <span className="text-sm font-extrabold text-text-primary">Net Payable</span>
                  <span className="text-base font-extrabold text-brand-purple tabular-nums">
                    {formatInr(currentPayslip.net_pay)}
                  </span>
                </div>
              </div>
            </div>

            {/* Payout Receipt Details */}
            <div className="lg:col-span-5 rounded-2xl bg-card border border-border-light shadow-sm p-5 space-y-4">
              <div className="flex items-center gap-2 border-b border-border-light pb-3">
                <FileText className="w-4 h-4 text-brand-purple" />
                <h3 className="text-sm font-extrabold text-text-primary">
                  Payout Receipt
                </h3>
              </div>

              <div className="p-4 rounded-xl bg-card-subtle/80 border border-border-light space-y-2.5 text-xs">
                <div>
                  <p className="text-[11px] text-text-secondary mb-1.5">
                    Payment Method
                  </p>
                  <PaymentProviderBadge
                    paymentMethod={currentPayslip.payment_method}
                    maskedDestination={currentPayslip.masked_payment_destination}
                    payoutReference={verifiedProviderRef}
                    status={currentPayslip.status}
                  />
                </div>
                <div className="pt-2 border-t border-border-light/70">
                  <p className="text-[11px] text-text-secondary">
                    {currentPayslip.status === "PAID" ? "Confirmed Paid Date" : "Expected Payout Date"}
                  </p>
                  <p className="font-bold text-text-primary tabular-nums mt-0.5">
                    {formatPayrollDateLong(
                      currentPayslip.status === "PAID" && currentPayslip.paid_at
                        ? currentPayslip.paid_at.slice(0, 10)
                        : currentPayslip.calculation_breakdown?.expectedPayoutDate || null
                    )}
                  </p>
                </div>
                <div className="pt-1 border-t border-border-light/70">
                  <p className="text-[11px] text-text-secondary">
                    {currentPayslip.status === "PAID"
                      ? "Verified Provider Txn ID"
                      : "Provider Txn ID"}
                  </p>
                  <p className="font-bold text-text-primary break-all">
                    {verifiedProviderRef || "Awaiting verified provider confirmation"}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Payout Notifications Modal */}
      <Modal
        open={alertsOpen}
        onOpenChange={setAlertsOpen}
        title="Recent Payout Notifications"
        description={`Published payout alerts for ${employeeName}`}
        className="max-w-xl"
      >
        {notifications.length === 0 ? (
          <p className="text-xs text-text-secondary py-2">
            No payout alerts dispatched yet for your account.
          </p>
        ) : (
          <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
            {notifications.map((n) => (
              <div
                key={n.id}
                className="p-4 rounded-xl bg-card-subtle/80 border border-border-light space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-extrabold text-text-primary">{n.title}</p>
                  <span className="text-[11px] text-text-secondary">
                    {new Date(n.created_at).toLocaleDateString("en-IN")}
                  </span>
                </div>
                <p className="text-xs text-text-secondary leading-relaxed break-words">
                  {n.body}
                </p>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
