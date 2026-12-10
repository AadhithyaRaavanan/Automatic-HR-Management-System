import { describe, it, expect, vi, beforeEach } from "vitest";

const state: { errors: Record<string, any>; employees: any[] } = {
  errors: {},
  employees: [],
};

function makeMissingTableQuery(table: string) {
  const ops: Array<(r: any[]) => any[]> = [];
  let isSingle = false;

  const exec = () => {
    if (state.errors[table]) {
      return { data: null, error: state.errors[table] };
    }
    let result = table === "employees" ? [...state.employees] : [];
    for (const fn of ops) result = fn(result);
    if (isSingle) return { data: result[0] || null, error: null };
    return { data: result, error: null };
  };

  const builder: any = {
    select() { return builder; },
    eq(col: string, val: any) {
      ops.push((r) => r.filter((row) => row[col] === val));
      return builder;
    },
    in(col: string, vals: any[]) {
      const set = new Set(vals || []);
      ops.push((r) => r.filter((row) => set.has(row[col])));
      return builder;
    },
    gte() { return builder; },
    lte() { return builder; },
    or() { return builder; },
    order() { return builder; },
    limit(n: number) {
      ops.push((r) => r.slice(0, n));
      return builder;
    },
    maybeSingle() {
      isSingle = true;
      return Promise.resolve(exec());
    },
    single() {
      isSingle = true;
      return Promise.resolve(exec());
    },
    then(onFulfilled: any, onRejected?: any) {
      return Promise.resolve(exec()).then(onFulfilled, onRejected);
    },
  };
  return builder;
}

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: {
    from: (table: string) => makeMissingTableQuery(table),
  },
}));

import { computeKpi } from "@/features/kpi/compute";
import {
  EXCEL_FIXTURE_EMPLOYEES,
  EXCEL_FIXTURE_HOLIDAYS,
  findExcelFixtureEmployee,
  isKpiLocalFallbackEnabled,
} from "@/features/kpi/excel-attendance-fixture";

describe("KPI 7-Employee Dev Fallback Fixture & Missing-Table Recovery", () => {
  beforeEach(() => {
    state.employees = [];
    state.errors = {
      attendance_days: { message: 'relation "public.attendance_days" does not exist' },
      attendance_sessions: { message: 'relation "public.attendance_sessions" does not exist' },
      regularization_requests: { message: 'relation "public.regularization_requests" does not exist' },
      holidays: { message: 'relation "public.holidays" does not exist' },
      tasks: { message: 'relation "public.tasks" does not exist' },
    };
  });

  it("1. Includes exactly the 7 active employees (Mahesh, Shriharini, James Aadhithyan, Aadhithya Raavanan, Akash, Sanjay, Riya Kumari) and excludes Keerthana, Abinaya, Gayathiri, Malarvizhi", () => {
    expect(EXCEL_FIXTURE_EMPLOYEES).toHaveLength(7);
    const names = EXCEL_FIXTURE_EMPLOYEES.map((e) => e.full_name);
    expect(names).toEqual([
      "Shriharini",
      "James Aadhithyan",
      "Mahesh",
      "Aadhithya Raavanan",
      "Akash",
      "Sanjay",
      "Riya Kumari",
    ]);

    expect(findExcelFixtureEmployee({ fullName: "Mahesh" })?.full_name).toBe("Mahesh");
    expect(findExcelFixtureEmployee({ fullName: "Magesh" })?.full_name).toBe("Mahesh");
    expect(findExcelFixtureEmployee({ fullName: "Riya" })?.full_name).toBe("Riya Kumari");

    for (const excluded of ["Keerthana", "Abinaya", "Abhinaya", "Gayathiri", "Malarvizhi"]) {
      expect(findExcelFixtureEmployee({ fullName: excluded })).toBeNull();
    }

    expect(EXCEL_FIXTURE_HOLIDAYS.map((h) => h.date)).toEqual([
      "2026-10-02",
      "2026-10-19",
      "2026-10-20",
      "2026-10-29",
      "2026-11-07",
      "2026-11-08",
      "2026-11-09",
    ]);
  });

  it("2. Clears sourceErrors & dataStatus='ok' and computes clean metrics for Aadhithya Raavanan, Riya Kumari, Sanjay, Akash, and Mahesh", async () => {
    const aadhithya = await computeKpi(
      "kpi-fixture-aadhithya-raavanan",
      "2026-11-02",
      "2026-12-07",
      "full_time",
      undefined,
      { allowLocalFallback: true }
    );
    expect(aadhithya.dataStatus).toBe("ok");
    expect(aadhithya.sourceErrors).toEqual([]);
    expect(aadhithya.joinedOn).toBe("2026-11-02");
    expect(aadhithya.metrics.days_worked_vs_expected.value).toBe(100);
    expect(aadhithya.actionableMissingDates).toEqual([]);

    const riya = await computeKpi(
      "kpi-fixture-riya-kumari",
      "2026-11-01",
      "2026-12-07",
      "full_time",
      undefined,
      { allowLocalFallback: true }
    );
    expect(riya.dataStatus).toBe("ok");
    expect(riya.sourceErrors).toEqual([]);
    expect(riya.joinedOn).toBe("2026-11-25");
    expect(riya.calendarDays.find((d) => d.date === "2026-11-24")?.status).toBe("not_employed");
    expect(riya.metrics.days_worked_vs_expected.value).toBe(100);
    expect(riya.actionableMissingDates).toEqual([]);

    const sanjay = await computeKpi(
      "kpi-fixture-sanjay",
      "2026-11-01",
      "2026-12-07",
      "full_time",
      undefined,
      { allowLocalFallback: true }
    );
    expect(sanjay.dataStatus).toBe("ok");
    expect(sanjay.joinedOn).toBe("2026-11-23");
    expect(sanjay.calendarDays.find((d) => d.date === "2026-11-20")?.status).toBe("not_employed");
    expect(sanjay.calendarDays.find((d) => d.date === "2026-12-05")?.status).toBe("absent");
    expect(sanjay.metrics.days_worked_vs_expected.displayValue).toBe("12 of 13 scheduled days (92%)");

    const akash = await computeKpi(
      "kpi-fixture-akash",
      "2026-11-01",
      "2026-12-07",
      "full_time",
      undefined,
      { allowLocalFallback: true }
    );
    expect(akash.dataStatus).toBe("ok");
    expect(akash.joinedOn).toBe("2026-11-10");
    expect(akash.calendarDays.find((d) => d.date === "2026-12-07")?.status).toBe("half_day");
    expect(akash.calendarDays.find((d) => d.date === "2026-12-07")?.label).toBe("Half Day");
    expect(akash.calendarDays.find((d) => d.date === "2026-12-07")?.workedMinutes).toBe(240);
    expect(akash.metrics.days_worked_vs_expected.value).toBe(100);

    const mahesh = await computeKpi(
      "kpi-fixture-mahesh",
      "2026-11-01",
      "2026-12-07",
      "full_time",
      undefined,
      { allowLocalFallback: true }
    );
    expect(mahesh.dataStatus).toBe("ok");
    expect(mahesh.joinedOn).toBe("2026-11-02");
    expect(mahesh.calendarDays.find((d) => d.date === "2026-11-02")?.status).toBe("absent");
  });

  it("3. Loading KPI data for Shriharini in December 2026 returns 0 unavailable tables and 48h worked hours (Dec 1-5, Dec 7 = 6 days x 8h)", async () => {
    const shrihariniDec = await computeKpi(
      "kpi-fixture-shriharini",
      "2026-12-01",
      "2026-12-10",
      "full_time",
      undefined,
      { allowLocalFallback: true, employeeNameHint: "Shriharini" }
    );
    expect(shrihariniDec.dataStatus).toBe("ok");
    expect(shrihariniDec.sourceErrors).toEqual([]);
    expect(shrihariniDec.joinedOn).toBe("2026-10-01");
    expect(shrihariniDec.hoursBreakdown.workedMinutes).toBe(2880); // 48.0h
    expect(shrihariniDec.metrics.worked_hours_vs_target.breakdown).toContain("48.0h worked");
  });

  it("4. Injects 7-employee fixture when DB has Shriharini's UUID row but attendance/session tables return 0 rows, and enables fallback on localhost:3000", async () => {
    state.errors = {};
    state.employees = [
      {
        id: "db-uuid-shriharini",
        full_name: "Shriharini",
        email: "shriharini3108@gmail.com",
        status: "active",
        employment_category: "full_time",
        work_target_minutes: 480,
        timezone: "Asia/Kolkata",
      },
    ];

    const res = await computeKpi(
      "db-uuid-shriharini",
      "2026-12-01",
      "2026-12-10",
      "full_time",
      undefined,
      { allowLocalFallback: true }
    );
    expect(res.dataStatus).toBe("ok");
    expect(res.sourceErrors).toEqual([]);
    expect(res.hoursBreakdown.workedMinutes).toBe(2880);
    expect(res.metrics.days_worked_vs_expected.value).toBeGreaterThan(0);

    expect(
      isKpiLocalFallbackEnabled({
        headers: { get: (name: string) => (name.toLowerCase() === "host" ? "localhost:3000" : null) },
      })
    ).toBe(true);
  });
});
