"use client";

import * as React from "react";
import { Building2, Link2, Smartphone } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  PaymentMethodType,
  resolvePaymentProviderDisplay,
} from "@/features/payroll/mock-data";

interface PaymentProviderBadgeProps {
  paymentMethod?: PaymentMethodType | string | null;
  maskedDestination?: string | null;
  payoutReference?: string | null;
  status?: string | null;
  showDestination?: boolean;
  className?: string;
}

export function PaymentProviderBadge({
  paymentMethod,
  maskedDestination,
  payoutReference,
  status,
  showDestination = true,
  className,
}: PaymentProviderBadgeProps) {
  const info = resolvePaymentProviderDisplay({
    paymentMethod,
    maskedDestination,
    payoutReference,
    status,
  });

  const Icon =
    info.method === "upi"
      ? Smartphone
      : info.method === "payout_link"
      ? Link2
      : Building2;

  return (
    <div className={cn("inline-flex flex-wrap items-center gap-2", className)}>
      <span
        className={cn(
          "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-extrabold tracking-tight",
          info.badgeClassName
        )}
      >
        <span
          className="inline-flex items-center justify-center w-4 h-4 rounded text-[9px] font-black text-white shrink-0"
          style={{ backgroundColor: info.accentHex }}
          aria-hidden="true"
        >
          {info.providerCode.slice(0, 2)}
        </span>
        <Icon className="w-3 h-3 shrink-0 opacity-80" aria-hidden="true" />
        <span>{info.methodLabel}</span>
      </span>

      {showDestination && info.displayDestination && (
        <span className="text-[11px] font-semibold text-text-secondary tabular-nums break-all">
          {info.displayDestination}
        </span>
      )}
    </div>
  );
}
