"use client";

import * as React from "react";
import { Calendar } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  PAYROLL_MONTH_NAMES,
  getPayrollYearOptions,
} from "@/features/payroll/mock-data";

interface PayrollPeriodSelectorProps {
  value: string; // "YYYY-MM"
  onChange: (monthKey: string) => void;
  monthId?: string;
  yearId?: string;
  className?: string;
}

export function PayrollPeriodSelector({
  value,
  onChange,
  monthId,
  yearId,
  className,
}: PayrollPeriodSelectorProps) {
  const [rawYear, rawMonth] = value.split("-");
  const selectedYear = /^\d{4}$/.test(rawYear || "") ? rawYear : "2026";
  const selectedMonth = /^\d{2}$/.test(rawMonth || "") ? rawMonth : "11";

  const years = React.useMemo(() => {
    const base = getPayrollYearOptions();
    const numericSelected = Number(selectedYear);
    if (!base.includes(numericSelected)) {
      return [numericSelected, ...base].sort((a, b) => b - a);
    }
    return base;
  }, [selectedYear]);

  return (
    <div className={cn("inline-flex items-center gap-1.5", className)}>
      <div className="relative">
        <Calendar className="w-3.5 h-3.5 text-text-secondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <select
          id={monthId}
          aria-label="Select payroll month"
          value={selectedMonth}
          onChange={(e) => onChange(`${selectedYear}-${e.target.value}`)}
          className="pl-8 pr-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs font-bold text-text-primary cursor-pointer"
        >
          {PAYROLL_MONTH_NAMES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
      </div>

      <select
        id={yearId}
        aria-label="Select payroll year"
        value={selectedYear}
        onChange={(e) => onChange(`${e.target.value}-${selectedMonth}`)}
        className="px-3 py-2 rounded-xl bg-card-subtle border border-border-light text-xs font-bold text-text-primary tabular-nums cursor-pointer"
      >
        {years.map((y) => (
          <option key={y} value={String(y)}>
            {y}
          </option>
        ))}
      </select>
    </div>
  );
}
