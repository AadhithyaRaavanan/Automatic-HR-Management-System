export const FEATURES = {
  KPI: process.env.NEXT_PUBLIC_FEATURE_KPI === 'true',
  TASKS: process.env.NEXT_PUBLIC_FEATURE_TASKS === 'true',
  LOCATIONS: process.env.NEXT_PUBLIC_FEATURE_LOCATIONS === 'true',
  SHIFTS: process.env.NEXT_PUBLIC_FEATURE_SHIFTS === 'true',
  AUDITS: process.env.NEXT_PUBLIC_FEATURE_AUDITS === 'true',
};
