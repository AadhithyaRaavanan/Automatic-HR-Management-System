import { NextRequest, NextResponse } from "next/server";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  listOrgPayrollDirectory,
  loadActivePayrollPolicy,
} from "@/features/payroll/server/payroll-data-loader";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin", "hr"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  try {
    const db = (
      typeof isSupabaseAdminConfigured === "function" && !isSupabaseAdminConfigured()
        ? createClient()
        : getAdminClient()
    ) as any;
    const [directory, policy] = await Promise.all([
      listOrgPayrollDirectory(db, auth.context.organizationId),
      loadActivePayrollPolicy(db, auth.context.organizationId),
    ]);

    return NextResponse.json({
      employees: directory.employees,
      migrationPending: directory.migrationPending,
      policy,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load payroll directory." },
      { status: 500 }
    );
  }
}
