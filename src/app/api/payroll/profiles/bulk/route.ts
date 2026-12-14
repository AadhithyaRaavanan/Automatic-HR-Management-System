import { NextRequest, NextResponse } from "next/server";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  isSupportedPaymentMethod,
  PaymentMethodType,
} from "@/features/payroll/mock-data";
import { sanitizePayrollAuditDetails } from "@/features/payroll/persistence";
import {
  BulkSalaryEmployeeRef,
  validateBulkSalaryEntry,
} from "@/features/payroll/bulk-salary";
import {
  isDemoEmployeeId,
  isLocalDevDemoPayrollAllowed,
  listDevDemoDirectoryEmployees,
  updateDevDemoSalaryProfile,
} from "@/features/payroll/server/dev-demo-store";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin", "hr"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  try {
    const body = await request.json();
    const entries: Array<{
      employeeId?: string;
      email?: string;
      monthlySalary?: unknown;
      paymentMethod?: string;
    }> = Array.isArray(body?.entries) ? body.entries : [];

    if (entries.length === 0) {
      return NextResponse.json(
        { error: "At least one salary entry is required." },
        { status: 400 }
      );
    }

    const db = getAdminClient() as any;

    const { data: empRows, error: empErr } = await db
      .from("employees")
      .select("id, full_name, email, joined_on, status")
      .eq("organization_id", auth.context.organizationId)
      .eq("status", "active");

    const joinedOnByEmp = new Map<string, string>();
    for (const r of empRows || []) {
      if (r?.id && r?.joined_on) joinedOnByEmp.set(r.id, String(r.joined_on).slice(0, 10));
    }

    let directoryRefs: BulkSalaryEmployeeRef[] = Array.isArray(empRows)
      ? empRows.map((r: any) => ({
          employeeId: r.id,
          fullName: r.full_name,
          email: r.email || "",
        }))
      : [];

    if ((empErr || directoryRefs.length === 0) && isLocalDevDemoPayrollAllowed()) {
      directoryRefs = listDevDemoDirectoryEmployees().map((e) => ({
        employeeId: e.employeeId,
        fullName: e.fullName,
        email: e.email,
        department: e.department,
        monthlySalary: e.profile.monthlySalary,
      }));
    } else if (empErr) {
      return NextResponse.json(
        { error: empErr.message || "Failed to load organization employees." },
        { status: 500 }
      );
    }

    const validatedRows = entries.map((entry, idx: number) => ({
      index: idx,
      ...validateBulkSalaryEntry(
        {
          employeeId: entry?.employeeId,
          email: entry?.email,
          monthlySalary: Number(entry?.monthlySalary),
          paymentMethod: entry?.paymentMethod,
        },
        directoryRefs
      ),
    }));

    const validRows = validatedRows.filter((r) => r.valid && r.employeeId);
    const invalidResults = validatedRows
      .filter((r) => !r.valid || !r.employeeId)
      .map((r) => ({
        employeeId: r.employeeId,
        email: r.email,
        fullName: r.fullName,
        ok: false,
        error: r.error || "Invalid salary entry",
      }));

    if (validRows.length === 0) {
      return NextResponse.json(
        {
          error: invalidResults[0]?.error || "No valid salary entries to save.",
          savedCount: 0,
          failedCount: invalidResults.length,
          results: invalidResults,
        },
        { status: 400 }
      );
    }

    const validIds = validRows.map((r) => r.employeeId as string);
    const existingByEmp = new Map<string, any>();

    if (!validIds.every((id) => isDemoEmployeeId(id))) {
      const { data: existingProfiles } = await db
        .from("payroll_profiles")
        .select("*")
        .eq("organization_id", auth.context.organizationId)
        .in("employee_id", validIds);

      for (const row of existingProfiles || []) {
        existingByEmp.set(row.employee_id, row);
      }
    }

    const results: Array<{
      employeeId: string | null;
      email: string;
      fullName: string | null;
      monthlySalary?: number;
      ok: boolean;
      error?: string;
    }> = [...invalidResults];

    let savedCount = 0;

    for (const row of validRows) {
      const empId = row.employeeId as string;

      if (isLocalDevDemoPayrollAllowed() && isDemoEmployeeId(empId)) {
        updateDevDemoSalaryProfile({
          employeeId: empId,
          monthlySalary: row.monthlySalary,
        });
        savedCount += 1;
        results.push({
          employeeId: empId,
          email: row.email,
          fullName: row.fullName,
          monthlySalary: row.monthlySalary,
          ok: true,
        });
        continue;
      }

      const existing = existingByEmp.get(empId);
      const paymentMethod: PaymentMethodType =
        row.paymentMethod && isSupportedPaymentMethod(row.paymentMethod)
          ? row.paymentMethod
          : isSupportedPaymentMethod(existing?.payment_method)
          ? existing.payment_method
          : "net_banking";

      let upiId = String(existing?.upi_id || "").trim();
      if (paymentMethod === "upi" && !upiId) {
        upiId = "upi-on-file@upi";
      }

      const monthStartFallback = `${new Date().toISOString().slice(0, 7)}-01`;
      const upsertPayload = {
        organization_id: auth.context.organizationId,
        employee_id: empId,
        monthly_salary: row.monthlySalary,
        payment_method: paymentMethod,
        upi_id: paymentMethod === "upi" ? upiId : upiId || null,
        upi_id_masked: existing?.upi_id_masked || (paymentMethod === "upi" ? "UPI" : null),
        bank_name: existing?.bank_name || null,
        account_holder: existing?.account_holder || null,
        account_number_last4: existing?.account_number_last4 || null,
        masked_account: existing?.masked_account || null,
        ifsc_code: existing?.ifsc_code || null,
        effective_from: existing?.effective_from || joinedOnByEmp.get(empId) || monthStartFallback,
        updated_by: auth.context.userId,
        updated_at: new Date().toISOString(),
      };

      const { error: upsertErr } = await db
        .from("payroll_profiles")
        .upsert(upsertPayload, { onConflict: "organization_id,employee_id" });

      if (upsertErr) {
        if (isLocalDevDemoPayrollAllowed()) {
          updateDevDemoSalaryProfile({
            employeeId: empId,
            monthlySalary: row.monthlySalary,
          });
          savedCount += 1;
          results.push({
            employeeId: empId,
            email: row.email,
            fullName: row.fullName,
            monthlySalary: row.monthlySalary,
            ok: true,
          });
          continue;
        }
        results.push({
          employeeId: empId,
          email: row.email,
          fullName: row.fullName,
          ok: false,
          error: upsertErr.message || "Failed to upsert salary profile",
        });
        continue;
      }

      await db
        .from("payroll_audit_logs")
        .insert({
          organization_id: auth.context.organizationId,
          employee_id: empId,
          actor_id: auth.context.userId,
          action: "PROFILE_UPDATED",
          details: sanitizePayrollAuditDetails({
            monthly_salary: row.monthlySalary,
            payment_method: paymentMethod,
            bulk_update: true,
          }),
        })
        .catch(() => null);

      savedCount += 1;
      results.push({
        employeeId: empId,
        email: row.email,
        fullName: row.fullName,
        monthlySalary: row.monthlySalary,
        ok: true,
      });
    }

    return NextResponse.json({
      savedCount,
      failedCount: results.filter((r) => !r.ok).length,
      results,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to save bulk salaries." },
      { status: 500 }
    );
  }
}
