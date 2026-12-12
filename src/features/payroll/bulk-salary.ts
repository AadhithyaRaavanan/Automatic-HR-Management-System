import { isSupportedPaymentMethod, PaymentMethodType } from "./mock-data";

export interface BulkSalaryEmployeeRef {
  employeeId: string;
  fullName: string;
  email: string;
  department?: string;
  monthlySalary?: number;
}

export interface BulkSalaryCsvPreviewRow {
  rowNumber: number;
  email: string;
  employeeId: string | null;
  fullName: string | null;
  monthlySalary: number;
  paymentMethod?: PaymentMethodType;
  valid: boolean;
  error: string | null;
}

export interface BulkSalaryEntryInput {
  employeeId?: string;
  email?: string;
  monthlySalary: number;
  paymentMethod?: string;
}

export function validateBulkSalaryEntry(
  entry: BulkSalaryEntryInput,
  employees: BulkSalaryEmployeeRef[]
): {
  valid: boolean;
  employeeId: string | null;
  fullName: string | null;
  email: string;
  monthlySalary: number;
  paymentMethod?: PaymentMethodType;
  error: string | null;
} {
  const byId = new Map(employees.map((e) => [e.employeeId, e]));
  const byEmail = new Map(
    employees
      .filter((e) => e.email)
      .map((e) => [e.email.trim().toLowerCase(), e])
  );

  const rawId = String(entry.employeeId || "").trim();
  const rawEmail = String(entry.email || "").trim().toLowerCase();
  const matched = (rawId && byId.get(rawId)) || (rawEmail && byEmail.get(rawEmail)) || null;

  const salary = Number(entry.monthlySalary);
  const rawMethod = String(entry.paymentMethod || "").trim().toLowerCase();

  if (!matched) {
    return {
      valid: false,
      employeeId: null,
      fullName: null,
      email: rawEmail,
      monthlySalary: Number.isFinite(salary) ? salary : 0,
      error: rawEmail ? `Unknown employee email: ${rawEmail}` : "Employee not found in directory",
    };
  }

  if (!Number.isFinite(salary) || salary <= 0) {
    return {
      valid: false,
      employeeId: matched.employeeId,
      fullName: matched.fullName,
      email: matched.email,
      monthlySalary: 0,
      error: "Monthly salary must be greater than zero",
    };
  }

  if (rawMethod && !isSupportedPaymentMethod(rawMethod)) {
    return {
      valid: false,
      employeeId: matched.employeeId,
      fullName: matched.fullName,
      email: matched.email,
      monthlySalary: Math.round(salary),
      error: `Unsupported payment method "${rawMethod}" (use upi, net_banking, or payout_link)`,
    };
  }

  return {
    valid: true,
    employeeId: matched.employeeId,
    fullName: matched.fullName,
    email: matched.email,
    monthlySalary: Math.round(salary),
    paymentMethod: rawMethod ? (rawMethod as PaymentMethodType) : undefined,
    error: null,
  };
}

export function parseBulkSalaryCsv(
  csvText: string,
  employees: BulkSalaryEmployeeRef[]
): BulkSalaryCsvPreviewRow[] {
  const cleaned = csvText.replace(/^\uFEFF/, "").trim();
  if (!cleaned) return [];

  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  const rows: BulkSalaryCsvPreviewRow[] = [];
  let startIndex = 0;

  const firstCols = lines[0].split(",").map((c) => c.trim().toLowerCase());
  if (
    firstCols[0] === "email" ||
    firstCols[1] === "monthly_salary" ||
    firstCols[1] === "salary"
  ) {
    startIndex = 1;
  }

  for (let i = startIndex; i < lines.length; i++) {
    const parts = lines[i].split(",").map((p) => p.trim());
    const email = parts[0] || "";
    const salaryRaw = Number((parts[1] || "").replace(/[₹,\s]/g, ""));
    const paymentMethod = parts[2] || "";

    const validated = validateBulkSalaryEntry(
      {
        email,
        monthlySalary: salaryRaw,
        paymentMethod: paymentMethod || undefined,
      },
      employees
    );

    rows.push({
      rowNumber: i + 1,
      email: email || validated.email,
      employeeId: validated.employeeId,
      fullName: validated.fullName,
      monthlySalary: validated.monthlySalary,
      paymentMethod: validated.paymentMethod,
      valid: validated.valid,
      error: validated.error,
    });
  }

  return rows;
}
