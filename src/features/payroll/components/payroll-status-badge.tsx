"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  RefreshCw,
  Send,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type UnifiedPayrollStatus =
  | "Draft"
  | "Ready"
  | "Blocked"
  | "Stale"
  | "Approved"
  | "Published"
  | "Paid"
  | "Preview";

interface StatusConfigItem {
  label: string;
  className: string;
  icon: LucideIcon;
  description: string;
}

export const UNIFIED_PAYROLL_STATUS_CONFIG: Record<UnifiedPayrollStatus, StatusConfigItem> = {
  Draft: {
    label: "Draft",
    className: "bg-card-subtle text-text-secondary border-border-light",
    icon: FileText,
    description: "Draft calculation saved or pending finalization",
  },
  Preview: {
    label: "Preview",
    className: "bg-sky-50 text-sky-800 border-sky-200",
    icon: Clock,
    description: "Provisional mid-month preview before period close",
  },
  Ready: {
    label: "Ready",
    className: "bg-teal-50 text-teal-800 border-teal-200",
    icon: CheckCircle2,
    description: "All checks passed and ready for approval",
  },
  Blocked: {
    label: "Blocked",
    className: "bg-amber-50 text-amber-800 border-amber-200",
    icon: AlertTriangle,
    description: "Has missing salary, zero net pay, or attendance issues",
  },
  Stale: {
    label: "Stale",
    className: "bg-orange-50 text-orange-800 border-orange-200",
    icon: RefreshCw,
    description: "Inputs changed since last calculation; recalculate needed",
  },
  Approved: {
    label: "Approved",
    className: "bg-blue-50 text-blue-700 border-blue-200",
    icon: ShieldCheck,
    description: "Approved by HR/Admin and queued for payout",
  },
  Published: {
    label: "Published",
    className: "bg-indigo-50 text-indigo-700 border-indigo-200",
    icon: Send,
    description: "Payslip published to employee self-service",
  },
  Paid: {
    label: "Paid",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
    icon: CheckCircle2,
    description: "Payout settled and verified",
  },
};

export const UNIFIED_STATUS_LEGEND_ORDER: UnifiedPayrollStatus[] = [
  "Draft",
  "Ready",
  "Blocked",
  "Stale",
  "Approved",
  "Published",
  "Paid",
];

export function normalizeUnifiedPayrollStatus(raw: string): UnifiedPayrollStatus {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "paid") return "Paid";
  if (s === "published") return "Published";
  if (s === "approved") return "Approved";
  if (s === "stale") return "Stale";
  if (s === "blocked" || s === "needs_review" || s === "needs review" || s.includes("blocked")) {
    return "Blocked";
  }
  if (s === "ready" || s.includes("ready")) return "Ready";
  if (s === "preview") return "Preview";
  return "Draft";
}

export function PayrollStatusBadge({
  status,
  label,
  title,
  className,
}: {
  status: UnifiedPayrollStatus | string;
  label?: string;
  title?: string;
  className?: string;
}) {
  const normalized = normalizeUnifiedPayrollStatus(status);
  const cfg = UNIFIED_PAYROLL_STATUS_CONFIG[normalized];
  const Icon = cfg.icon;
  const displayLabel = label || cfg.label;

  return (
    <span
      title={title || cfg.description}
      data-payroll-status={normalized}
      className={cn(
        "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold tracking-wide border whitespace-nowrap",
        cfg.className,
        className
      )}
    >
      <Icon className="w-3 h-3 shrink-0" aria-hidden="true" />
      <span>{displayLabel}</span>
    </span>
  );
}

export function PayrollStatusLegend({
  className,
  activeStatus = null,
  onSelectStatus,
}: {
  className?: string;
  activeStatus?: UnifiedPayrollStatus | null;
  onSelectStatus?: (status: UnifiedPayrollStatus | null) => void;
}) {
  return (
    <div
      role="region"
      aria-label="Payroll status legend"
      className={cn(
        "flex flex-wrap items-center gap-2 px-3 py-2 rounded-xl bg-card-subtle/60 border border-border-light text-[11px]",
        className
      )}
    >
      <span className="text-[10px] font-bold uppercase tracking-wider text-text-tertiary mr-1">
        Statuses:
      </span>
      {UNIFIED_STATUS_LEGEND_ORDER.map((status) => {
        if (!onSelectStatus) {
          return <PayrollStatusBadge key={status} status={status} />;
        }
        const isActive = activeStatus === status;
        return (
          <button
            key={status}
            type="button"
            aria-pressed={isActive}
            aria-label={`Filter by ${status} status`}
            onClick={() => onSelectStatus(isActive ? null : status)}
            className={cn(
              "rounded-full transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-purple/30",
              isActive
                ? "ring-2 ring-brand-purple/60 ring-offset-1 shadow-xs"
                : activeStatus
                ? "opacity-60 hover:opacity-100"
                : "hover:opacity-90"
            )}
          >
            <PayrollStatusBadge status={status} />
          </button>
        );
      })}
    </div>
  );
}
