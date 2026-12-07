export type PaymentMethodType = "upi" | "net_banking" | "payout_link";
export type NetBankingRailType = "IMPS" | "NEFT" | "RTGS" | "NACH_BULK";

export const ALLOWED_PAYMENT_METHODS: readonly PaymentMethodType[] = [
  "upi",
  "net_banking",
  "payout_link",
] as const;

export const NET_BANKING_RAILS: ReadonlyArray<{
  value: NetBankingRailType;
  label: string;
  description: string;
}> = [
  { value: "IMPS", label: "IMPS", description: "Instant 24x7 interbank transfer" },
  { value: "NEFT", label: "NEFT", description: "Automated half-hourly RBI batch" },
  { value: "RTGS", label: "RTGS", description: "Real-time high-value gross settlement" },
  { value: "NACH_BULK", label: "NACH Bulk", description: "Automated bulk mandate clearing" },
] as const;

export function isSupportedPaymentMethod(raw: unknown): raw is PaymentMethodType {
  const normalized = String(raw || "").trim().toLowerCase();
  return (
    normalized === "upi" ||
    normalized === "net_banking" ||
    normalized === "payout_link"
  );
}

export function isSupportedNetBankingRail(raw: unknown): raw is NetBankingRailType {
  const normalized = String(raw || "").trim().toUpperCase();
  return (
    normalized === "IMPS" ||
    normalized === "NEFT" ||
    normalized === "RTGS" ||
    normalized === "NACH_BULK"
  );
}

export function formatPaymentMethodLabel(method?: PaymentMethodType | string | null): string {
  const normalized = String(method || "").trim().toLowerCase();
  if (normalized === "upi") return "UPI";
  if (normalized === "payout_link") return "Automated Payout Link";
  return "NetBanking";
}
export type LeaveCategoryCode = "CL" | "SL" | "EL";

export type PayrollRunStatus =
  | "DRAFT"
  | "NEEDS_REVIEW"
  | "APPROVED"
  | "PAYOUT_PENDING"
  | "PAID"
  | "FAILED"
  | "RECONCILIATION_REQUIRED";

export function canManagePayroll(rawRole?: unknown): boolean {
  const normalized = String(rawRole || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  return normalized === "admin" || normalized === "hr" || normalized === "superadmin";
}

export function isPublishedPayslipStatus(status: PayrollRunStatus): boolean {
  return status === "PAID" || status === "PAYOUT_PENDING";
}

export function maskUpiId(upiId: string): string {
  const trimmed = upiId.trim();
  const atIdx = trimmed.indexOf("@");
  if (atIdx <= 0) return "••••";
  const handle = trimmed.slice(0, atIdx);
  const provider = trimmed.slice(atIdx);
  if (handle.length <= 2) return `${handle[0] || "*"}•••${provider}`;
  return `${handle.slice(0, 2)}••••${handle.slice(-2)}${provider}`;
}

export function maskBankAccount(account: string): string {
  const trimmed = account.trim();
  if (!trimmed) return "••••";
  const digits = trimmed.replace(/\s+/g, "");
  const last4 = digits.slice(-4);
  return `•••• •••• ${last4}`;
}

export function maskEmail(email: string): string {
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf("@");
  if (atIdx <= 0) return "••••";
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx);
  if (local.length <= 2) return `${local[0] || "*"}•••${domain}`;
  return `${local.slice(0, 2)}••••${local.slice(-2)}${domain}`;
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return "••••";
  const last4 = digits.slice(-4);
  return `••••••${last4}`;
}

export function maskPayoutLinkContact(params: {
  email?: string | null;
  phone?: string | null;
}): string {
  const email = (params.email || "").trim();
  const phone = (params.phone || "").trim();
  const parts: string[] = [];
  if (email) parts.push(maskEmail(email));
  if (phone) parts.push(maskPhone(phone));
  return parts.length > 0 ? parts.join(" · ") : "Verified contact masked";
}

export interface UpiPaymentDetails {
  upiId: string;
}

export interface NetBankingDetails {
  rail?: NetBankingRailType;
  bankName: string;
  accountHolder: string;
  maskedAccount: string;
  ifsc: string;
}

export interface PayoutLinkDetails {
  contactEmail: string;
  contactPhone: string;
}

export interface AnnualLeaveQuotas {
  cl: number;
  sl: number;
  el: number;
}

export interface PayProfile {
  employeeId: string;
  fullName: string;
  email: string;
  department: string;
  designation: string;
  monthlySalary: number;
  paymentMethod: PaymentMethodType;
  upi: UpiPaymentDetails;
  netBanking: NetBankingDetails;
  payoutLink?: PayoutLinkDetails;
  annualQuotas: AnnualLeaveQuotas;
  updatedAt: string;
}

export interface PayrollExceptionItem {
  id: string;
  date: string;
  type: "attendance_conflict" | "missing_salary_profile" | "payout_reconciliation";
  message: string;
  sourceHref: string;
  sourceLabel: string;
}

export interface PayrollMonthOption {
  monthKey: string;
  monthLabel: string;
  calendarDays: number;
  sundays: number;
  declaredHolidays: number;
  sundayHolidayOverlap: number;
  defaultStatus: PayrollRunStatus;
}

export interface EmployeeAttendanceSnapshot {
  employeeId: string;
  workedDays: number;
  cl: number;
  sl: number;
  el: number;
  lopDays: number;
  otherDeductions: number;
  exceptions?: PayrollExceptionItem[];
}

export interface LeaveCategoryBalanceBreakdown {
  code: LeaveCategoryCode;
  label: string;
  annualQuota: number;
  priorUsed: number;
  availableEnteringMonth: number;
  requested: number;
  redeemed: number;
  uncoveredExcess: number;
  remainingBalance: number;
}

export interface EmployeeLeaveQuotaSummary {
  categories: LeaveCategoryBalanceBreakdown[];
  totalRedeemed: number;
  totalUncoveredExcess: number;
}

export interface PayoutAlert {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeEmail: string;
  monthLabel: string;
  netPay: number;
  paymentMethodLabel: string;
  paymentReference: string;
  sentAt: string;
  inAppTitle: string;
  inAppBody: string;
  emailSubject: string;
  emailBody: string;
}

export interface AutomatedCalculationBreakdown {
  calendarDays: number;
  sundays: number;
  declaredHolidays: number;
  uniquePaidNonWorkingDays: number;
  scheduledWorkingDays: number;
  actualWorkedDays: number;
  approvedPaidLeaveDays: number;
  unpaidDays: number;
  payableWorkingDays: number;
  divisorDays: number;
  dailyRate: number;
  grossBasePay: number;
  lopDeduction: number;
  excessLeaveDeduction: number;
  totalDeductions: number;
  netPay: number;
}

export const DEFAULT_ANNUAL_QUOTAS: AnnualLeaveQuotas = {
  cl: 6,
  sl: 6,
  el: 12,
};

export function isValidUpiId(upiId: string): boolean {
  return /^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(upiId.trim());
}

export function isValidIfscCode(ifsc: string): boolean {
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc.trim().toUpperCase());
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

export function isValidPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15;
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(Math.round(amount));
}

function computeSingleCategoryBalance(params: {
  code: LeaveCategoryCode;
  label: string;
  annualQuota: number;
  priorUsed: number;
  requested: number;
}): LeaveCategoryBalanceBreakdown {
  const annualQuota = Math.max(0, params.annualQuota);
  const priorUsed = Math.max(0, params.priorUsed);
  const availableEnteringMonth = Math.max(0, annualQuota - priorUsed);
  const requested = Math.max(0, params.requested);
  const redeemed = Math.min(requested, availableEnteringMonth);
  const uncoveredExcess = Math.max(0, requested - redeemed);
  const remainingBalance = Math.max(0, availableEnteringMonth - redeemed);

  return {
    code: params.code,
    label: params.label,
    annualQuota,
    priorUsed,
    availableEnteringMonth,
    requested,
    redeemed,
    uncoveredExcess,
    remainingBalance,
  };
}

export function computeEmployeeLeaveQuotaSummary(params: {
  employeeId: string;
  monthKey: string;
  quotas?: AnnualLeaveQuotas;
  snapshot: EmployeeAttendanceSnapshot;
}): EmployeeLeaveQuotaSummary {
  const quotas = params.quotas || DEFAULT_ANNUAL_QUOTAS;
  const basePrior = BASE_PRIOR_USAGE_BEFORE_Q4[params.employeeId] || { cl: 0, sl: 0, el: 0 };

  const orderedQ4Months = ["2026-10", "2026-11", "2026-12"];
  const targetIdx = orderedQ4Months.indexOf(params.monthKey);
  let priorCl = basePrior.cl;
  let priorSl = basePrior.sl;
  let priorEl = basePrior.el;

  if (targetIdx > 0) {
    for (let i = 0; i < targetIdx; i++) {
      const mKey = orderedQ4Months[i];
      const prevSnap = (MOCK_ATTENDANCE_BY_MONTH[mKey] || []).find(
        (s) => s.employeeId === params.employeeId
      );
      if (prevSnap) {
        priorCl += prevSnap.cl;
        priorSl += prevSnap.sl;
        priorEl += prevSnap.el;
      }
    }
  }

  const cl = computeSingleCategoryBalance({
    code: "CL",
    label: "Casual Leave",
    annualQuota: quotas.cl,
    priorUsed: priorCl,
    requested: params.snapshot.cl,
  });
  const sl = computeSingleCategoryBalance({
    code: "SL",
    label: "Sick Leave",
    annualQuota: quotas.sl,
    priorUsed: priorSl,
    requested: params.snapshot.sl,
  });
  const el = computeSingleCategoryBalance({
    code: "EL",
    label: "Earned Leave",
    annualQuota: quotas.el,
    priorUsed: priorEl,
    requested: params.snapshot.el,
  });

  const categories = [cl, sl, el];
  return {
    categories,
    totalRedeemed: cl.redeemed + sl.redeemed + el.redeemed,
    totalUncoveredExcess: cl.uncoveredExcess + sl.uncoveredExcess + el.uncoveredExcess,
  };
}

export function computeAutomatedCalculation(params: {
  monthlySalary: number;
  monthMeta: PayrollMonthOption;
  actualWorkedDays: number;
  approvedPaidLeaveDays: number;
  lopDays?: number;
  uncoveredExcessDays?: number;
  otherDeductions?: number;
}): AutomatedCalculationBreakdown {
  const { calendarDays, sundays, declaredHolidays, sundayHolidayOverlap } = params.monthMeta;
  // Union of Sundays and declared holidays so a holiday falling on Sunday counts once
  const uniquePaidNonWorkingDays = Math.max(0, sundays + declaredHolidays - sundayHolidayOverlap);
  const scheduledWorkingDays = Math.max(0, calendarDays - uniquePaidNonWorkingDays);
  const divisorDays = 30;
  const dailyRate = params.monthlySalary / divisorDays;

  const unpaidDays = Math.max(0, (params.lopDays ?? 0) + (params.uncoveredExcessDays ?? 0));
  const payableWorkingDays = Math.min(
    divisorDays,
    Math.max(0, params.actualWorkedDays + params.approvedPaidLeaveDays + uniquePaidNonWorkingDays)
  );

  const grossBasePay = Math.round(dailyRate * payableWorkingDays);
  const lopDeduction = Math.round(dailyRate * Math.max(0, params.lopDays ?? 0));
  const excessLeaveDeduction = Math.round(
    dailyRate * Math.max(0, params.uncoveredExcessDays ?? 0)
  );
  const totalDeductions = Math.max(
    0,
    lopDeduction + excessLeaveDeduction + (params.otherDeductions ?? 0)
  );
  const netPay = Math.max(0, grossBasePay - totalDeductions);

  return {
    calendarDays,
    sundays,
    declaredHolidays,
    uniquePaidNonWorkingDays,
    scheduledWorkingDays,
    actualWorkedDays: params.actualWorkedDays,
    approvedPaidLeaveDays: params.approvedPaidLeaveDays,
    unpaidDays,
    payableWorkingDays,
    divisorDays,
    dailyRate,
    grossBasePay,
    lopDeduction,
    excessLeaveDeduction,
    totalDeductions,
    netPay,
  };
}

export function formatPaymentSummary(profile: PayProfile): {
  badge: string;
  primary: string;
  secondary: string;
} {
  if (profile.paymentMethod === "upi") {
    return {
      badge: "UPI",
      primary: profile.upi.upiId ? maskUpiId(profile.upi.upiId) : "Not configured",
      secondary: "Instant UPI Transfer",
    };
  }
  if (profile.paymentMethod === "payout_link") {
    return {
      badge: "Payout Link",
      primary: maskPayoutLinkContact({
        email: profile.payoutLink?.contactEmail || profile.email,
        phone: profile.payoutLink?.contactPhone,
      }),
      secondary: "Automated Gateway Payout Link (Webhook UTR)",
    };
  }
  const rail = profile.netBanking.rail || "IMPS";
  return {
    badge: `Net Banking · ${rail}`,
    primary: `${profile.netBanking.bankName} • ${maskBankAccount(profile.netBanking.maskedAccount)}`,
    secondary: `${profile.netBanking.accountHolder} • IFSC ${profile.netBanking.ifsc}`,
  };
}

export const INITIAL_PAY_PROFILES: PayProfile[] = [
  {
    employeeId: "emp-1",
    fullName: "Aarav Sharma",
    email: "aarav.sharma@zenxea.com",
    department: "Engineering",
    designation: "Frontend Engineer",
    monthlySalary: 15000,
    paymentMethod: "upi",
    upi: { upiId: "aarav.sharma@okaxis" },
    netBanking: {
      bankName: "HDFC Bank",
      accountHolder: "Aarav Sharma",
      maskedAccount: "•••• •••• 4821",
      ifsc: "HDFC0001234",
    },
    annualQuotas: { cl: 6, sl: 6, el: 12 },
    updatedAt: "2026-11-28",
  },
  {
    employeeId: "emp-2",
    fullName: "Priya Nair",
    email: "priya.nair@zenxea.com",
    department: "People & HR",
    designation: "HR Specialist",
    monthlySalary: 28000,
    paymentMethod: "net_banking",
    upi: { upiId: "priya.nair@okicici" },
    netBanking: {
      bankName: "ICICI Bank",
      accountHolder: "Priya Nair",
      maskedAccount: "•••• •••• 9104",
      ifsc: "ICIC0000412",
    },
    annualQuotas: { cl: 6, sl: 6, el: 12 },
    updatedAt: "2026-11-26",
  },
  {
    employeeId: "emp-3",
    fullName: "Rohan Verma",
    email: "rohan.verma@zenxea.com",
    department: "Operations",
    designation: "Operations Associate",
    monthlySalary: 18000,
    paymentMethod: "upi",
    upi: { upiId: "rohan.verma@ybl" },
    netBanking: {
      bankName: "State Bank of India",
      accountHolder: "Rohan Verma",
      maskedAccount: "•••• •••• 3375",
      ifsc: "SBIN0004512",
    },
    annualQuotas: { cl: 6, sl: 6, el: 12 },
    updatedAt: "2026-11-25",
  },
  {
    employeeId: "emp-4",
    fullName: "Meera Krishnan",
    email: "meera.krishnan@zenxea.com",
    department: "Design",
    designation: "Product Designer",
    monthlySalary: 32000,
    paymentMethod: "net_banking",
    upi: { upiId: "meera.k@okhdfcbank" },
    netBanking: {
      bankName: "Axis Bank",
      accountHolder: "Meera Krishnan",
      maskedAccount: "•••• •••• 7749",
      ifsc: "UTIB0000891",
    },
    annualQuotas: { cl: 6, sl: 6, el: 12 },
    updatedAt: "2026-11-22",
  },
];

export const BASE_PRIOR_USAGE_BEFORE_Q4: Record<string, AnnualLeaveQuotas> = {
  "emp-1": { cl: 3, sl: 2, el: 6 },
  "emp-2": { cl: 2, sl: 3, el: 5 },
  "emp-3": { cl: 4, sl: 4, el: 9 },
  "emp-4": { cl: 1, sl: 2, el: 4 },
};

export const PAYROLL_MONTH_NAMES = [
  { value: "01", label: "January" },
  { value: "02", label: "February" },
  { value: "03", label: "March" },
  { value: "04", label: "April" },
  { value: "05", label: "May" },
  { value: "06", label: "June" },
  { value: "07", label: "July" },
  { value: "08", label: "August" },
  { value: "09", label: "September" },
  { value: "10", label: "October" },
  { value: "11", label: "November" },
  { value: "12", label: "December" },
] as const;

export function getPayrollYearOptions(): number[] {
  const currentYear = new Date().getFullYear();
  const minYear = Math.min(2025, currentYear - 1);
  const maxYear = Math.max(2027, currentYear + 1);
  const years: number[] = [];
  for (let y = maxYear; y >= minYear; y--) {
    years.push(y);
  }
  return years;
}

export function formatMonthKeyLabel(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey.trim());
  if (!match) return monthKey;
  const monthEntry = PAYROLL_MONTH_NAMES.find((m) => m.value === match[2]);
  return monthEntry ? `${monthEntry.label} ${match[1]}` : monthKey;
}

const SHORT_MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const LONG_MONTH_LABELS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const WEEKDAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export function formatPayrollDate(isoDate?: string | null): string {
  if (!isoDate) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!match) return isoDate;
  const monthIdx = Number(match[2]) - 1;
  const monthLabel = SHORT_MONTH_LABELS[monthIdx] ?? match[2];
  return `${match[3]} ${monthLabel} ${match[1]}`;
}

export function formatPayrollDateLong(isoDate?: string | null): string {
  if (!isoDate) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!match) return isoDate;
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, monthIdx, day));
  const weekday = WEEKDAY_LABELS[dt.getUTCDay()] ?? "";
  const monthLabel = LONG_MONTH_LABELS[monthIdx] ?? match[2];
  return weekday ? `${weekday}, ${day} ${monthLabel} ${year}` : `${day} ${monthLabel} ${year}`;
}

export const PAYROLL_MONTH_OPTIONS: PayrollMonthOption[] = [
  { monthKey: "2026-12", monthLabel: "December 2026", calendarDays: 31, sundays: 4, declaredHolidays: 1, sundayHolidayOverlap: 0, defaultStatus: "DRAFT" },
  { monthKey: "2026-11", monthLabel: "November 2026", calendarDays: 30, sundays: 5, declaredHolidays: 2, sundayHolidayOverlap: 1, defaultStatus: "NEEDS_REVIEW" },
  { monthKey: "2026-10", monthLabel: "October 2026", calendarDays: 31, sundays: 4, declaredHolidays: 2, sundayHolidayOverlap: 0, defaultStatus: "PAID" },
  { monthKey: "2026-09", monthLabel: "September 2026", calendarDays: 30, sundays: 4, declaredHolidays: 1, sundayHolidayOverlap: 0, defaultStatus: "PAID" },
  { monthKey: "2026-08", monthLabel: "August 2026", calendarDays: 31, sundays: 5, declaredHolidays: 2, sundayHolidayOverlap: 1, defaultStatus: "PAID" },
  { monthKey: "2026-07", monthLabel: "July 2026", calendarDays: 31, sundays: 4, declaredHolidays: 0, sundayHolidayOverlap: 0, defaultStatus: "PAID" },
  { monthKey: "2026-06", monthLabel: "June 2026", calendarDays: 30, sundays: 4, declaredHolidays: 0, sundayHolidayOverlap: 0, defaultStatus: "PAID" },
  { monthKey: "2026-05", monthLabel: "May 2026", calendarDays: 31, sundays: 5, declaredHolidays: 1, sundayHolidayOverlap: 0, defaultStatus: "PAID" },
  { monthKey: "2026-04", monthLabel: "April 2026", calendarDays: 30, sundays: 4, declaredHolidays: 1, sundayHolidayOverlap: 0, defaultStatus: "PAID" },
  { monthKey: "2026-03", monthLabel: "March 2026", calendarDays: 31, sundays: 5, declaredHolidays: 1, sundayHolidayOverlap: 0, defaultStatus: "PAID" },
  { monthKey: "2026-02", monthLabel: "February 2026", calendarDays: 28, sundays: 4, declaredHolidays: 0, sundayHolidayOverlap: 0, defaultStatus: "PAID" },
  { monthKey: "2026-01", monthLabel: "January 2026", calendarDays: 31, sundays: 4, declaredHolidays: 2, sundayHolidayOverlap: 0, defaultStatus: "PAID" },
];

export const MOCK_ATTENDANCE_BY_MONTH: Record<string, EmployeeAttendanceSnapshot[]> = {
  "2026-11": [
    {
      employeeId: "emp-1",
      workedDays: 22,
      cl: 1,
      sl: 0,
      el: 1,
      lopDays: 0,
      otherDeductions: 200,
    },
    {
      employeeId: "emp-2",
      workedDays: 22,
      cl: 1,
      sl: 1,
      el: 0,
      lopDays: 0,
      otherDeductions: 0,
    },
    {
      employeeId: "emp-3",
      workedDays: 19,
      cl: 2,
      sl: 2,
      el: 1,
      lopDays: 0,
      otherDeductions: 0,
      exceptions: [
        {
          id: "exc-emp3-nov-1",
          date: "2026-11-14",
          type: "attendance_conflict",
          message: "Missing check-out punch / attendance conflict on 2026-11-14",
          sourceHref: "/attendance?date=2026-11-14",
          sourceLabel: "Review Attendance",
        },
      ],
    },
    {
      employeeId: "emp-4",
      workedDays: 22,
      cl: 0,
      sl: 1,
      el: 1,
      lopDays: 0,
      otherDeductions: 400,
    },
  ],
  "2026-10": [
    { employeeId: "emp-1", workedDays: 22, cl: 1, sl: 1, el: 0, lopDays: 0, otherDeductions: 200 },
    { employeeId: "emp-2", workedDays: 22, cl: 0, sl: 1, el: 1, lopDays: 0, otherDeductions: 0 },
    { employeeId: "emp-3", workedDays: 21, cl: 1, sl: 1, el: 2, lopDays: 0, otherDeductions: 0 },
    { employeeId: "emp-4", workedDays: 22, cl: 1, sl: 0, el: 1, lopDays: 0, otherDeductions: 400 },
  ],
  "2026-12": [
    { employeeId: "emp-1", workedDays: 20, cl: 0, sl: 1, el: 0, lopDays: 0, otherDeductions: 0 },
    { employeeId: "emp-2", workedDays: 21, cl: 1, sl: 0, el: 0, lopDays: 0, otherDeductions: 0 },
    { employeeId: "emp-3", workedDays: 19, cl: 0, sl: 0, el: 1, lopDays: 0, otherDeductions: 0 },
    { employeeId: "emp-4", workedDays: 21, cl: 1, sl: 0, el: 1, lopDays: 0, otherDeductions: 0 },
  ],
};

export const INITIAL_PAYOUT_ALERTS: PayoutAlert[] = [
  {
    id: "alert-oct-1",
    employeeId: "emp-1",
    employeeName: "Aarav Sharma",
    employeeEmail: "aarav.sharma@zenxea.com",
    monthLabel: "October 2026",
    netPay: 14800,
    paymentMethodLabel: `UPI (${maskUpiId("aarav.sharma@okaxis")})`,
    paymentReference: "PAY-202610-001",
    sentAt: "Nov 01, 2026 · 10:15 AM",
    inAppTitle: "October 2026 Salary Credited",
    inAppBody: `₹14,800 has been processed via UPI (${maskUpiId("aarav.sharma@okaxis")}). Ref: PAY-202610-001.`,
    emailSubject: "Payslip & Payout Confirmation — October 2026 (Zen Xea)",
    emailBody: `Hi Aarav,\n\nYour salary for October 2026 has been processed.\n• Net Pay: ₹14,800\n• Payment Method: UPI (${maskUpiId("aarav.sharma@okaxis")})\n• Reference: PAY-202610-001\n\nYou can review your published payslip anytime on /payroll.`,
  },
];
