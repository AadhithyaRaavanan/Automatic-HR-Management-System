import { NextRequest, NextResponse } from "next/server";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  listOrgPayrollDirectory,
  loadActivePayrollPolicy,
} from "@/features/payroll/server/payroll-data-loader";
import {
  isLocalDevDemoPayrollAllowed,
  listDevDemoDirectoryEmployees,
} from "@/features/payroll/server/dev-demo-store";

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

    if (
      isLocalDevDemoPayrollAllowed() &&
      (directory.migrationPending || directory.employees.length === 0)
    ) {
      return NextResponse.json({
        employees: listDevDemoDirectoryEmployees(),
        migrationPending: false,
        policy: {},
      });
    }

    return NextResponse.json({
      employees: directory.employees,
      migrationPending: directory.migrationPending,
      policy,
    });
  } catch (err: any) {
    if (isLocalDevDemoPayrollAllowed()) {
      return NextResponse.json({
        employees: listDevDemoDirectoryEmployees(),
        migrationPending: false,
        policy: {},
      });
    }
    return NextResponse.json(
      { error: err?.message || "Failed to load payroll directory." },
      { status: 500 }
    );
  }
}
