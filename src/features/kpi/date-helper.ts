// ============================================================================
// Asia/Kolkata Date Helper for KPI Module
// Guaranteed zero-UTC-shift calendar calculations for period ranges and presets
// ============================================================================

export type KpiPeriodPreset = "week" | "month" | "quarter" | "custom";

export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Returns today's YYYY-MM-DD date in Asia/Kolkata timezone.
 */
export function getKolkataToday(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(new Date());

  const year = parts.find((p) => p.type === "year")?.value || "2026";
  const month = parts.find((p) => p.type === "month")?.value || "11";
  const day = parts.find((p) => p.type === "day")?.value || "20";

  return `${year}-${pad2(Number(month))}-${pad2(Number(day))}`;
}

/**
 * Returns { year, month, day } of today in Asia/Kolkata timezone. (month is 1..12)
 */
export function getKolkataTodayParts(): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(new Date());

  const year = Number(parts.find((p) => p.type === "year")?.value || 2026);
  const month = Number(parts.find((p) => p.type === "month")?.value || 11);
  const day = Number(parts.find((p) => p.type === "day")?.value || 20);

  return { year, month, day };
}

export interface KpiHistoryPeriodSlice {
  label: string;
  from: string;
  to: string;
}

/**
 * Generates Sunday-aligned week, calendar month, or calendar quarter buckets
 * for KPI history charts (`Hours & Attendance`, `Reliability Balance`, `Performance Trend`).
 */
export function calculateKpiHistoricalPeriods(
  count: number,
  periodType: string = "month",
  referenceTodayIso?: string
): KpiHistoryPeriodSlice[] {
  const slices: KpiHistoryPeriodSlice[] = [];
  const todayIso = referenceTodayIso || getKolkataToday();
  const [curYear, curMonth, curDay] = referenceTodayIso
    ? referenceTodayIso.split("-").map(Number)
    : (() => {
        const p = getKolkataTodayParts();
        return [p.year, p.month, p.day];
      })();

  for (let i = count - 1; i >= 0; i--) {
    if (periodType === "week") {
      const anchor = new Date(Date.UTC(curYear, curMonth - 1, curDay));
      const shifted = new Date(anchor.getTime() - i * 7 * 24 * 60 * 60 * 1000);
      const shiftedIso = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
      const { from: fromStr, to: weekEndStr } = getKolkataWeekBounds(shiftedIso);
      const [, startM, startD] = fromStr.split("-").map(Number);
      const label = `${startD} ${MONTH_SHORT[startM - 1]}`;
      slices.push({
        label,
        from: fromStr,
        to: weekEndStr > todayIso ? todayIso : weekEndStr,
      });
    } else if (periodType === "quarter") {
      const totalMonths = curYear * 12 + (curMonth - 1) - i * 3;
      const y = Math.floor(totalMonths / 12);
      const m = totalMonths % 12;
      const q = Math.floor(m / 3) + 1;
      const qStartMonth = (q - 1) * 3 + 1;
      const qEndMonth = q * 3;
      const lastDay = new Date(y, qEndMonth, 0).getDate();
      const from = `${y}-${pad2(qStartMonth)}-01`;
      const end = `${y}-${pad2(qEndMonth)}-${pad2(lastDay)}`;
      slices.push({
        label: `Q${q} ${y}`,
        from,
        to: end > todayIso ? todayIso : end,
      });
    } else {
      const totalMonths = curYear * 12 + (curMonth - 1) - i;
      const y = Math.floor(totalMonths / 12);
      const m = totalMonths % 12;
      const monthNum = m + 1;
      const lastDay = new Date(y, monthNum, 0).getDate();
      const from = `${y}-${pad2(monthNum)}-01`;
      const end = `${y}-${pad2(monthNum)}-${pad2(lastDay)}`;
      const label = MONTH_SHORT[m];
      slices.push({
        label,
        from,
        to: end > todayIso ? todayIso : end,
      });
    }
  }

  return slices;
}

/**
 * Returns Sunday..Saturday ISO bounds for the week containing `isoDate` (YYYY-MM-DD).
 * Matches the Sunday-first calendar grid (`Sun..Sat`).
 */
export function getKolkataWeekBounds(isoDate: string): { from: string; to: string } {
  const [y, m, d] = isoDate.split("-").map(Number);
  const anchor = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = anchor.getUTCDay(); // 0 = Sunday .. 6 = Saturday
  const start = new Date(anchor.getTime() - dayOfWeek * 24 * 60 * 60 * 1000);
  const end = new Date(start.getTime() + 6 * 24 * 60 * 60 * 1000);
  return {
    from: `${start.getUTCFullYear()}-${pad2(start.getUTCMonth() + 1)}-${pad2(start.getUTCDate())}`,
    to: `${end.getUTCFullYear()}-${pad2(end.getUTCMonth() + 1)}-${pad2(end.getUTCDate())}`,
  };
}

/**
 * Computes exact Asia/Kolkata date ranges for period presets.
 * Default period: current month to date (e.g. 2026-11-01 to 2026-11-20).
 */
export function getKolkataPresetDates(
  preset: KpiPeriodPreset,
  baseYear?: number,
  baseMonth?: number // 1-based (1..12)
): { from: string; to: string } {
  const { year: nowYear, month: nowMonth, day: nowDay } = getKolkataTodayParts();
  const todayStr = `${nowYear}-${pad2(nowMonth)}-${pad2(nowDay)}`;

  const y = baseYear !== undefined ? baseYear : nowYear;
  const m = baseMonth !== undefined ? baseMonth : nowMonth;

  if (preset === "month") {
    const from = `${y}-${pad2(m)}-01`;
    const lastDayOfMonth = new Date(y, m, 0).getDate();
    const endOfMonth = `${y}-${pad2(m)}-${pad2(lastDayOfMonth)}`;
    // If viewing the active current month, default 'to' is current date in Kolkata
    const to = y === nowYear && m === nowMonth && todayStr < endOfMonth ? todayStr : endOfMonth;
    return { from, to };
  }

  if (preset === "week") {
    // Sunday-aligned week containing the target date, clamped to today for the active week
    const targetIso = `${y}-${pad2(m)}-${pad2(nowDay)}`;
    const bounds = getKolkataWeekBounds(targetIso);
    return {
      from: bounds.from,
      to: bounds.from <= todayStr && bounds.to > todayStr ? todayStr : bounds.to,
    };
  }

  if (preset === "quarter") {
    const q = Math.floor((m - 1) / 3); // 0..3
    const qStartMonth = q * 3 + 1;
    const qEndMonth = (q + 1) * 3;
    const from = `${y}-${pad2(qStartMonth)}-01`;
    const lastDayOfQ = new Date(y, qEndMonth, 0).getDate();
    const endOfQ = `${y}-${pad2(qEndMonth)}-${pad2(lastDayOfQ)}`;
    const to =
      y === nowYear && nowMonth >= qStartMonth && nowMonth <= qEndMonth && todayStr < endOfQ
        ? todayStr
        : endOfQ;
    return { from, to };
  }

  // Custom fallback
  return { from: `${y}-${pad2(m)}-01`, to: todayStr };
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

const MONTH_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
];

/**
 * Builds the period label from the exact local start date without UTC conversion.
 * Format for month-to-date: "November 2026 (to 20 Nov)"
 */
export function formatKpiPeriodLabel(
  preset: KpiPeriodPreset,
  from: string,
  to: string
): string {
  if (!from || !to) return "";

  const [y, m, d] = from.split("-").map(Number);
  const [toY, toM, toD] = to.split("-").map(Number);
  const todayIso = getKolkataToday();

  if (preset === "month") {
    const monthName = MONTH_NAMES[m - 1] || "Month";
    const lastDay = new Date(y, m, 0).getDate();
    if (y === toY && m === toM && toD < lastDay) {
      return `${d}–${toD} ${monthName} · Month to date`;
    }
    if (y === toY && m === toM && d === 1 && toD === lastDay) {
      return `${monthName} ${y}`;
    }
    return `${d} ${MONTH_SHORT[m - 1]} – ${toD} ${MONTH_SHORT[toM - 1]} ${toY}`;
  }

  if (preset === "week") {
    const suffix = to === todayIso ? " · Week to date" : ` ${toY}`;
    if (y === toY && m === toM) {
      return `${d}–${toD} ${MONTH_NAMES[m - 1]}${suffix}`;
    }
    return `${d} ${MONTH_SHORT[m - 1]} – ${toD} ${MONTH_SHORT[toM - 1]}${suffix}`;
  }

  if (preset === "quarter") {
    const q = Math.floor((m - 1) / 3) + 1;
    const qEndMonth = q * 3;
    const lastDay = new Date(y, qEndMonth, 0).getDate();
    if (toY === y && (toM < qEndMonth || toD < lastDay)) {
      return `Q${q} ${y} · Quarter to date`;
    }
    return `Q${q} ${y}`;
  }

  if (y === toY && m === toM) {
    return `${d}–${toD} ${MONTH_NAMES[m - 1]} ${toY} · Custom`;
  }
  return `${d} ${MONTH_SHORT[m - 1]} – ${toD} ${MONTH_SHORT[toM - 1]} ${toY} · Custom`;
}

/**
 * Compact label used in period navigation stepper button.
 */
export function formatKpiStepperLabel(
  preset: KpiPeriodPreset,
  from: string,
  to: string
): string {
  if (!from || !to) return "";
  const [y, m, d] = from.split("-").map(Number);
  const [toY, toM, toD] = to.split("-").map(Number);

  if (preset === "month") {
    return `${MONTH_NAMES[m - 1] || "Month"} ${y}`;
  }
  if (preset === "quarter") {
    const q = Math.floor((m - 1) / 3) + 1;
    return `Q${q} ${y}`;
  }
  if (y === toY && m === toM) {
    return `${d}–${toD} ${MONTH_SHORT[m - 1]} ${y}`;
  }
  return `${d} ${MONTH_SHORT[m - 1]} – ${toD} ${MONTH_SHORT[toM - 1]} ${toY}`;
}
