import { describe, it, expect, vi, beforeEach } from "vitest";

interface MockDbState {
  employees: any[];
  organizations: any[];
  attendance_policies: any[];
  locations: any[];
  kpi_config_versions: any[];
  attendance_days: any[];
  attendance_sessions: any[];
  regularization_requests: any[];
  leave_requests: any[];
  holidays: any[];
  company_days_off: any[];
  tasks: any[];
  task_events: any[];
  kpi_adjustments: any[];
}

const state: MockDbState = {
  employees: [],
  organizations: [],
  attendance_policies: [],
  locations: [],
  kpi_config_versions: [],
  attendance_days: [],
  attendance_sessions: [],
  regularization_requests: [],
  leave_requests: [],
  holidays: [],
  company_days_off: [],
  tasks: [],
  task_events: [],
  kpi_adjustments: [],
};

function makeQuery(table: string) {
  const ops: Array<(r: any[]) => any[]> = [];
  let isSingle = false;

  const exec = () => {
    let result = [...((state as any)[table] || [])];
    for (const fn of ops) result = fn(result);
    if (isSingle) return { data: result[0] || null, error: null };
    return { data: result, error: null };
  };

  const builder: any = {
    select() {
      return builder;
    },
    eq(col: string, val: any) {
      ops.push((r) => r.filter((row) => row[col] === val));
      return builder;
    },
    in(col: string, vals: any[]) {
      const set = new Set(vals || []);
      ops.push((r) => r.filter((row) => set.has(row[col])));
      return builder;
    },
    gte(col: string, val: any) {
      ops.push((r) => r.filter((row) => row[col] != null && String(row[col]) >= String(val)));
      return builder;
    },
    lte(col: string, val: any) {
      ops.push((r) => r.filter((row) => row[col] != null && String(row[col]) <= String(val)));
      return builder;
    },
    or(expr: string) {
      const clauses = expr.split(",").map((c) => c.trim());
      ops.push((r) =>
        r.filter((row) =>
          clauses.some((cl) => {
            const m = cl.match(/^([^.]+)\.eq\.(.+)$/);
            return m ? String(row[m[1]]) === String(m[2]) : false;
          })
        )
      );
      return builder;
    },
    order(col: string, opts?: { ascending?: boolean }) {
      const asc = opts?.ascending !== false;
      ops.push((r) =>
        [...r].sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          return asc ? av.localeCompare(bv) : bv.localeCompare(av);
        })
      );
      return builder;
    },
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
    from: (table: string) => makeQuery(table),
  },
}));

import { computeKpi } from "@/features/kpi/compute";

describe("KPI Start Date Resolution, Active Days & Hours Anomaly Flags", () => {
  beforeEach(() => {
    state.employees = [];
    state.organizations = [{ id: "org-1", timezone: "Asia/Kolkata", work_mode: "office" }];
    state.attendance_policies = [
      {
        organization_id: "org-1",
        weekly_off_days: [0], // Sunday only (6-day workweek: Mon-Sat)
        shift_start_time: "09:00:00",
        shift_end_time: "17:00:00",
        is_active: true,
        updated_at: "2026-11-01T00:00:00Z",
      },
    ];
    state.locations = [];
    state.kpi_config_versions = [];
    state.attendance_days = [];
    state.attendance_sessions = [];
    state.regularization_requests = [];
    state.leave_requests = [];
    state.holidays = [];
    state.company_days_off = [];
    state.tasks = [];
    state.task_events = [];
    state.kpi_adjustments = [];
  });

  it("1. Resolves Riya's effective start date from real attendance when joined_on is later (27 Nov – 3 Dec 2026 = 6/6 days, 48h)", async () => {
    state.employees.push({
      id: "riya",
      organization_id: "org-1",
      full_name: "Riya",
      status: "active",
      employment_category: "full_time",
      work_target_minutes: 480,
      timezone: "Asia/Kolkata",
      joined_on: "2026-12-02", // Stale/late joined_on that previously dropped Nov 27..Dec 1
    });

    const activeDates = [
      "2026-11-27",
      "2026-11-28",
      // 2026-11-29 is Sunday (weekly off)
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
    ];
    for (const d of activeDates) {
      state.attendance_days.push({
        employee_id: "riya",
        work_date: d,
        status: "present",
        is_late: false,
        total_minutes: 480,
      });
      state.attendance_sessions.push({
        id: `sess-${d}`,
        employee_id: "riya",
        work_date: d,
        check_in_at: `${d}T03:30:00.000Z`,
        check_out_at: `${d}T11:30:00.000Z`,
        source: "web",
        early_checkout: false,
      });
    }

    const res = await computeKpi("riya", "2026-11-27", "2026-12-03", "full_time", "org-1");

    expect(res.joinedOn).toBe("2026-11-27");
    expect(res.eligibleDaysElapsed).toBe(6);
    expect(res.metrics.days_worked_vs_expected.value).toBe(100);
    expect(res.metrics.days_worked_vs_expected.displayValue).toBe("6 of 6 scheduled days (100%)");
    expect(res.hoursBreakdown.targetMinutes).toBe(2880); // 48.0h
    expect(res.hoursBreakdown.workedMinutes).toBe(2880); // 48.0h
    expect(res.metrics.worked_hours_vs_target.displayValue).toBe("48.0h / 48.0h (100%)");
    expect(res.metrics.worked_hours_vs_target.status).toBe("on_track");
    expect(res.calendarDays.filter((d) => d.status === "not_employed")).toHaveLength(0);
    expect(res.calendarDays.find((d) => d.date === "2026-11-29")?.status).toBe("weekend");
  });

  it("2. Respects accurate join dates for recent joiners Sanjay (23 Nov) and Akash (10 Nov) while ignoring pre-hire 0m absent rows", async () => {
    state.employees.push(
      {
        id: "sanjay",
        organization_id: "org-1",
        full_name: "Sanjay",
        status: "active",
        employment_category: "full_time",
        work_target_minutes: 480,
        timezone: "Asia/Kolkata",
        joined_on: "2026-11-23",
      },
      {
        id: "akash",
        organization_id: "org-1",
        full_name: "Akash",
        status: "active",
        employment_category: "full_time",
        work_target_minutes: 480,
        timezone: "Asia/Kolkata",
        joined_on: "2026-11-10",
      }
    );

    // Bogus pre-hire absent row for Sanjay on Nov 21 should be ignored
    state.attendance_days.push({
      employee_id: "sanjay",
      work_date: "2026-11-21",
      status: "absent",
      is_late: false,
      total_minutes: 0,
    });
    for (const d of ["2026-11-23", "2026-11-24", "2026-11-25"]) {
      state.attendance_days.push({
        employee_id: "sanjay",
        work_date: d,
        status: "present",
        is_late: false,
        total_minutes: 480,
      });
    }

    const sanjayRes = await computeKpi("sanjay", "2026-11-18", "2026-11-25", "full_time", "org-1");
    expect(sanjayRes.joinedOn).toBe("2026-11-23");
    expect(sanjayRes.eligibleDaysElapsed).toBe(3); // Nov 23, 24, 25
    expect(sanjayRes.metrics.days_worked_vs_expected.displayValue).toBe("3 of 3 scheduled days (100%)");
    expect(sanjayRes.calendarDays.find((d) => d.date === "2026-11-21")?.status).toBe("not_employed");

    for (const d of ["2026-11-10", "2026-11-11", "2026-11-12"]) {
      state.attendance_days.push({
        employee_id: "akash",
        work_date: d,
        status: "present",
        is_late: false,
        total_minutes: 480,
      });
    }
    const akashRes = await computeKpi("akash", "2026-11-09", "2026-11-12", "full_time", "org-1");
    expect(akashRes.joinedOn).toBe("2026-11-10");
    expect(akashRes.eligibleDaysElapsed).toBe(3);
    expect(akashRes.calendarDays.find((d) => d.date === "2026-11-09")?.status).toBe("not_employed");
  });

  it("3. Flags abnormally high worked hours (24.3h over 2 days) and unclosed/auto-closed past sessions instead of silently marking on_track", async () => {
    state.employees.push({
      id: "emp-anom",
      organization_id: "org-1",
      full_name: "Anomaly Test",
      status: "active",
      employment_category: "full_time",
      work_target_minutes: 480,
      timezone: "Asia/Kolkata",
      joined_on: "2026-12-01",
    });

    // 24.3h (1458m) across 2 days -> ~12.15h/day against 16.0h target
    state.attendance_days.push(
      {
        employee_id: "emp-anom",
        work_date: "2026-12-02",
        status: "present",
        is_late: false,
        total_minutes: 738, // 12.3h
      },
      {
        employee_id: "emp-anom",
        work_date: "2026-12-03",
        status: "present",
        is_late: false,
        total_minutes: 720, // 12.0h
      }
    );
    state.attendance_sessions.push(
      {
        id: "s-1",
        employee_id: "emp-anom",
        work_date: "2026-12-02",
        check_in_at: "2026-12-02T03:30:00.000Z",
        check_out_at: null, // Unclosed past session
        source: "web",
        early_checkout: false,
      },
      {
        id: "s-2",
        employee_id: "emp-anom",
        work_date: "2026-12-03",
        check_in_at: "2026-12-03T03:30:00.000Z",
        check_out_at: "2026-12-03T15:30:00.000Z",
        source: "auto",
        early_checkout: false,
      }
    );

    const res = await computeKpi("emp-anom", "2026-12-02", "2026-12-03", "full_time", "org-1");

    expect(res.hoursBreakdown.hasAbnormalHours).toBe(true);
    expect(res.hoursBreakdown.hasUnclosedSessions).toBe(true);
    expect(res.hoursBreakdown.excessiveHoursDates).toEqual(["2026-12-02", "2026-12-03"]);
    expect(res.hoursBreakdown.unclosedSessionDates).toEqual(["2026-12-02", "2026-12-03"]);
    expect(res.hoursBreakdown.anomalyFlags?.length).toBeGreaterThanOrEqual(2);
    expect(res.metrics.worked_hours_vs_target.status).toBe("at_risk");
    expect(res.metrics.worked_hours_vs_target.anomalyFlags?.length).toBeGreaterThanOrEqual(2);
    expect(res.metricDetails.worked_hours_vs_target.limitationNote).toContain("Abnormally high worked hours");
  });
});
