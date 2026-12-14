import { describe, expect, it } from "vitest";
import { calculateEmployeePayroll, resolvePayrollMonthCalendar } from "@/features/payroll/engine";
import {
  extractOnboardingSalaryAmount,
  listOrgPayrollDirectory,
  loadEmployeePayrollInput,
  syncEmployeePayrollSalaryProfile,
  syncMissingPayrollProfilesFromOnboarding,
} from "@/features/payroll/server/payroll-data-loader";

function createInMemoryPayrollDb(seed?: {
  employees?: any[];
  payroll_profiles?: any[];
  onboarding_profiles?: any[];
  audit_logs?: any[];
}) {
  const tables: Record<string, any[]> = {
    employees: [...(seed?.employees || [])],
    payroll_profiles: [...(seed?.payroll_profiles || [])],
    onboarding_profiles: [...(seed?.onboarding_profiles || [])],
    audit_logs: [...(seed?.audit_logs || [])],
    payroll_runs: [],
    payroll_policies: [],
    attendance_days: [],
    regularization_requests: [],
    leave_requests: [],
    leave_balances: [],
    holidays: [],
    company_days_off: [],
  };

  function makeBuilder(tableName: string) {
    const filters: Array<(row: any) => boolean> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitCount: number | null = null;
    let pendingUpsert: { rows: any[]; onConflict?: string } | null = null;

    const executeSelect = () => {
      let rows = [...(tables[tableName] || [])].filter((r) =>
        filters.every((fn) => fn(r))
      );
      if (orderCol) {
        rows.sort((a, b) => {
          const av = a[orderCol!];
          const bv = b[orderCol!];
          if (av === bv) return 0;
          if (av === undefined || av === null) return 1;
          if (bv === undefined || bv === null) return -1;
          return av < bv ? (orderAsc ? -1 : 1) : orderAsc ? 1 : -1;
        });
      }
      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }
      return rows;
    };

    const builder: any = {
      select() {
        return builder;
      },
      eq(col: string, val: any) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: any[]) {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      gte(col: string, val: any) {
        filters.push((r) => String(r[col] || "") >= String(val));
        return builder;
      },
      lte(col: string, val: any) {
        filters.push((r) => String(r[col] || "") <= String(val));
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit(n: number) {
        limitCount = n;
        return builder;
      },
      upsert(payload: any, opts?: { onConflict?: string }) {
        const rows = Array.isArray(payload) ? payload : [payload];
        pendingUpsert = { rows, onConflict: opts?.onConflict };
        return builder;
      },
      async maybeSingle() {
        if (pendingUpsert) {
          const conflictCols = (pendingUpsert.onConflict || "id")
            .split(",")
            .map((s) => s.trim());
          let lastRow: any = null;
          for (const item of pendingUpsert.rows) {
            const idx = tables[tableName].findIndex((existing) =>
              conflictCols.every((c) => existing[c] === item[c])
            );
            if (idx >= 0) {
              tables[tableName][idx] = { ...tables[tableName][idx], ...item };
              lastRow = tables[tableName][idx];
            } else {
              const created = { id: `pp-${tables[tableName].length + 1}`, ...item };
              tables[tableName].push(created);
              lastRow = created;
            }
          }
          return { data: lastRow, error: null };
        }
        const rows = executeSelect();
        return { data: rows[0] || null, error: null };
      },
      then(resolve: any) {
        return Promise.resolve({ data: executeSelect(), error: null }).then(resolve);
      },
    };

    return builder;
  }

  return {
    tables,
    from(tableName: string) {
      return makeBuilder(tableName);
    },
  };
}

describe("Onboarding / EMS salary sync into Payroll", () => {
  it("extracts onboarding salary from employee, onboarding_profiles, or audit_logs.new_data", () => {
    expect(extractOnboardingSalaryAmount({ employee: { salary: 28000 } })).toBe(28000);
    expect(extractOnboardingSalaryAmount({ onboarding: { fixed_salary: 32000 } })).toBe(32000);
    expect(
      extractOnboardingSalaryAmount({ auditLog: { new_data: { salary_inr: 45000 } } })
    ).toBe(45000);
    expect(extractOnboardingSalaryAmount({})).toBe(0);
  });

  it("idempotently syncs an employee salary profile on provisioning without creating duplicates", async () => {
    const db = createInMemoryPayrollDb();

    const first = await syncEmployeePayrollSalaryProfile({
      db,
      organizationId: "org-1",
      employeeId: "emp-new-1",
      monthlySalary: 36000,
      effectiveFrom: "2026-12-01",
      actorId: "admin-1",
    });
    expect(first.synced).toBe(true);
    expect(db.tables.payroll_profiles).toHaveLength(1);
    expect(db.tables.payroll_profiles[0]).toMatchObject({
      organization_id: "org-1",
      employee_id: "emp-new-1",
      monthly_salary: 36000,
      effective_from: "2026-12-01",
      payment_method: "upi",
      upi_id: "upi-on-file@upi",
    });

    // Idempotent update when called again
    const second = await syncEmployeePayrollSalaryProfile({
      db,
      organizationId: "org-1",
      employeeId: "emp-new-1",
      monthlySalary: 40000,
      effectiveFrom: "2026-12-01",
      actorId: "admin-1",
    });
    expect(second.synced).toBe(true);
    expect(db.tables.payroll_profiles).toHaveLength(1);
    expect(db.tables.payroll_profiles[0].monthly_salary).toBe(40000);

    // preserveExistingPositive: true does not overwrite explicit payroll salary
    const preserved = await syncEmployeePayrollSalaryProfile({
      db,
      organizationId: "org-1",
      employeeId: "emp-new-1",
      monthlySalary: 20000,
      preserveExistingPositive: true,
    });
    expect(preserved.synced).toBe(false);
    expect(db.tables.payroll_profiles[0].monthly_salary).toBe(40000);
  });

  it("hydrates existing onboarded employees without a payroll_profiles row and clears MISSING_SALARY_PROFILE", async () => {
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-onb-1", full_name: "Onboarded Emp", joined_on: "2026-11-01" },
      holidays: [],
      asOfDate: "2026-12-08",
    });

    const db = createInMemoryPayrollDb({
      employees: [
        {
          id: "emp-onb-1",
          organization_id: "org-1",
          full_name: "Onboarded Emp",
          email: "onboarded@zenxea.com",
          joined_on: "2026-11-01",
          status: "active",
          timezone: "Asia/Kolkata",
        },
      ],
      payroll_profiles: [],
      audit_logs: [
        {
          organization_id: "org-1",
          table_name: "employees",
          record_id: "emp-onb-1",
          action: "MEMBER_INVITED",
          new_data: { salary_inr: 50000 },
          created_at: "2026-11-01T09:00:00Z",
        },
      ],
    });
    db.tables.attendance_days = novCal.scheduledWorkingDates.map((d, idx) => ({
      id: `att-${idx}`,
      organization_id: "org-1",
      employee_id: "emp-onb-1",
      work_date: d,
      status: "present",
      total_minutes: 480,
    }));

    // Directory load auto-hydrates & persists payroll_profiles
    const dir = await listOrgPayrollDirectory(db, "org-1");
    expect(dir.employees).toHaveLength(1);
    expect(dir.employees[0].profile.monthlySalary).toBe(50000);
    expect(db.tables.payroll_profiles).toHaveLength(1);
    expect(db.tables.payroll_profiles[0].monthly_salary).toBe(50000);

    // Calculation clears MISSING_SALARY_PROFILE
    const loaded = await loadEmployeePayrollInput({
      db,
      organizationId: "org-1",
      employeeId: "emp-onb-1",
      monthKey: "2026-11",
    });
    const calc = calculateEmployeePayroll({
      ...loaded.input,
      asOfDate: "2026-12-08",
    });
    expect(calc.hasBlockingExceptions).toBe(false);
    expect(calc.exceptions.some((e) => e.code === "MISSING_SALARY_PROFILE")).toBe(false);
    expect(calc.monthlySalary).toBe(50000);
    expect(calc.netPay).toBe(50000);

    // Backfill helper reports synced profiles
    const backfill = await syncMissingPayrollProfilesFromOnboarding({
      db,
      organizationId: "org-1",
    });
    expect(backfill.syncedCount).toBe(1);
    expect(backfill.syncedEmployeeIds).toContain("emp-onb-1");
  });

  it("preserves existing payout details on payroll_profiles when updating monthly_salary from /ems/employees/new", async () => {
    const db = createInMemoryPayrollDb({
      payroll_profiles: [
        {
          id: "pp-existing",
          organization_id: "org-1",
          employee_id: "emp-ems-1",
          monthly_salary: 20000,
          payment_method: "net_banking",
          bank_name: "HDFC Bank",
          account_holder: "Riya Kumari",
          account_number_last4: "4321",
          masked_account: "•••• •••• 4321",
          ifsc_code: "HDFC0001234",
          effective_from: "2026-11-25",
        },
      ],
    });

    const res = await syncEmployeePayrollSalaryProfile({
      db,
      organizationId: "org-1",
      employeeId: "emp-ems-1",
      monthlySalary: 32000,
      effectiveFrom: "2026-11-25",
      actorId: "admin-1",
    });

    expect(res.synced).toBe(true);
    expect(db.tables.payroll_profiles).toHaveLength(1);
    expect(db.tables.payroll_profiles[0]).toMatchObject({
      employee_id: "emp-ems-1",
      monthly_salary: 32000,
      payment_method: "net_banking",
      bank_name: "HDFC Bank",
      account_holder: "Riya Kumari",
      masked_account: "•••• •••• 4321",
      ifsc_code: "HDFC0001234",
      effective_from: "2026-11-25",
    });
  });
});
