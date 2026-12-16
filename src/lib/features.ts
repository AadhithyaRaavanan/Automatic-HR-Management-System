export const FEATURES = {
  KPI: process.env.NEXT_PUBLIC_FEATURE_KPI !== 'false',
  TASKS: process.env.NEXT_PUBLIC_FEATURE_TASKS !== 'false',
  LOCATIONS: process.env.NEXT_PUBLIC_FEATURE_LOCATIONS === 'true',
  SHIFTS: process.env.NEXT_PUBLIC_FEATURE_SHIFTS === 'true',
  AUDITS: process.env.NEXT_PUBLIC_FEATURE_AUDITS === 'true',
};

const KPI_TASKS_TEST_EMAILS = new Set([
  "kpi-tasks-admin@zenxea.com",
  "kpi-tasks-employee@zenxea.com",
]);

function normalizeTestEmail(email?: string | null): string {
  return String(email || "").trim().toLowerCase();
}

function isTestBypassEnvironment(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  return (
    process.env.NODE_ENV === "test" ||
    process.env.ENABLE_KPI_TASKS_TEST_BYPASS === "true" ||
    process.env.NEXT_PUBLIC_DEMO_MODE === "true"
  );
}

export function isKpiTasksTestUser(email?: string | null): boolean {
  if (!isTestBypassEnvironment()) return false;
  return KPI_TASKS_TEST_EMAILS.has(normalizeTestEmail(email));
}

export function isKpiEnabledForUser(
  email?: string | null,
  role?: string | null
): boolean {
  if (role !== undefined && role !== null && String(role).trim().toLowerCase() !== "admin") {
    return false;
  }
  return FEATURES.KPI || isKpiTasksTestUser(email);
}

export function isTasksEnabledForUser(email?: string | null): boolean {
  return FEATURES.TASKS || isKpiTasksTestUser(email);
}

export function isMfaBypassedForTestUser(email?: string | null): boolean {
  if (process.env.NODE_ENV === "production") return false;
  if (process.env.NODE_ENV !== "test" && process.env.ENABLE_KPI_TASKS_TEST_BYPASS !== "true") {
    return false;
  }
  return isKpiTasksTestUser(email);
}
