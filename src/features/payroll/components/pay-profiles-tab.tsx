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
  NET_BANKING_RAILS,
  NetBankingRailType,
  PaymentMethodType,
  formatInr,
  isValidEmail,
  isValidIfscCode,
  isValidPhone,
  isValidUpiId,
  maskBankAccount,
  maskPayoutLinkContact,
  maskUpiId,
} from "@/features/payroll/mock-data";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";

interface PayProfilesTabProps {
  employee: DirectoryPayrollEmployee;
  onProfileSaved: () => Promise<void> | void;
}

export function PayProfilesTab({
  employee,
  onProfileSaved,
}: PayProfilesTabProps) {
  const [monthlySalary, setMonthlySalary] = React.useState<string>(
    String(employee.profile.monthlySalary || 15000)
  );
  const [paymentMethod, setPaymentMethod] = React.useState<PaymentMethodType>(
    employee.profile.paymentMethod
  );
  const [netBankingRail, setNetBankingRail] = React.useState<NetBankingRailType>(
    employee.profile.netBankingRail || "IMPS"
  );
  const [upiId, setUpiId] = React.useState(employee.profile.upiId);
  const [bankName, setBankName] = React.useState(employee.profile.bankName);
  const [accountHolder, setAccountHolder] = React.useState(employee.profile.accountHolder);
  const [maskedAccount, setMaskedAccount] = React.useState(employee.profile.maskedAccount);
  const [ifsc, setIfsc] = React.useState(employee.profile.ifsc);
  const [payoutLinkEmail, setPayoutLinkEmail] = React.useState(
    employee.profile.payoutLinkEmail || employee.email || ""
  );
  const [payoutLinkPhone, setPayoutLinkPhone] = React.useState(
    employee.profile.payoutLinkPhone || ""
  );
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    setMonthlySalary(
      employee.profile.monthlySalary > 0 ? String(employee.profile.monthlySalary) : ""
    );
    setPaymentMethod(employee.profile.paymentMethod);
    setNetBankingRail(employee.profile.netBankingRail || "IMPS");
    setUpiId(employee.profile.upiId);
    setBankName(employee.profile.bankName);
    setAccountHolder(employee.profile.accountHolder);
    setMaskedAccount(employee.profile.maskedAccount);
    setIfsc(employee.profile.ifsc);
    setPayoutLinkEmail(employee.profile.payoutLinkEmail || employee.email || "");
    setPayoutLinkPhone(employee.profile.payoutLinkPhone || "");
  }, [employee]);

  const parsedSalary = Math.max(0, Number(monthlySalary) || 0);
  const dailyRatePreview = Math.round(parsedSalary / 30);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedSalary <= 0) {
      toast.error("Monthly salary must be greater than zero.");
      return;
    }
    if (paymentMethod === "upi" && !isValidUpiId(upiId)) {
      toast.error("Please enter a valid UPI ID (e.g., name@okaxis).");
      return;
    }
    if (paymentMethod === "net_banking") {
      if (!bankName.trim() || !accountHolder.trim() || !maskedAccount.trim() || !ifsc.trim()) {
        toast.error("Please complete all Net Banking details.");
        return;
      }
      if (!isValidIfscCode(ifsc)) {
        toast.error("Enter a valid 11-character IFSC code (e.g., HDFC0001234).");
        return;
      }
    }
    if (paymentMethod === "payout_link") {
      if (!payoutLinkEmail.trim() && !payoutLinkPhone.trim()) {
        toast.error("Enter a verified email address or phone number for Automated Payout Link.");
        return;
      }
      if (payoutLinkEmail.trim() && !isValidEmail(payoutLinkEmail)) {
        toast.error("Enter a valid verified email address.");
        return;
      }
      if (payoutLinkPhone.trim() && !isValidPhone(payoutLinkPhone)) {
        toast.error("Enter a valid 10-to-15 digit verified phone number.");
        return;
      }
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
          netBankingRail,
          upiId: upiId.trim(),
          bankName: bankName.trim(),
          accountHolder: accountHolder.trim(),
          maskedAccount: maskedAccount.trim(),
          ifsc: ifsc.trim().toUpperCase(),
          payoutLinkEmail: payoutLinkEmail.trim(),
          payoutLinkPhone: payoutLinkPhone.trim(),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(data?.error || "Failed to save salary & payout profile.");
        return;
      }

      toast.success(`Saved salary & payout profile for ${employee.fullName}`);
      await onProfileSaved();
    } catch {
      toast.error("Network error while saving payroll profile.");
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
              Salary &amp; Payout Configuration — {employee.fullName}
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

      {/* Payment Method Toggle (API-Verifiable Digital Rails Only) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="block text-xs font-bold text-text-primary">
            Automated Payout Rail
          </span>
          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-text-secondary">
            <ShieldCheck className="w-3 h-3 text-emerald-600" />
            Digital API-verifiable rails only · Offline cash/cheque disabled
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            type="button"
            onClick={() => setPaymentMethod("upi")}
            className={cn(
              "p-3.5 rounded-xl border text-left transition-all cursor-pointer flex items-center gap-3",
              paymentMethod === "upi"
                ? "bg-brand-purple/5 border-brand-purple shadow-sm"
                : "bg-card-subtle border-border-light hover:bg-card"
            )}
          >
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <Smartphone className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-text-primary">UPI Transfer</p>
              <p className="text-[11px] text-text-secondary truncate">
                Instant VPA payout (masked)
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setPaymentMethod("net_banking")}
            className={cn(
              "p-3.5 rounded-xl border text-left transition-all cursor-pointer flex items-center gap-3",
              paymentMethod === "net_banking"
                ? "bg-brand-purple/5 border-brand-purple shadow-sm"
                : "bg-card-subtle border-border-light hover:bg-card"
            )}
          >
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
              <Building2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-text-primary">Net Banking</p>
              <p className="text-[11px] text-text-secondary truncate">
                IMPS, NEFT, RTGS, or NACH Bulk
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setPaymentMethod("payout_link")}
            className={cn(
              "p-3.5 rounded-xl border text-left transition-all cursor-pointer flex items-center gap-3",
              paymentMethod === "payout_link"
                ? "bg-brand-purple/5 border-brand-purple shadow-sm"
                : "bg-card-subtle border-border-light hover:bg-card"
            )}
          >
            <div className="w-9 h-9 rounded-xl bg-violet-50 text-brand-purple flex items-center justify-center shrink-0">
              <Link2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-bold text-text-primary">Automated Payout Link</p>
              <p className="text-[11px] text-text-secondary truncate">
                Gateway link · Webhook UTR
              </p>
            </div>
          </button>
        </div>
      </div>

      {/* Conditional Payment Details */}
      {paymentMethod === "upi" ? (
        <div className="p-4 rounded-xl bg-card-subtle/70 border border-border-light space-y-2">
          <label htmlFor="payroll-upi-id" className="block text-xs font-bold text-text-primary">
            UPI ID / VPA <span className="text-rose-600">*</span>
          </label>
          <input
            id="payroll-upi-id"
            type="text"
            required
            value={upiId}
            onChange={(e) => setUpiId(e.target.value)}
            placeholder="name@okaxis"
            className={cn(
              "w-full px-3 py-2.5 rounded-xl bg-card border text-xs font-semibold text-text-primary focus:outline-none focus:ring-2",
              upiId.trim() && !isValidUpiId(upiId)
                ? "border-rose-400 focus:ring-rose-500/25"
                : "border-border-light focus:ring-brand-purple/25"
            )}
          />
          {upiId.trim() && !isValidUpiId(upiId) ? (
            <p className="text-[11px] text-rose-600 font-medium">
              Enter a valid UPI ID in the format handle@provider (e.g., aarav.sharma@okaxis).
            </p>
          ) : (
            <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 font-medium">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>
                Stored securely; masked ({upiId.trim() ? maskUpiId(upiId) : "••••"}) in runs, payslips &amp; alerts. Settled via verified UTR.
              </span>
            </div>
          )}
        </div>
      ) : paymentMethod === "net_banking" ? (
        <div className="p-4 rounded-xl bg-card-subtle/70 border border-border-light space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2">
              <label
                htmlFor="payroll-netbanking-rail"
                className="block text-[11px] font-bold text-text-secondary mb-1"
              >
                Automated Bank Transfer Rail <span className="text-rose-600">*</span>
              </label>
              <select
                id="payroll-netbanking-rail"
                value={netBankingRail}
                onChange={(e) => setNetBankingRail(e.target.value as NetBankingRailType)}
                className="w-full px-3 py-2 rounded-xl bg-card border border-border-light text-xs font-bold text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-purple/25"
              >
                {NET_BANKING_RAILS.map((rail) => (
                  <option key={rail.value} value={rail.value}>
                    {rail.label} — {rail.description}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="payroll-bank-name"
                className="block text-[11px] font-bold text-text-secondary mb-1"
              >
                Bank Name <span className="text-rose-600">*</span>
              </label>
              <input
                id="payroll-bank-name"
                type="text"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder="HDFC Bank"
                className="w-full px-3 py-2 rounded-xl bg-card border border-border-light text-xs font-semibold text-text-primary"
              />
            </div>
            <div>
              <label
                htmlFor="payroll-account-holder"
                className="block text-[11px] font-bold text-text-secondary mb-1"
              >
                Account Holder <span className="text-rose-600">*</span>
              </label>
              <input
                id="payroll-account-holder"
                type="text"
                value={accountHolder}
                onChange={(e) => setAccountHolder(e.target.value)}
                placeholder="Aarav Sharma"
                className="w-full px-3 py-2 rounded-xl bg-card border border-border-light text-xs font-semibold text-text-primary"
              />
            </div>
            <div>
              <label
                htmlFor="payroll-masked-account"
                className="block text-[11px] font-bold text-text-secondary mb-1"
              >
                Account Number (stored masked) <span className="text-rose-600">*</span>
              </label>
              <input
                id="payroll-masked-account"
                type="text"
                value={maskedAccount}
                onChange={(e) => setMaskedAccount(e.target.value)}
                placeholder="•••• •••• 4821"
                className="w-full px-3 py-2 rounded-xl bg-card border border-border-light text-xs font-semibold text-text-primary tabular-nums"
              />
            </div>
            <div>
              <label
                htmlFor="payroll-ifsc"
                className="block text-[11px] font-bold text-text-secondary mb-1"
              >
                IFSC Code <span className="text-rose-600">*</span>
              </label>
              <input
                id="payroll-ifsc"
                type="text"
                value={ifsc}
                onChange={(e) => setIfsc(e.target.value.toUpperCase())}
                placeholder="HDFC0001234"
                className={cn(
                  "w-full px-3 py-2 rounded-xl bg-card border text-xs font-semibold text-text-primary uppercase focus:outline-none focus:ring-2",
                  ifsc.trim() && !isValidIfscCode(ifsc)
                    ? "border-rose-400 focus:ring-rose-500/25"
                    : "border-border-light focus:ring-brand-purple/25"
                )}
              />
              {ifsc.trim() && !isValidIfscCode(ifsc) && (
                <p className="text-[10px] text-rose-600 font-medium mt-1">
                  Format: 4 letters + 0 + 6 alphanumeric characters (e.g., HDFC0001234).
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              Account numbers are always masked ({maskedAccount.trim() ? maskBankAccount(maskedAccount) : "••••"}); payouts require verified {netBankingRail} UTR settlement.
            </span>
          </div>
        </div>
      ) : (
        <div className="p-4 rounded-xl bg-card-subtle/70 border border-border-light space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label
                htmlFor="payroll-link-email"
                className="block text-[11px] font-bold text-text-secondary mb-1"
              >
                Verified Employee Email
              </label>
              <input
                id="payroll-link-email"
                type="email"
                value={payoutLinkEmail}
                onChange={(e) => setPayoutLinkEmail(e.target.value)}
                placeholder="employee@zenxea.com"
                className={cn(
                  "w-full px-3 py-2 rounded-xl bg-card border text-xs font-semibold text-text-primary focus:outline-none focus:ring-2",
                  payoutLinkEmail.trim() && !isValidEmail(payoutLinkEmail)
                    ? "border-rose-400 focus:ring-rose-500/25"
                    : "border-border-light focus:ring-brand-purple/25"
                )}
              />
            </div>
            <div>
              <label
                htmlFor="payroll-link-phone"
                className="block text-[11px] font-bold text-text-secondary mb-1"
              >
                Verified Employee Phone
              </label>
              <input
                id="payroll-link-phone"
                type="tel"
                value={payoutLinkPhone}
                onChange={(e) => setPayoutLinkPhone(e.target.value)}
                placeholder="+91 98400 12345"
                className={cn(
                  "w-full px-3 py-2 rounded-xl bg-card border text-xs font-semibold text-text-primary tabular-nums focus:outline-none focus:ring-2",
                  payoutLinkPhone.trim() && !isValidPhone(payoutLinkPhone)
                    ? "border-rose-400 focus:ring-rose-500/25"
                    : "border-border-light focus:ring-brand-purple/25"
                )}
              />
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              Gateway-managed claim link masked in UI as{" "}
              <strong className="font-bold">
                {maskPayoutLinkContact({ email: payoutLinkEmail, phone: payoutLinkPhone })}
              </strong>{" "}
              and settled only upon webhook UTR callback.
            </span>
          </div>
        </div>
      )}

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
          <span>{saving ? "Saving..." : "Save Profile"}</span>
        </button>
      </div>
    </form>
  );
}
