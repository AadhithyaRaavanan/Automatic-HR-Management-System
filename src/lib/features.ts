export const FEATURES = {
  KPI: process.env.NEXT_PUBLIC_FEATURE_KPI === 'true',
  TASKS: process.env.NEXT_PUBLIC_FEATURE_TASKS === 'true',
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

export function isKpiTasksTestUser(email?: string | null): boolean {
  return KPI_TASKS_TEST_EMAILS.has(normalizeTestEmail(email));
}

export function isKpiEnabledForUser(email?: string | null): boolean {
  return FEATURES.KPI || isKpiTasksTestUser(email);
}

export function isTasksEnabledForUser(email?: string | null): boolean {
  return FEATURES.TASKS || isKpiTasksTestUser(email);
}

export function isMfaBypassedForTestUser(email?: string | null): boolean {
  return isKpiTasksTestUser(email);
}
