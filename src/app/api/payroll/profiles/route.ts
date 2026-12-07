import { NextRequest, NextResponse } from "next/server";
import {
  resolveTenantCaller,
  verifyTargetEmployeeInOrg,
} from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  NetBankingRailType,
  PaymentMethodType,
  isSupportedNetBankingRail,
  isSupportedPaymentMethod,
  isValidEmail,
  isValidIfscCode,
  isValidPhone,
  isValidUpiId,
  maskBankAccount,
  maskPayoutLinkContact,
  maskUpiId,
} from "@/features/payroll/mock-data";
import { sanitizePayrollAuditDetails } from "@/features/payroll/persistence";

export const dynamic = "force-dynamic";

export async function PUT(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin", "hr"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  try {
    const body = await request.json();
    const employeeId = String(body.employeeId || "").trim();
    const monthlySalary = Number(body.monthlySalary);
    const rawPaymentMethod = String(body.paymentMethod || "").trim().toLowerCase();

    if (!isSupportedPaymentMethod(rawPaymentMethod)) {
      return NextResponse.json(
        {
          error:
            "Unsupported payment method. Only automated digital payout rails (upi, net_banking, payout_link) are allowed; cheque, cash, and manual methods are disabled.",
          code: "UNSUPPORTED_PAYMENT_METHOD",
        },
        { status: 400 }
      );
    }

    const paymentMethod: PaymentMethodType = rawPaymentMethod;
    const rawRail = String(body.netBankingRail || "IMPS").trim().toUpperCase();
    if (paymentMethod === "net_banking" && !isSupportedNetBankingRail(rawRail)) {
      return NextResponse.json(
        {
          error: "Invalid Net Banking rail. Choose IMPS, NEFT, RTGS, or NACH_BULK.",
          code: "INVALID_NET_BANKING_RAIL",
        },
        { status: 400 }
      );
    }
    const netBankingRail: NetBankingRailType = isSupportedNetBankingRail(rawRail)
      ? rawRail
      : "IMPS";

    const upiId = String(body.upiId || "").trim();
    const bankName = String(body.bankName || "").trim();
    const accountHolder = String(body.accountHolder || "").trim();
    const maskedAccountRaw = String(body.maskedAccount || "").trim();
    const ifsc = String(body.ifsc || "").trim().toUpperCase();
    const payoutLinkEmail = String(body.payoutLinkEmail || "").trim();
    const payoutLinkPhone = String(body.payoutLinkPhone || "").trim();

    if (!employeeId) {
      return NextResponse.json({ error: "employeeId is required." }, { status: 400 });
    }
    if (!Number.isFinite(monthlySalary) || monthlySalary <= 0) {
      return NextResponse.json(
        { error: "monthlySalary must be greater than zero." },
        { status: 400 }
      );
    }

    if (paymentMethod === "upi" && !isValidUpiId(upiId)) {
      return NextResponse.json(
        { error: "Valid UPI ID (e.g., name@okaxis) is required when payment method is UPI." },
        { status: 400 }
      );
    }

    if (paymentMethod === "net_banking") {
      if (!bankName || !accountHolder || !maskedAccountRaw || !ifsc) {
        return NextResponse.json(
          {
            error:
              "Bank name, account holder, account number, and IFSC are required for Net Banking.",
          },
          { status: 400 }
        );
      }
      if (!isValidIfscCode(ifsc)) {
        return NextResponse.json(
          { error: "Enter a valid 11-character IFSC code (e.g., HDFC0001234)." },
          { status: 400 }
        );
      }
    }

    if (paymentMethod === "payout_link") {
      if (!payoutLinkEmail && !payoutLinkPhone) {
        return NextResponse.json(
          {
            error:
              "A verified email address or phone number is required for Automated Payout Link.",
          },
          { status: 400 }
        );
      }
      if (payoutLinkEmail && !isValidEmail(payoutLinkEmail)) {
        return NextResponse.json(
          { error: "Enter a valid email address for Automated Payout Link." },
          { status: 400 }
        );
      }
      if (payoutLinkPhone && !isValidPhone(payoutLinkPhone)) {
        return NextResponse.json(
          { error: "Enter a valid 10-to-15 digit phone number for Automated Payout Link." },
          { status: 400 }
        );
      }
    }

    const targetCheck = await verifyTargetEmployeeInOrg(auth.context, employeeId);
    if (!targetCheck.allowed) {
      return NextResponse.json(
        { error: "Forbidden: Target employee is outside your organization." },
        { status: 403 }
      );
    }

    const db = getAdminClient() as any;
    const upiMasked = upiId ? maskUpiId(upiId) : null;
    const accountMasked = maskedAccountRaw ? maskBankAccount(maskedAccountRaw) : null;
    const last4 = maskedAccountRaw.replace(/\D/g, "").slice(-4) || null;
    const payoutLinkContactMasked =
      payoutLinkEmail || payoutLinkPhone
        ? maskPayoutLinkContact({ email: payoutLinkEmail, phone: payoutLinkPhone })
        : null;

    const baseUpsertRow = {
      organization_id: auth.context.organizationId,
      employee_id: employeeId,
      monthly_salary: monthlySalary,
      payment_method: paymentMethod,
      upi_id: paymentMethod === "upi" ? upiId : upiId || null,
      upi_id_masked: upiMasked,
      bank_name: bankName || null,
      account_holder: accountHolder || null,
      account_number_last4: last4,
      masked_account: accountMasked,
      ifsc_code: ifsc || null,
      updated_by: auth.context.userId,
      updated_at: new Date().toISOString(),
    };

    const extendedUpsertRow = {
      ...baseUpsertRow,
      net_banking_rail: netBankingRail,
      payout_link_email: payoutLinkEmail || null,
      payout_link_phone: payoutLinkPhone || null,
      payout_link_contact_masked: payoutLinkContactMasked,
    };

    let { data: saved, error: upsertErr } = await db
      .from("payroll_profiles")
      .upsert(extendedUpsertRow, { onConflict: "organization_id,employee_id" })
      .select("*")
      .single();

    if (
      upsertErr &&
      /column .* (does not exist|schema cache)/i.test(String(upsertErr.message || "")) &&
      paymentMethod !== "payout_link"
    ) {
      const retry = await db
        .from("payroll_profiles")
        .upsert(baseUpsertRow, { onConflict: "organization_id,employee_id" })
        .select("*")
        .single();
      saved = retry.data;
      upsertErr = retry.error;
    }

    if (upsertErr) {
      return NextResponse.json(
        { error: upsertErr.message || "Failed to save payroll profile." },
        { status: 500 }
      );
    }

    await db.from("payroll_audit_logs").insert({
      organization_id: auth.context.organizationId,
      employee_id: employeeId,
      actor_id: auth.context.userId,
      action: "PROFILE_UPDATED",
      details: sanitizePayrollAuditDetails({
        monthly_salary: monthlySalary,
        payment_method: paymentMethod,
        net_banking_rail: paymentMethod === "net_banking" ? netBankingRail : undefined,
        upi_id: upiId,
        account_number: maskedAccountRaw,
        bank_name: bankName,
        payout_link_email: payoutLinkEmail,
        payout_link_phone: payoutLinkPhone,
      }),
    });

    return NextResponse.json({
      profile: {
        id: saved.id,
        monthlySalary: Number(saved.monthly_salary),
        paymentMethod: saved.payment_method,
        netBankingRail: saved.net_banking_rail || netBankingRail,
        upiId: saved.upi_id || "",
        upiIdMasked: saved.upi_id_masked || "",
        bankName: saved.bank_name || "",
        accountHolder: saved.account_holder || "",
        maskedAccount: saved.masked_account || "",
        ifsc: saved.ifsc_code || "",
        payoutLinkEmail: saved.payout_link_email || payoutLinkEmail,
        payoutLinkPhone: saved.payout_link_phone || payoutLinkPhone,
        payoutLinkContactMasked: saved.payout_link_contact_masked || payoutLinkContactMasked || "",
        updatedAt: String(saved.updated_at).slice(0, 10),
      },
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to update payroll profile." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  return PUT(request);
}
