export const FEATURES = {
  KPI: process.env.NEXT_PUBLIC_FEATURE_KPI === 'true',
  TASKS: process.env.NEXT_PUBLIC_FEATURE_TASKS === 'true',
  LOCATIONS: process.env.NEXT_PUBLIC_FEATURE_LOCATIONS === 'true',
  SHIFTS: process.env.NEXT_PUBLIC_FEATURE_SHIFTS === 'true',
  AUDITS: process.env.NEXT_PUBLIC_FEATURE_AUDITS === 'true',
};

export function isKpiEnabledForUser(_email?: string | null): boolean {
  return FEATURES.KPI;
}

export function isTasksEnabledForUser(_email?: string | null): boolean {
  return FEATURES.TASKS;
}

export function isMfaBypassedForTestUser(_email?: string | null): boolean {
  return false;
}
