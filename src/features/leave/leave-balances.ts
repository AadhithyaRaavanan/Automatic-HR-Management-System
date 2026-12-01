import type { LeaveBalance } from "./types";

function getTodayIsoInKolkata(referenceDate?: string): string {
  if (referenceDate) return referenceDate;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function isBalancePeriodActive(b: LeaveBalance, todayIso: string): boolean {
  if (!b.period_start || !b.period_end) return true;
  return b.period_start <= todayIso && b.period_end >= todayIso;
}

function balancePriorityScore(b: LeaveBalance, todayIso: string): [number, number, string, string, number] {
  const activePeriod = isBalancePeriodActive(b, todayIso) ? 1 : 0;
  const activeType = b.leave_types?.is_active === false ? 0 : 1;
  const periodEnd = b.period_end || "";
  const periodStart = b.period_start || "";
  const allocated = Number(b.allocated || 0);
  return [activePeriod, activeType, periodEnd, periodStart, allocated];
}

function compareScores(
  a: [number, number, string, string, number],
  b: [number, number, string, string, number]
): number {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] > b[i]) return 1;
    if (a[i] < b[i]) return -1;
  }
  return 0;
}

/**
 * Deduplicates leave balance rows so each leave type appears at most once for an employee.
 * Prefers balances matching the active leave period (`period_start <= today <= period_end`),
 * then active leave types and latest period bounds.
 */
export function deduplicateLeaveBalances(
  balances: LeaveBalance[],
  referenceDate?: string
): LeaveBalance[] {
  if (!Array.isArray(balances) || balances.length === 0) return [];

  const todayIso = getTodayIsoInKolkata(referenceDate);
  const activePeriodRows = balances.filter((b) => isBalancePeriodActive(b, todayIso));
  const pool = activePeriodRows.length > 0 ? activePeriodRows : balances;

  const chosenByType = new Map<string, LeaveBalance>();
  const aliasToKey = new Map<string, string>();

  for (const row of pool) {
    if (!row) continue;

    const idKey = row.leave_type_id ? `id:${row.leave_type_id}` : "";
    const codeKey = row.leave_types?.code
      ? `code:${row.leave_types.code.trim().toUpperCase()}`
      : "";
    const nameKey = row.leave_types?.name
      ? `name:${row.leave_types.name.trim().toLowerCase()}`
      : "";

    const existingCanonical =
      (idKey && aliasToKey.get(idKey)) ||
      (codeKey && aliasToKey.get(codeKey)) ||
      (nameKey && aliasToKey.get(nameKey)) ||
      idKey ||
      codeKey ||
      nameKey ||
      `row:${row.id}`;

    if (idKey) aliasToKey.set(idKey, existingCanonical);
    if (codeKey) aliasToKey.set(codeKey, existingCanonical);
    if (nameKey) aliasToKey.set(nameKey, existingCanonical);

    const prev = chosenByType.get(existingCanonical);
    if (!prev) {
      chosenByType.set(existingCanonical, row);
      continue;
    }

    const rowScore = balancePriorityScore(row, todayIso);
    const prevScore = balancePriorityScore(prev, todayIso);
    if (compareScores(rowScore, prevScore) > 0) {
      chosenByType.set(existingCanonical, row);
    }
  }

  return Array.from(chosenByType.values());
}
