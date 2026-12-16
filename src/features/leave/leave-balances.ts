import type { LeaveBalance, LeavePolicy, LeaveType } from "./types";
import { normalizeLeaveCategoryCode } from "./zenxea-leave-engine";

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

const CANONICAL_LEAVE_NAMES: Record<"CL" | "EL" | "SL", string> = {
  CL: "Casual Leave",
  EL: "Earned Leave",
  SL: "Sick Leave",
};

/**
 * Resolves a leave type's code and display name to a canonical category key
 * (`CL`, `EL`, `SL`, `UNPAID`, or normalized code).
 * Aliases such as `"Privilege Leave"` / `"PL"` normalize to `"EL"`.
 */
export function resolveCanonicalLeaveCategory(
  code?: string | null,
  name?: string | null
): string {
  const byCode = normalizeLeaveCategoryCode(code);
  if (byCode === "EL" || byCode === "CL" || byCode === "SL") {
    return byCode;
  }
  const cleanName = String(name || "").trim().toUpperCase();
  if (
    cleanName.includes("EARNED") ||
    cleanName.includes("PRIVILEGE") ||
    cleanName === "EL" ||
    cleanName === "PL"
  ) {
    return "EL";
  }
  if (cleanName.includes("CASUAL") || cleanName === "CL") {
    return "CL";
  }
  if (
    cleanName.includes("SICK") ||
    cleanName.includes("MEDICAL") ||
    cleanName === "SL"
  ) {
    return "SL";
  }
  if (
    byCode === "UNPAID" ||
    byCode === "LWP" ||
    byCode === "UL" ||
    cleanName.includes("UNPAID") ||
    cleanName.includes("LOSS OF PAY") ||
    cleanName.includes("WITHOUT PAY")
  ) {
    return "UNPAID";
  }
  return byCode;
}

export interface DeduplicateLeaveTypesOptions {
  balances?: LeaveBalance[];
  policies?: LeavePolicy[];
  organizationId?: string | null;
  unpaidLeaveEnabled?: boolean;
  filterUnconfiguredUnpaid?: boolean;
}

/**
 * Deduplicates leave types by canonical category (`CL`, `EL`, `SL`, ...),
 * normalizes aliases like `"Privilege Leave"` -> `"Earned Leave (EL)"`,
 * prefers records linked to an employee's existing balance or org, and omits
 * unconfigured `"Unpaid Leave"` unless explicitly enabled by policy.
 */
export function deduplicateLeaveTypes(
  leaveTypes: LeaveType[],
  options: DeduplicateLeaveTypesOptions = {}
): LeaveType[] {
  if (!Array.isArray(leaveTypes) || leaveTypes.length === 0) return [];

  const {
    balances = [],
    policies = [],
    organizationId = null,
    unpaidLeaveEnabled = false,
    filterUnconfiguredUnpaid = true,
  } = options;

  const balanceTypeIds = new Set(balances.map((b) => b.leave_type_id).filter(Boolean));
  const enabledPolicyTypeIds = new Set(
    policies
      .filter((p) => Number(p.yearly_quota || 0) > 0)
      .map((p) => p.leave_type_id)
      .filter(Boolean)
  );
  const allPolicyTypeIds = new Set(policies.map((p) => p.leave_type_id).filter(Boolean));

  const scoreCandidate = (lt: LeaveType, canonical: string): number => {
    let score = 0;
    if (balanceTypeIds.has(lt.id)) score += 1000;
    if (organizationId && lt.organization_id === organizationId) score += 200;
    if (allPolicyTypeIds.has(lt.id)) score += 50;
    if (String(lt.code || "").trim().toUpperCase() === canonical) score += 20;
    if (
      canonical === "EL" &&
      String(lt.name || "").trim().toLowerCase().includes("earned")
    ) {
      score += 10;
    }
    if (lt.is_paid !== false) score += 2;
    return score;
  };

  const chosen = new Map<string, { item: LeaveType; score: number }>();

  for (const lt of leaveTypes) {
    if (!lt || lt.is_active === false) continue;

    const canonical = resolveCanonicalLeaveCategory(lt.code, lt.name);
    const isUnpaidCategory =
      canonical === "UNPAID" ||
      (lt.is_paid === false && !["EL", "CL", "SL"].includes(canonical));

    if (
      filterUnconfiguredUnpaid &&
      isUnpaidCategory &&
      !unpaidLeaveEnabled &&
      !enabledPolicyTypeIds.has(lt.id)
    ) {
      continue;
    }

    const normalizedName =
      canonical === "CL" || canonical === "EL" || canonical === "SL"
        ? CANONICAL_LEAVE_NAMES[canonical]
        : String(lt.name || canonical).trim();

    const normalizedItem: LeaveType = {
      ...lt,
      code: canonical,
      name: normalizedName,
    };

    const score = scoreCandidate(lt, canonical);
    const prev = chosen.get(canonical);
    if (!prev || score > prev.score) {
      chosen.set(canonical, { item: normalizedItem, score });
    }
  }

  const orderRank = (code: string) => {
    if (code === "CL") return 0;
    if (code === "EL") return 1;
    if (code === "SL") return 2;
    return 3;
  };

  return Array.from(chosen.values())
    .map((v) => v.item)
    .sort((a, b) => {
      const ra = orderRank(a.code);
      const rb = orderRank(b.code);
      if (ra !== rb) return ra - rb;
      return a.name.localeCompare(b.name);
    });
}

const SEPARATE_CATEGORY_DEFAULTS: Array<{
  code: "CL" | "SL" | "EL";
  name: string;
  fallbackId: string;
}> = [
  { code: "CL", name: "Casual Leave", fallbackId: "00000000-0000-0000-0000-000000000001" },
  { code: "SL", name: "Sick Leave", fallbackId: "00000000-0000-0000-0000-000000000002" },
  { code: "EL", name: "Earned Leave", fallbackId: "00000000-0000-0000-0000-000000000003" },
];

/**
 * Ensures Casual Leave (CL), Sick Leave (SL), and Earned Leave (EL) each render as
 * completely separate balance cards even before HR allocates rows (`0d` values, no fake ledger).
 */
export function ensureSeparateCategoryBalances(
  balances: LeaveBalance[],
  leaveTypes: LeaveType[] = [],
  employeeId?: string | null,
  organizationId?: string | null
): LeaveBalance[] {
  const deduped = deduplicateLeaveBalances(balances);
  const byCategory = new Map<string, LeaveBalance>();

  for (const row of deduped) {
    const cat = resolveCanonicalLeaveCategory(row.leave_types?.code, row.leave_types?.name);
    if (cat === "UNPAID" || row.leave_types?.is_paid === false) continue;
    if (!byCategory.has(cat)) {
      byCategory.set(cat, row);
    }
  }

  const curYear = new Date().getFullYear();
  const orgId = organizationId || "00000000-0000-0000-0000-000000000001";
  const empId = employeeId || "self";

  for (const def of SEPARATE_CATEGORY_DEFAULTS) {
    if (byCategory.has(def.code)) continue;
    const matchedType = leaveTypes.find(
      (lt) => resolveCanonicalLeaveCategory(lt.code, lt.name) === def.code
    );
    const typeId = matchedType?.id || def.fallbackId;
    byCategory.set(def.code, {
      id: `unallocated-${empId}-${def.code}`,
      organization_id: matchedType?.organization_id || orgId,
      employee_id: empId,
      leave_type_id: typeId,
      period_start: `${curYear}-01-01`,
      period_end: `${curYear}-12-31`,
      allocated: 0,
      used: 0,
      carried_forward: 0,
      adjusted: 0,
      leave_types: matchedType || {
        id: typeId,
        organization_id: orgId,
        name: def.name,
        code: def.code,
        is_paid: true,
        is_active: true,
      },
    });
  }

  const rank = (code: string) =>
    code === "CL" ? 0 : code === "SL" ? 1 : code === "EL" ? 2 : 3;

  return Array.from(byCategory.entries())
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([, row]) => row);
}
