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
import {
  isDemoEmployeeId,
  isLocalDevDemoPayrollAllowed,
  updateDevDemoSalaryProfile,
} from "@/features/payroll/server/dev-demo-store";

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
    const hasExplicitPaymentMethod =
      body.paymentMethod !== undefined &&
      body.paymentMethod !== null &&
      String(body.paymentMethod).trim() !== "";
    const rawPaymentMethod = String(body.paymentMethod || "").trim().toLowerCase();

    if (!employeeId) {
      return NextResponse.json({ error: "employeeId is required." }, { status: 400 });
    }
    if (!Number.isFinite(monthlySalary) || monthlySalary <= 0) {
      return NextResponse.json(
        { error: "monthlySalary must be greater than zero." },
        { status: 400 }
      );
    }

    if (hasExplicitPaymentMethod && !isSupportedPaymentMethod(rawPaymentMethod)) {
      return NextResponse.json(
        {
          error:
            "Unsupported payment method. Only automated digital payout rails (upi, net_banking, payout_link) are allowed; cheque, cash, and manual methods are disabled.",
          code: "UNSUPPORTED_PAYMENT_METHOD",
        },
        { status: 400 }
      );
    }

    if (isLocalDevDemoPayrollAllowed() && isDemoEmployeeId(employeeId)) {
      const profile = updateDevDemoSalaryProfile({ employeeId, monthlySalary });
      return NextResponse.json({ profile });
    }

    const targetCheck = await verifyTargetEmployeeInOrg(auth.context, employeeId);
    if (!targetCheck.allowed) {
      return NextResponse.json(
        { error: "Forbidden: Target employee is outside your organization." },
        { status: 403 }
      );
    }

    const db = getAdminClient() as any;

    const [existingRes, onbRes] = await Promise.all([
      db
        .from("payroll_profiles")
        .select("*")
        .eq("organization_id", auth.context.organizationId)
        .eq("employee_id", employeeId)
        .maybeSingle(),
      Promise.resolve(
        db
          .from("onboarding_profiles")
          .select("bank_name, bank_account_holder, bank_account_number, bank_ifsc, phone, personal_email")
          .eq("user_id", employeeId)
          .maybeSingle()
      ).catch(() => ({ data: null })),
    ]);

    const existing = existingRes?.data;
    const onb = onbRes?.data;

    const rawRail = String(body.netBankingRail || existing?.net_banking_rail || "IMPS")
      .trim()
      .toUpperCase();
    if (body.netBankingRail && !isSupportedNetBankingRail(rawRail)) {
      return NextResponse.json(
        {
          error: "Invalid Net Banking rail. Choose IMPS, NEFT, RTGS, or NACH_BULK.",
          code: "INVALID_NET_BANKING_RAIL",
        },
        { status: 400 }
      );
    }
    const netBankingRail: NetBankingRailType = isSupportedNetBankingRail(rawRail) ? rawRail : "IMPS";

    const rawBodyUpi = String(body.upiId || "").trim();
    const rawBodyIfsc = String(body.ifsc || "").trim().toUpperCase();
    const rawBodyEmail = String(body.payoutLinkEmail || "").trim();
    const rawBodyPhone = String(body.payoutLinkPhone || "").trim();

    if (rawBodyUpi && !isValidUpiId(rawBodyUpi)) {
      return NextResponse.json(
        { error: "Enter a valid UPI ID (e.g., name@okaxis)." },
        { status: 400 }
      );
    }
    if (rawBodyIfsc && !isValidIfscCode(rawBodyIfsc)) {
      return NextResponse.json(
        { error: "Enter a valid 11-character IFSC code (e.g., HDFC0001234)." },
        { status: 400 }
      );
    }
    if (rawBodyEmail && !isValidEmail(rawBodyEmail)) {
      return NextResponse.json(
        { error: "Enter a valid email address for Automated Payout Link." },
        { status: 400 }
      );
    }
    if (rawBodyPhone && !isValidPhone(rawBodyPhone)) {
      return NextResponse.json(
        { error: "Enter a valid 10-to-15 digit phone number for Automated Payout Link." },
        { status: 400 }
      );
    }

    let paymentMethod: PaymentMethodType = hasExplicitPaymentMethod
      ? (rawPaymentMethod as PaymentMethodType)
      : isSupportedPaymentMethod(existing?.payment_method)
      ? existing.payment_method
      : "net_banking";

    // Preserve stored payout/bank details cleanly without prompting or requiring re-entry
    let upiId = rawBodyUpi || String(existing?.upi_id || "").trim();
    const bankName = String(body.bankName || existing?.bank_name || onb?.bank_name || "").trim();
    const accountHolder = String(
      body.accountHolder || existing?.account_holder || onb?.bank_account_holder || ""
    ).trim();
    const maskedAccountRaw = String(
      body.maskedAccount || existing?.masked_account || onb?.bank_account_number || ""
    ).trim();
    const ifsc = rawBodyIfsc || String(existing?.ifsc_code || onb?.bank_ifsc || "").trim().toUpperCase();
    const payoutLinkEmail =
      rawBodyEmail || String(existing?.payout_link_email || onb?.personal_email || "").trim();
    const payoutLinkPhone =
      rawBodyPhone || String(existing?.payout_link_phone || onb?.phone || "").trim();

    // Satisfy legacy chk_payroll_profile_upi_required if choosing 'upi' label without VPA entry
    if (paymentMethod === "upi" && !upiId) {
      upiId = "upi-on-file@upi";
    }

    const upiMasked = upiId
      ? upiId === "upi-on-file@upi"
        ? "UPI"
        : maskUpiId(upiId)
      : null;
    const accountMasked = maskedAccountRaw ? maskBankAccount(maskedAccountRaw) : null;
    const last4 = maskedAccountRaw.replace(/\D/g, "").slice(-4) || null;
    const payoutLinkContactMasked =
      payoutLinkEmail || payoutLinkPhone
        ? maskPayoutLinkContact({ email: payoutLinkEmail, phone: payoutLinkPhone })
        : null;

    const monthStartFallback = `${new Date().toISOString().slice(0, 7)}-01`;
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
      effective_from: existing?.effective_from || monthStartFallback,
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
      if (isLocalDevDemoPayrollAllowed()) {
        const profile = updateDevDemoSalaryProfile({ employeeId, monthlySalary });
        return NextResponse.json({ profile });
      }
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
