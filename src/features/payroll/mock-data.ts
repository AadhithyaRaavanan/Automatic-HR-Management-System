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

export interface PaymentProviderDisplay {
  method: string;
  providerName: string | null;
  providerCode: string;
  methodLabel: string;
  displayDestination: string | null;
  summaryText: string;
  badgeClassName: string;
  accentHex: string;
}

const KNOWN_BANK_PATTERNS: Array<{
  pattern: RegExp;
  name: string;
  code: string;
  badgeClassName: string;
  accentHex: string;
}> = [
  {
    pattern: /\bhdfc\b/i,
    name: "HDFC Bank",
    code: "HDFC",
    badgeClassName: "bg-blue-50 text-blue-800 border-blue-200",
    accentHex: "#004C8F",
  },
  {
    pattern: /\bicici\b/i,
    name: "ICICI Bank",
    code: "ICICI",
    badgeClassName: "bg-orange-50 text-orange-800 border-orange-200",
    accentHex: "#B02A30",
  },
  {
    pattern: /\b(sbi|state bank)\b/i,
    name: "SBI",
    code: "SBI",
    badgeClassName: "bg-sky-50 text-sky-800 border-sky-200",
    accentHex: "#1D4ED8",
  },
  {
    pattern: /\baxis\b/i,
    name: "Axis Bank",
    code: "AXIS",
    badgeClassName: "bg-rose-50 text-rose-800 border-rose-200",
    accentHex: "#97144D",
  },
  {
    pattern: /\bkotak\b/i,
    name: "Kotak Bank",
    code: "KOTAK",
    badgeClassName: "bg-red-50 text-red-800 border-red-200",
    accentHex: "#ED1C24",
  },
  {
    pattern: /\bidfc\b/i,
    name: "IDFC First Bank",
    code: "IDFC",
    badgeClassName: "bg-rose-50 text-rose-800 border-rose-200",
    accentHex: "#9C1D26",
  },
];

export function resolvePaymentProviderDisplay(params: {
  paymentMethod?: PaymentMethodType | string | null;
  maskedDestination?: string | null;
  payoutReference?: string | null;
  status?: string | null;
}): PaymentProviderDisplay {
  const rawMethod = String(params.paymentMethod || "").trim().toLowerCase();
  const rawDest = String(params.maskedDestination || "").trim();
  const rawRef = String(params.payoutReference || "").trim();
  const combined = `${rawDest} ${rawRef}`.trim();
  const isPaid = String(params.status || "").toUpperCase() === "PAID";
  const verb = isPaid ? "Paid" : "Processing";

  const genericDests = new Set(["", "upi", "netbanking", "net banking", "bank on file", "masked", "automated payout link"]);
  const displayDestination = genericDests.has(rawDest.toLowerCase()) ? null : rawDest;

  if (rawMethod === "upi" || (!rawMethod && /@/.test(rawDest))) {
    const lower = combined.toLowerCase();
    let providerName: string | null = null;
    let providerCode = "UPI";
    let badgeClassName = "bg-indigo-50 text-indigo-700 border-indigo-200";
    let accentHex = "#4F46E5";

    if (/@ok(icici|sbi|hdfcbank|axis)\b|google\s*pay|\bgpay\b/.test(lower)) {
      providerName = "Google Pay";
      providerCode = "GPay";
      badgeClassName = "bg-blue-50 text-blue-700 border-blue-200";
      accentHex = "#1A73E8";
    } else if (/@(paytm|ptyes|ptaxis|pthdfc|ptsbi)\b|\bpaytm\b/.test(lower)) {
      providerName = "Paytm";
      providerCode = "PTM";
      badgeClassName = "bg-sky-50 text-sky-700 border-sky-200";
      accentHex = "#00BAF2";
    } else if (/@(ybl|ibl|axl)\b|\bphonepe\b/.test(lower)) {
      providerName = "PhonePe";
      providerCode = "Pe";
      badgeClassName = "bg-purple-50 text-purple-700 border-purple-200";
      accentHex = "#5F259F";
    } else if (/@(amazonpay|apl)\b|amazon\s*pay/.test(lower)) {
      providerName = "Amazon Pay";
      providerCode = "APay";
      badgeClassName = "bg-amber-50 text-amber-800 border-amber-200";
      accentHex = "#D97706";
    } else if (/@upi\b|\bbhim\b/.test(lower)) {
      providerName = "BHIM UPI";
      providerCode = "BHIM";
      badgeClassName = "bg-orange-50 text-orange-700 border-orange-200";
      accentHex = "#EA580C";
    }

    const methodLabel = providerName ? `${providerName} (UPI)` : "UPI";
    return {
      method: "upi",
      providerName,
      providerCode,
      methodLabel,
      displayDestination,
      summaryText: `${verb} via ${methodLabel}`,
      badgeClassName,
      accentHex,
    };
  }

  if (rawMethod === "payout_link") {
    return {
      method: "payout_link",
      providerName: "Payout Link",
      providerCode: "LINK",
      methodLabel: "Automated Payout Link",
      displayDestination,
      summaryText: `${verb} via Automated Payout Link`,
      badgeClassName: "bg-teal-50 text-teal-700 border-teal-200",
      accentHex: "#0D9488",
    };
  }

  // Net Banking / Bank Transfer
  for (const bank of KNOWN_BANK_PATTERNS) {
    if (bank.pattern.test(combined)) {
      const methodLabel = `${bank.name} (Net Banking)`;
      return {
        method: "net_banking",
        providerName: bank.name,
        providerCode: bank.code,
        methodLabel,
        displayDestination,
        summaryText: `${verb} via ${methodLabel}`,
        badgeClassName: bank.badgeClassName,
        accentHex: bank.accentHex,
      };
    }
  }

  // Extract custom bank name from "NetBanking (<Bank Name> • ****1234)" if not generic "Bank"
  const parenMatch = rawDest.match(/NetBanking\s*\(([^•)]+)/i);
  const extractedBank = parenMatch?.[1]?.trim();
  const isGenericBank = !extractedBank || /^bank$/i.test(extractedBank);
  const customBankName = !isGenericBank ? extractedBank : null;
  const methodLabel = customBankName ? `${customBankName} (Net Banking)` : "NetBanking";

  return {
    method: "net_banking",
    providerName: customBankName,
    providerCode: customBankName
      ? customBankName.replace(/[^a-zA-Z]/g, "").slice(0, 4).toUpperCase() || "BANK"
      : "BANK",
    methodLabel,
    displayDestination,
    summaryText: `${verb} via ${methodLabel}`,
    badgeClassName: "bg-slate-100 text-slate-800 border-slate-200",
    accentHex: "#334155",
  };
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

export function normalizePayrollDepartmentLabel(dept?: string | null): string {
  const raw = String(dept || "").trim();
  if (!raw) return "General";
  return raw.replace(/\bManagment\b/gi, "Management");
}

export function isPublishedPayslipStatus(status: PayrollRunStatus): boolean {
  return status === "PAID" || status === "PAYOUT_PENDING";
}

export function isPayslipPublishedToEmployee(run: {
  status: PayrollRunStatus;
  payslip_published?: boolean | null;
}): boolean {
  if (run.payslip_published === false) return false;
  return isPublishedPayslipStatus(run.status);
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
    paymentReference: "432198765432",
    sentAt: "Nov 01, 2026 · 10:15 AM",
    inAppTitle: "October 2026 Payslip Published",
    inAppBody: "Your payslip is published, view it in the app (October 2026 · Ref: 432198765432).",
    emailSubject: "Payslip Published — October 2026 (Zen Xea)",
    emailBody: `Hi Aarav,\n\nYour payslip is published, view it in the app.\n• Pay Period: October 2026\n• Reference: 432198765432`,
  },
];

export function formatPayrollDivisorLabel(params: {
  divisorMode?: string | null;
  divisorDays?: number | null;
}): string {
  const days = Number(params.divisorDays) > 0 ? Number(params.divisorDays) : 0;
  return params.divisorMode === "scheduled_working_days"
    ? `${days}d sched divisor`
    : `${days}d divisor`;
}

export function formatDaysWorkedSubtext(params: {
  payableWorkingDays: number;
  divisorMode?: string | null;
  divisorDays?: number | null;
}): string {
  const divisorLabel = formatPayrollDivisorLabel({
    divisorMode: params.divisorMode,
    divisorDays: params.divisorDays,
  });
  return `${params.payableWorkingDays}d payable · ${divisorLabel}`;
}

export function splitPayrollLopAndDeductions(params: {
  totalDeductions?: number | null;
  lopAmount?: number | null;
  otherDeductionsTotal?: number | null;
  unpaidDays?: number | null;
  dailyRate?: number | null;
  deductions?: Array<{ code?: string; amount?: number }> | null;
}): { lopAmount: number; otherDeductions: number } {
  const total = Math.max(0, Number(params.totalDeductions || 0));

  if (typeof params.lopAmount === "number" && Number.isFinite(params.lopAmount)) {
    const lop = Math.max(0, params.lopAmount);
    const other =
      typeof params.otherDeductionsTotal === "number" &&
      Number.isFinite(params.otherDeductionsTotal)
        ? Math.max(0, params.otherDeductionsTotal)
        : Math.max(0, total - lop);
    return { lopAmount: lop, otherDeductions: other };
  }

  const unpaidLine = Array.isArray(params.deductions)
    ? params.deductions.find((d) => d?.code === "UNPAID_DAYS")
    : undefined;
  if (unpaidLine && Number.isFinite(Number(unpaidLine.amount))) {
    const lop = Math.max(0, Number(unpaidLine.amount));
    return { lopAmount: lop, otherDeductions: Math.max(0, total - lop) };
  }

  const unpaidDays = Math.max(0, Number(params.unpaidDays || 0));
  const dailyRate = Math.max(0, Number(params.dailyRate || 0));
  if (unpaidDays > 0 && dailyRate > 0 && total > 0) {
    const derivedLop = Math.min(total, Math.round(unpaidDays * dailyRate));
    return { lopAmount: derivedLop, otherDeductions: Math.max(0, total - derivedLop) };
  }

  return { lopAmount: 0, otherDeductions: total };
}

const SYNTHETIC_INTERNAL_REF_PATTERN =
  /^(UPI|NETBANKING|PAYOUT|PAY|BATCH|TEMP|INTERNAL|DEMO[-_]?UTR|DUMMY|MOCK|TEST)[-_]/i;

/**
 * Rejects internally generated placeholder strings (e.g., "UPI-202611-EMP002", "PAY-202610-001", "DEMO-UTR-...")
 * so only genuine external bank/gateway transaction IDs/UTRs can verify a PAID settlement.
 */
export function isSyntheticInternalPayoutReference(ref?: string | null): boolean {
  const trimmed = String(ref || "").trim();
  if (!trimmed) return false;
  return SYNTHETIC_INTERNAL_REF_PATTERN.test(trimmed);
}

/**
 * Returns a verified provider transaction ID ONLY when the payroll run is PAID
 * and the stored reference is not a synthetic internal pattern.
 */
export function getVerifiedProviderReference(params: {
  status?: string | null;
  payoutReference?: string | null;
}): string | null {
  if (params.status !== "PAID") return null;
  const trimmed = String(params.payoutReference || "").trim();
  if (trimmed.length < 6 || isSyntheticInternalPayoutReference(trimmed)) {
    return null;
  }
  return trimmed;
}

export interface GroupedPayrollExceptionItem {
  key: string;
  code: string;
  severity: "blocking" | "warning";
  employeeName: string;
  summary: string;
  count: number;
  dates: string[];
  sourceHref: string;
  sourceLabel: string;
}

const RAW_UUID_IN_TEXT_REGEX =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function sanitizeExceptionText(text: string): string {
  return text
    .replace(/\s*\(\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*\)/gi, "")
    .replace(RAW_UUID_IN_TEXT_REGEX, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function groupPayrollExceptionsForDisplay(
  exceptions: Array<{
    code: string;
    severity?: "blocking" | "warning";
    date?: string;
    message: string;
    sourceHref?: string;
    sourceLabel?: string;
  }>,
  employeeName?: string | null
): GroupedPayrollExceptionItem[] {
  const safeName = String(employeeName || "").trim() || "Employee";
  const groups = new Map<string, GroupedPayrollExceptionItem>();

  for (const exc of exceptions || []) {
    const existing = groups.get(exc.code);
    const cleanDate = exc.date ? String(exc.date).trim() : "";

    if (!existing) {
      groups.set(exc.code, {
        key: exc.code,
        code: exc.code,
        severity: exc.severity || "warning",
        employeeName: safeName,
        summary: sanitizeExceptionText(exc.message || exc.code),
        count: 1,
        dates: cleanDate ? [cleanDate] : [],
        sourceHref: exc.sourceHref || "/payroll",
        sourceLabel: exc.sourceLabel || "Resolve",
      });
    } else {
      existing.count += 1;
      if (exc.severity === "blocking") {
        existing.severity = "blocking";
      }
      if (cleanDate && !existing.dates.includes(cleanDate)) {
        existing.dates.push(cleanDate);
      }
    }
  }

  return Array.from(groups.values()).map((g) => {
    if (g.count <= 1) return g;

    const sortedDates = [...g.dates].sort();
    const datePreview =
      sortedDates.length > 0
        ? sortedDates.length <= 3
          ? sortedDates.join(", ")
          : `${sortedDates.slice(0, 3).join(", ")} +${sortedDates.length - 3} more`
        : "";

    if (g.code === "MISSING_ATTENDANCE") {
      return {
        ...g,
        summary: `Missing attendance records on ${g.count} scheduled day(s)${
          datePreview ? ` (${datePreview})` : ""
        }.`,
      };
    }
    if (g.code === "CONFLICTING_ATTENDANCE") {
      return {
        ...g,
        summary: `Conflicting attendance records on ${g.count} day(s)${
          datePreview ? ` (${datePreview})` : ""
        }.`,
      };
    }
    if (g.code === "PENDING_LEAVE") {
      return {
        ...g,
        summary: `Pending leave requests on ${g.count} day(s)${
          datePreview ? ` (${datePreview})` : ""
        }.`,
      };
    }
    if (g.code === "CONFLICTING_LEAVE") {
      return {
        ...g,
        summary: `Overlapping leave requests on ${g.count} day(s)${
          datePreview ? ` (${datePreview})` : ""
        }.`,
      };
    }
    return {
      ...g,
      summary: `${g.summary} (${g.count} occurrences)`,
    };
  });
}

export interface PayrollScheduleDisplay {
  showPayoutDate: boolean;
  isOverdue?: boolean;
  shortStatusLabel: string;
  detailLabel: string;
  dateShort: string | null;
  dateLong: string | null;
}

const PAYOUT_ELIGIBLE_STATUSES = new Set<string>(["APPROVED", "PAYOUT_PENDING", "PAID"]);

export function getPayrollScheduleDisplay(params: {
  status?: string | null;
  netPay?: number | null;
  hasBlockingExceptions?: boolean;
  paidAt?: string | null;
  expectedPayoutDate?: string | null;
  todayIso?: string | null;
}): PayrollScheduleDisplay {
  const status = String(params.status || "DRAFT").toUpperCase();
  const netPay = Number(params.netPay || 0);
  const hasBlocking = Boolean(params.hasBlockingExceptions);

  if (hasBlocking || status === "NEEDS_REVIEW") {
    return {
      showPayoutDate: false,
      shortStatusLabel: "Blocked — review required",
      detailLabel:
        "Resolve exceptions above before approval; no payout date is scheduled yet.",
      dateShort: null,
      dateLong: null,
    };
  }

  if (netPay <= 0) {
    return {
      showPayoutDate: false,
      shortStatusLabel: "No payout scheduled (₹0 net pay)",
      detailLabel: "Net pay is ₹0; no payout or settlement date is scheduled.",
      dateShort: null,
      dateLong: null,
    };
  }

  if (status === "FAILED") {
    return {
      showPayoutDate: false,
      shortStatusLabel: "Payout failed — retry required",
      detailLabel:
        "Previous payout failed; re-initiate or verify settlement before scheduling.",
      dateShort: null,
      dateLong: null,
    };
  }

  if (status === "RECONCILIATION_REQUIRED") {
    return {
      showPayoutDate: false,
      shortStatusLabel: "Reconciliation required",
      detailLabel:
        "Settlement requires provider verification; no confirmed payout date yet.",
      dateShort: null,
      dateLong: null,
    };
  }

  if (!PAYOUT_ELIGIBLE_STATUSES.has(status)) {
    return {
      showPayoutDate: false,
      shortStatusLabel: "Pending approval (no payout scheduled)",
      detailLabel:
        "Draft calculation only — awaiting HR/Admin approval before payout is scheduled.",
      dateShort: null,
      dateLong: null,
    };
  }

  const dateIso =
    status === "PAID" && params.paidAt
      ? params.paidAt.slice(0, 10)
      : params.expectedPayoutDate || null;
  const dateShort = formatPayrollDate(dateIso);
  const dateLong = formatPayrollDateLong(dateIso);
  const effectiveTodayIso = (params.todayIso || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const isOverdue = Boolean(
    status === "PAYOUT_PENDING" && dateIso && dateIso < effectiveTodayIso
  );

  const prefix =
    status === "PAID"
      ? "Paid on"
      : status === "PAYOUT_PENDING"
      ? isOverdue
        ? "Delayed — Est."
        : "Processing (Est.)"
      : "Payout Date";

  const detailLabel =
    status === "PAID"
      ? `Confirmed settlement on ${dateLong}`
      : status === "PAYOUT_PENDING"
      ? isOverdue
        ? `Settlement overdue (expected ${dateLong}) — verify UTR or reconcile with provider`
        : `Initiated & awaiting verified provider confirmation (Est. ${dateLong})`
      : `Expected settlement on ${dateLong}`;

  return {
    showPayoutDate: true,
    isOverdue,
    shortStatusLabel:
      status === "PAYOUT_PENDING" && isOverdue
        ? `Delayed — Est. ${dateShort}`
        : `${prefix}: ${dateShort}`,
    detailLabel,
    dateShort,
    dateLong,
  };
}

export function getSalaryProfilePolicyPreview(params: {
  monthlySalary: number;
  divisorMode?: string | null;
  referenceDate?: Date;
}): {
  rateLabel: string;
  dailyRatePreview: number;
  divisorDays: number;
  divisorDescription: string;
  helperText: string;
} {
  const salary = Math.max(0, Number(params.monthlySalary) || 0);
  const mode =
    params.divisorMode === "24_days" ||
    params.divisorMode === "calendar_days" ||
    params.divisorMode === "30_days"
      ? params.divisorMode
      : "scheduled_working_days";

  const now = params.referenceDate || new Date();
  const calendarDaysInMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)
  ).getUTCDate();
  let sundaysInMonth = 0;
  for (let d = 1; d <= calendarDaysInMonth; d++) {
    if (new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), d)).getUTCDay() === 0) {
      sundaysInMonth += 1;
    }
  }
  const scheduledWorkingDaysInMonth = Math.max(1, calendarDaysInMonth - sundaysInMonth);

  let rateLabel = "Scheduled-Day Rate";
  let divisorDays = scheduledWorkingDaysInMonth;
  let divisorDescription = `scheduled working-day divisor (${scheduledWorkingDaysInMonth}d)`;

  if (mode === "24_days") {
    rateLabel = "24-Day Daily Rate";
    divisorDays = 24;
    divisorDescription = "24-day divisor";
  } else if (mode === "30_days") {
    rateLabel = "30-Day Daily Rate";
    divisorDays = 30;
    divisorDescription = "30-day divisor";
  } else if (mode === "calendar_days") {
    rateLabel = "Calendar-Day Rate";
    divisorDays = calendarDaysInMonth;
    divisorDescription = `calendar-day divisor (${calendarDaysInMonth}d)`;
  }

  const dailyRatePreview = salary > 0 ? Math.round(salary / divisorDays) : 0;

  let helperText: string;
  if (salary > 0) {
    if (mode === "scheduled_working_days") {
      helperText = `Active policy (${divisorDescription}): ${formatInr(salary)} prorated across scheduled working days in the pay period. Changes apply to draft and future runs without altering approved or paid snapshots.`;
    } else {
      helperText = `Active policy (${divisorDescription}): ${formatInr(salary)} ÷ ${divisorDays} = ${formatInr(dailyRatePreview)}/day. Changes apply to draft and future runs without altering approved or paid snapshots.`;
    }
  } else {
    helperText = `Enter a monthly salary to preview the daily rate under your active organization policy (${divisorDescription}). Changes apply to draft and future runs without altering approved or paid snapshots.`;
  }

  return {
    rateLabel,
    dailyRatePreview,
    divisorDays,
    divisorDescription,
    helperText,
  };
}

export interface PostPaymentRevisionDelta {
  hasPriorPaid: boolean;
  priorPaidAmount: number;
  revisedNetPay: number;
  netAdjustment: number;
  payableDelta: number;
  recoveryDue: number;
  priorPaidVersion: number | null;
}

export function computePostPaymentRevisionDelta(params: {
  revisedNetPay: number;
  priorPaidRuns: Array<{ net_pay: number; version?: number; status?: string }>;
}): PostPaymentRevisionDelta {
  const paidRuns = (params.priorPaidRuns || []).filter(
    (r) => String(r.status || "PAID").toUpperCase() === "PAID"
  );
  // Each payroll run's net_pay represents the cumulative monthly entitlement for that version,
  // so take the latest PAID version's net_pay instead of summing across all prior PAID versions.
  const latestPaidRun = paidRuns.reduce<(typeof paidRuns)[number] | null>((best, r) => {
    if (!best) return r;
    const bestV = typeof best.version === "number" ? best.version : -1;
    const curV = typeof r.version === "number" ? r.version : -1;
    return curV >= bestV ? r : best;
  }, null);
  const priorPaidAmount = Math.round(Number(latestPaidRun?.net_pay || 0) * 100) / 100;
  const revisedNetPay = Math.round(Number(params.revisedNetPay || 0) * 100) / 100;
  const latestPaidVersion =
    typeof latestPaidRun?.version === "number" ? latestPaidRun.version : null;

  if (paidRuns.length === 0 || priorPaidAmount <= 0) {
    return {
      hasPriorPaid: false,
      priorPaidAmount: 0,
      revisedNetPay,
      netAdjustment: 0,
      payableDelta: Math.max(0, revisedNetPay),
      recoveryDue: 0,
      priorPaidVersion: null,
    };
  }

  const netAdjustment = Math.round((revisedNetPay - priorPaidAmount) * 100) / 100;
  return {
    hasPriorPaid: true,
    priorPaidAmount,
    revisedNetPay,
    netAdjustment,
    payableDelta: netAdjustment > 0 ? netAdjustment : 0,
    recoveryDue: netAdjustment < 0 ? Math.abs(netAdjustment) : 0,
    priorPaidVersion: latestPaidVersion,
  };
}

export function formatPayrollCalculationFormula(params: {
  monthlySalary: number;
  divisorMode?: string | null;
  divisorDays: number;
  dailyRate: number;
  payableWorkingDays: number;
  scheduledWorkingDays?: number;
  eligibleWorkingDays?: number;
  isOpenPeriod?: boolean;
  kpiIncentiveAmount?: number;
  kpiIncentiveNote?: string | null;
  lopAmount?: number;
  otherDeductions?: number;
  netPay: number;
  includeDailyRate?: boolean;
}): string {
  const {
    monthlySalary,
    divisorMode,
    divisorDays,
    dailyRate,
    payableWorkingDays,
    scheduledWorkingDays,
    eligibleWorkingDays,
    isOpenPeriod = false,
    kpiIncentiveAmount = 0,
    kpiIncentiveNote = null,
    lopAmount = 0,
    otherDeductions = 0,
    netPay,
    includeDailyRate = true,
  } = params;

  if (!Number.isFinite(monthlySalary) || monthlySalary <= 0) {
    return "How this was calculated: No active salary configured";
  }

  const salaryStr = formatInr(monthlySalary);
  const dailyStr = formatInr(dailyRate);
  const netStr = formatInr(netPay);
  const daysStr = Number.isInteger(payableWorkingDays)
    ? String(payableWorkingDays)
    : String(Number(payableWorkingDays.toFixed(2)));

  const kpiSuffix =
    kpiIncentiveAmount > 0
      ? ` + ${formatInr(kpiIncentiveAmount)} KPI incentive${
          kpiIncentiveNote ? ` (${kpiIncentiveNote})` : ""
        }`
      : "";
  const otherDedSuffix =
    otherDeductions > 0 ? ` - ${formatInr(otherDeductions)} deductions` : "";
  const fullDedParts: string[] = [];
  if (lopAmount > 0) fullDedParts.push(`- ${formatInr(lopAmount)} LOP`);
  if (otherDeductions > 0) fullDedParts.push(`- ${formatInr(otherDeductions)} deductions`);
  const fullDedSuffix = fullDedParts.length > 0 ? ` ${fullDedParts.join(" ")}` : "";

  if (!includeDailyRate) {
    return `How this was calculated: ${salaryStr} for ${daysStr} payable days${kpiSuffix}${otherDedSuffix} = ${netStr}`;
  }

  const isMidMonthProrated =
    typeof eligibleWorkingDays === "number" &&
    typeof scheduledWorkingDays === "number" &&
    scheduledWorkingDays > 0 &&
    eligibleWorkingDays < scheduledWorkingDays;

  if (divisorMode === "30_days" || divisorMode === "calendar_days") {
    if (isMidMonthProrated) {
      return `How this was calculated: ${salaryStr} × ${eligibleWorkingDays}/${scheduledWorkingDays} eligible days (${dailyStr}/day on ${divisorDays}d basis)${kpiSuffix}${fullDedSuffix} = ${netStr}`;
    }
    return `How this was calculated: ${salaryStr} (${dailyStr}/day on ${divisorDays}d basis)${kpiSuffix}${fullDedSuffix} = ${netStr}`;
  }

  if (isMidMonthProrated && !isOpenPeriod) {
    return `How this was calculated: ${salaryStr} ÷ ${divisorDays} = ${dailyStr}/day × ${eligibleWorkingDays}/${scheduledWorkingDays} eligible days${kpiSuffix}${fullDedSuffix} = ${netStr}`;
  }

  // Under scheduled_working_days (and open periods), payableWorkingDays already excludes unpaid/LOP days,
  // so multiplying dailyRate × payableWorkingDays reconciles directly to gross earned before fixed deductions.
  return `How this was calculated: ${salaryStr} ÷ ${divisorDays} = ${dailyStr}/day × ${daysStr} payable days${kpiSuffix}${otherDedSuffix} = ${netStr}`;
}
