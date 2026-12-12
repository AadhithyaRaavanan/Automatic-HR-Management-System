import { NextRequest, NextResponse } from "next/server";
import { resolveTenantCaller } from "@/features/auth/tenant-context";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  buildPayrollMonthOverview,
  listOrgPayrollDirectory,
  summarizePayrollOverviewRow,
} from "@/features/payroll/server/payroll-data-loader";
import {
  getOrComputeDevDemoRunState,
  isLocalDevDemoPayrollAllowed,
  listDevDemoDirectoryEmployees,
} from "@/features/payroll/server/dev-demo-store";

export const dynamic = "force-dynamic";

const MONTH_REGEX = /^\d{4}-\d{2}$/;

export async function GET(request: NextRequest) {
  const auth = await resolveTenantCaller(request, {
    allowedRoles: ["admin", "hr"],
    requireAal2ForPrivileged: false,
  });
  if ("response" in auth) return auth.response;

  const { searchParams } = new URL(request.url);
  const monthKey = String(searchParams.get("month") || "").trim();

  if (!MONTH_REGEX.test(monthKey)) {
    return NextResponse.json(
      { error: "Valid month (YYYY-MM) is required." },
      { status: 400 }
    );
  }

  try {
    const db = getAdminClient() as any;
    const directory = await listOrgPayrollDirectory(
      db,
      auth.context.organizationId
    ).catch(() => ({
      employees: [],
      migrationPending: true,
    }));

    if (
      isLocalDevDemoPayrollAllowed() &&
      (directory.migrationPending || directory.employees.length === 0)
    ) {
      const demoEmployees = listDevDemoDirectoryEmployees();
      const rows = demoEmployees.map((emp) => {
        const state = getOrComputeDevDemoRunState({
          organizationId: auth.context.organizationId,
          employeeId: emp.employeeId,
          monthKey,
        });
        return summarizePayrollOverviewRow({
          employee: emp,
          monthKey,
          run: state.run,
          calculation: state.liveCalculation,
        });
      });
      return NextResponse.json({ monthKey, overview: rows, migrationPending: false });
    }

    const { rows, migrationPending } = await buildPayrollMonthOverview({
      db,
      organizationId: auth.context.organizationId,
      monthKey,
      employeesOverride: directory.employees,
    });

    return NextResponse.json({
      monthKey,
      overview: rows,
      migrationPending: directory.migrationPending || migrationPending,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to load payroll month overview." },
      { status: 500 }
    );
  }
}
