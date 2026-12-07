"use client";

import * as React from "react";
import {
  Building2,
  CheckCircle2,
  IndianRupee,
  Link2,
  Loader2,
  ShieldCheck,
  Smartphone,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  PaymentMethodType,
  formatInr,
  formatPaymentMethodLabel,
} from "@/features/payroll/mock-data";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";

interface PayProfilesTabProps {
  employee: DirectoryPayrollEmployee;
  onProfileSaved: () => Promise<void> | void;
}

const PAYMENT_METHOD_OPTIONS: ReadonlyArray<{
  value: PaymentMethodType;
  label: string;
  subtitle: string;
  icon: "upi" | "net_banking" | "payout_link";
}> = [
  { value: "upi", label: "UPI", subtitle: "Paid via UPI transfer", icon: "upi" },
  {
    value: "net_banking",
    label: "NetBanking",
    subtitle: "Paid via bank transfer",
    icon: "net_banking",
  },
  {
    value: "payout_link",
    label: "Automated Payout Link",
    subtitle: "Paid via gateway payout link",
    icon: "payout_link",
  },
];

export function PayProfilesTab({
  employee,
  onProfileSaved,
}: PayProfilesTabProps) {
  const [monthlySalary, setMonthlySalary] = React.useState<string>(
    employee.profile.monthlySalary > 0 ? String(employee.profile.monthlySalary) : ""
  );
  const [paymentMethod, setPaymentMethod] = React.useState<PaymentMethodType>(
    employee.profile.paymentMethod
  );
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    setMonthlySalary(
      employee.profile.monthlySalary > 0 ? String(employee.profile.monthlySalary) : ""
    );
    setPaymentMethod(employee.profile.paymentMethod);
  }, [employee.employeeId, employee.profile.monthlySalary, employee.profile.paymentMethod]);

  const parsedSalary = Math.max(0, Number(monthlySalary) || 0);
  const dailyRatePreview = Math.round(parsedSalary / 30);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedSalary <= 0) {
      toast.error("Monthly salary must be greater than zero.");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch("/api/payroll/profiles", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employeeId: employee.employeeId,
          monthlySalary: parsedSalary,
          paymentMethod,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to save salary & payment method.");
        return;
      }

      toast.success(
        `Saved ${employee.fullName}: ${formatInr(parsedSalary)}/mo · ${formatPaymentMethodLabel(paymentMethod)}`
      );
      await onProfileSaved();
    } catch {
      toast.error("Network error while saving payroll settings.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSave}
      className="rounded-2xl bg-card border border-border-light shadow-sm p-5 sm:p-6 space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-border-light pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-extrabold text-text-primary">
              Salary &amp; Payment Method — {employee.fullName}
            </h2>
            <span className="px-2 py-0.5 rounded-full bg-card-subtle border border-border-light text-[10px] font-bold text-text-secondary">
              {employee.department}
            </span>
          </div>
          <p className="text-xs text-text-secondary mt-0.5">
            {employee.designation} · {employee.email} · Last updated {employee.profile.updatedAt}
          </p>
        </div>

        <div className="px-3.5 py-2 rounded-xl bg-brand-purple/5 border border-brand-purple/15 sm:text-right shrink-0">
          <p className="text-[10px] font-bold uppercase tracking-wider text-text-secondary">
            30-Day Daily Rate
          </p>
          <p className="text-sm font-extrabold text-brand-purple tabular-nums">
            {formatInr(dailyRatePreview)} / day
          </p>
        </div>
      </div>

      {/* Monthly Salary */}
      <div className="space-y-1.5">
        <label
          htmlFor="payroll-monthly-salary"
          className="block text-xs font-bold text-text-primary"
        >
          Monthly Salary (INR)
        </label>
        <div className="relative max-w-md">
          <IndianRupee className="w-4 h-4 text-text-secondary absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id="payroll-monthly-salary"
            type="number"
            min={0}
            step={100}
            required
            placeholder="15000"
            value={monthlySalary}
            onChange={(e) => setMonthlySalary(e.target.value)}
            className="w-full pl-9 pr-4 py-2.5 rounded-xl bg-card-subtle border border-border-light text-sm font-bold text-text-primary tabular-nums focus:outline-none focus:ring-2 focus:ring-brand-purple/25"
          />
        </div>
        <p className="text-[11px] text-text-secondary">
          Base salary prorated by active organization payroll policy (e.g., ₹15,000 = ₹500/day on 30-day divisor).
        </p>
      </div>

      {/* Simple Payment Method Label Selector (No Bank Account Entry) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="block text-xs font-bold text-text-primary">
            Payment Method (Payout Mode Label)
          </span>
          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-text-secondary">
            <ShieldCheck className="w-3 h-3 text-emerald-600" />
            Shown on payslip, PDF &amp; email · Bank details stored separately
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {PAYMENT_METHOD_OPTIONS.map((opt) => {
            const active = paymentMethod === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setPaymentMethod(opt.value)}
                className={cn(
                  "p-3.5 rounded-xl border text-left transition-colors cursor-pointer flex items-center gap-3",
                  active
                    ? "bg-brand-purple/5 border-brand-purple shadow-sm"
                    : "bg-card-subtle border-border-light hover:bg-card"
                )}
              >
                <div
                  className={cn(
                    "w-9 h-9 rounded-xl flex items-center justify-center shrink-0",
                    opt.icon === "upi"
                      ? "bg-emerald-50 text-emerald-600"
                      : opt.icon === "net_banking"
                      ? "bg-blue-50 text-blue-600"
                      : "bg-violet-50 text-brand-purple"
                  )}
                >
                  {opt.icon === "upi" ? (
                    <Smartphone className="w-4 h-4" />
                  ) : opt.icon === "net_banking" ? (
                    <Building2 className="w-4 h-4" />
                  ) : (
                    <Link2 className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-text-primary">{opt.label}</p>
                  <p className="text-[11px] text-text-secondary truncate">{opt.subtitle}</p>
                </div>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 font-medium pt-0.5">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>
            Selected payout label: <strong>Paid via {formatPaymentMethodLabel(paymentMethod)}</strong> (no bank account or IFSC entry required).
          </span>
        </div>
      </div>

      <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3 pt-3 border-t border-border-light">
        <div className="flex items-center gap-1.5 text-[11px] text-text-secondary">
          <Wallet className="w-3.5 h-3.5 text-brand-purple shrink-0" />
          <span>Persisted to Supabase payroll_profiles with audit logging.</span>
        </div>
        <button
          type="submit"
          disabled={saving}
          className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-brand-purple hover:bg-brand-purple-hover disabled:opacity-60 text-white text-xs font-bold transition-all shadow-sm cursor-pointer active:scale-95 inline-flex items-center justify-center gap-1.5"
        >
          {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{saving ? "Saving..." : "Save Salary & Method"}</span>
        </button>
      </div>
    </form>
  );
}
