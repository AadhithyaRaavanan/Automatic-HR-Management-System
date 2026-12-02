export const FEATURES = {
  KPI: process.env.NEXT_PUBLIC_FEATURE_KPI === 'true',
  TASKS: process.env.NEXT_PUBLIC_FEATURE_TASKS === 'true',
  LOCATIONS: process.env.NEXT_PUBLIC_FEATURE_LOCATIONS === 'true',
  SHIFTS: process.env.NEXT_PUBLIC_FEATURE_SHIFTS === 'true',
  AUDITS: process.env.NEXT_PUBLIC_FEATURE_AUDITS === 'true',
};

const TASK_KPI_PREVIEW_EMAILS = new Set([
  "kpi.admin.test@zenxea.com",
  "kpi.emp.test@zenxea.com",
]);

export function isKpiEnabledForUser(email?: string | null): boolean {
  if (FEATURES.KPI) return true;
  if (!email) return false;
  return TASK_KPI_PREVIEW_EMAILS.has(email.trim().toLowerCase());
}

export function isTasksEnabledForUser(email?: string | null): boolean {
  if (FEATURES.TASKS) return true;
  if (!email) return false;
  return TASK_KPI_PREVIEW_EMAILS.has(email.trim().toLowerCase());
}

export function isMfaBypassedForTestUser(email?: string | null): boolean {
  if (!email) return false;
  return TASK_KPI_PREVIEW_EMAILS.has(email.trim().toLowerCase());
}
