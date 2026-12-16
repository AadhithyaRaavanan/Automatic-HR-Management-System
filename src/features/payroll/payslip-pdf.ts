import {
  PaymentMethodType,
  formatMonthKeyLabel,
  formatPayrollDate,
  getVerifiedProviderReference,
  resolvePaymentProviderDisplay,
} from "@/features/payroll/mock-data";

export interface PayslipPdfInput {
  employeeName: string;
  payrollMonth: string;
  runVersion: number;
  status: string;
  paymentMethod?: PaymentMethodType | string | null;
  maskedPaymentDestination?: string | null;
  payoutReference?: string | null;
  payoutDateIso?: string | null;
  actualWorkedDays: number;
  paidLeaveDays: number;
  unpaidDays: number;
  payableWorkingDays: number;
  divisorDays?: number;
  grossPay: number;
  kpiIncentiveAmount?: number;
  lopAmount?: number;
  otherDeductions?: number;
  totalDeductions: number;
  netPay: number;
}

function formatPdfCurrency(amount: number): string {
  const rounded = Math.round(Number(amount || 0));
  return `Rs. ${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(rounded)}`;
}

function escapePdfText(text: string): string {
  return text
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

interface PdfLine {
  text: string;
  bold?: boolean;
  size?: number;
  gapAfter?: number;
}

export function buildPayslipPdfBytes(input: PayslipPdfInput): Uint8Array {
  const monthLabel = formatMonthKeyLabel(input.payrollMonth);
  const payoutDateText = formatPayrollDate(input.payoutDateIso);
  const isPaid = input.status === "PAID";
  const verifiedRef = getVerifiedProviderReference({
    status: input.status,
    payoutReference: input.payoutReference,
  });
  const providerDisplay = resolvePaymentProviderDisplay({
    paymentMethod: input.paymentMethod,
    maskedDestination: input.maskedPaymentDestination,
    payoutReference: verifiedRef || input.payoutReference,
    status: input.status,
  });
  const paidAction = providerDisplay.displayDestination
    ? `${providerDisplay.summaryText} (${providerDisplay.displayDestination})`
    : providerDisplay.summaryText;

  const lines: PdfLine[] = [
    { text: "ZEN XEA - MONTHLY PAYSLIP RECEIPT", bold: true, size: 16, gapAfter: 8 },
    { text: `Pay Period: ${monthLabel}   |   Revision: v${input.runVersion}   |   Status: ${input.status}`, size: 10, gapAfter: 14 },
    { text: `Employee Name: ${input.employeeName}`, bold: true, size: 11, gapAfter: 6 },
    { text: `Payment Method: [${providerDisplay.providerCode}] ${paidAction}`, bold: true, size: 11, gapAfter: 6 },
    { text: `${isPaid ? "Confirmed Paid Date" : "Expected Payout Date"}: ${payoutDateText}   |   Provider Txn ID: ${verifiedRef || "Awaiting verification"}`, size: 10, gapAfter: 16 },
    { text: "ATTENDANCE & PAYABLE DAYS", bold: true, size: 12, gapAfter: 8 },
    { text: `Days Worked: ${input.actualWorkedDays}d   |   Approved Paid Leave: ${input.paidLeaveDays}d   |   Unpaid Days: ${input.unpaidDays}d`, size: 10, gapAfter: 6 },
    { text: `Payable Working Days: ${input.payableWorkingDays}d / ${input.divisorDays ?? input.payableWorkingDays}d`, size: 10, gapAfter: 16 },
    { text: "EARNINGS BREAKDOWN", bold: true, size: 12, gapAfter: 8 },
    { text: `Gross Pay Earned: ${formatPdfCurrency(input.grossPay)}`, size: 11, gapAfter: 6 },
    ...(typeof input.kpiIncentiveAmount === "number" && input.kpiIncentiveAmount > 0
      ? [
          {
            text: `KPI Performance Incentive: +${formatPdfCurrency(input.kpiIncentiveAmount)}`,
            size: 11,
            gapAfter: 6,
          },
        ]
      : []),
    ...(typeof input.lopAmount === "number" || input.unpaidDays > 0
      ? [
          {
            text: `Loss of Pay (${input.unpaidDays}d LOP): -${formatPdfCurrency(
              typeof input.lopAmount === "number" ? input.lopAmount : input.totalDeductions
            )}`,
            size: 11,
            gapAfter: 6,
          },
          ...(typeof input.otherDeductions === "number" && input.otherDeductions > 0
            ? [
                {
                  text: `Other Deductions: -${formatPdfCurrency(input.otherDeductions)}`,
                  size: 11,
                  gapAfter: 6,
                },
              ]
            : []),
        ]
      : [
          {
            text: `Other Deductions: -${formatPdfCurrency(input.totalDeductions)}`,
            size: 11,
            gapAfter: 6,
          },
        ]),
    { text: `Net Payable Amount: ${formatPdfCurrency(input.netPay)} (${paidAction})`, bold: true, size: 12, gapAfter: 18 },
    { text: "Generated electronically by Zen Xea Payroll. Bank details are masked and stored separately.", size: 9, gapAfter: 4 },
  ];

  let y = 760;
  const ops: string[] = [];
  for (const line of lines) {
    const font = line.bold ? "/F2" : "/F1";
    const size = line.size ?? 10;
    ops.push(`BT ${font} ${size} Tf 50 ${y} Td (${escapePdfText(line.text)}) Tj ET`);
    y -= size + (line.gapAfter ?? 6);
  }
  const stream = ops.join("\n");

  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n",
  ];

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let offset = 0;

  const pushStr = (s: string) => {
    const bytes = encoder.encode(s);
    chunks.push(bytes);
    offset += bytes.length;
  };

  pushStr("%PDF-1.4\n");
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(offset);
    pushStr(obj);
  }

  const xrefStart = offset;
  pushStr(`xref\n0 ${objects.length + 1}\n`);
  pushStr("0000000000 65535 f \n");
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export function generatePayslipPdfBlob(input: PayslipPdfInput): Blob {
  const bytes = buildPayslipPdfBytes(input);
  return new Blob([bytes.buffer as ArrayBuffer], { type: "application/pdf" });
}

export function downloadPayslipPdf(input: PayslipPdfInput): void {
  const blob = generatePayslipPdfBlob(input);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const safeName = input.employeeName.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  a.href = url;
  a.download = `payslip-${safeName || "employee"}-${input.payrollMonth}-v${input.runVersion}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
