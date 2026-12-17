// @vitest-environment jsdom
import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

const mockState: {
  employees: any[];
  attendance_days: any[];
  attendance_sessions: any[];
  leave_requests: any[];
  leave_types: any[];
} = {
  employees: [
    {
      id: "emp-low-data",
      organization_id: "org-1",
      full_name: "Low Data Employee",
      status: "active",
      employment_category: "full_time",
      work_target_minutes: 480,
      timezone: "Asia/Kolkata",
      joined_on: "2026-12-01",
    },
  ],
  attendance_days: [],
  attendance_sessions: [],
  leave_requests: [],
  leave_types: [],
};

function makeQuery(table: string) {
  const ops: Array<(r: any[]) => any[]> = [];
  let isSingle = false;

  const exec = () => {
    let result = [...((mockState as any)[table] || [])];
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
    gte(col: string, val: any) {
      ops.push((r) => r.filter((row) => row[col] != null && String(row[col]) >= String(val)));
      return builder;
    },
    lte(col: string, val: any) {
      ops.push((r) => r.filter((row) => row[col] != null && String(row[col]) <= String(val)));
      return builder;
    },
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
    from: (table: string) => makeQuery(table),
  },
}));

import {
  getKolkataWeekBounds,
  getKolkataPresetDates,
  calculateKpiHistoricalPeriods,
} from "@/features/kpi/date-helper";
import { computeKpi } from "@/features/kpi/compute";
import { getScoreSummaryInfo } from "@/features/kpi/plain-language";
import { KpiBentoOverview } from "@/features/kpi/components/kpi-bento-overview";

afterEach(() => {
  cleanup();
});

describe("KPI Week Alignment & Insufficient Data Guardrail", () => {
  it("1. Standardizes week ranges and chart history buckets to Sunday..Saturday matching the calendar grid", () => {
    // 2026-12-10 is Thursday -> week bounds should be Sunday 2026-12-06 .. Saturday 2026-12-12
    expect(getKolkataWeekBounds("2026-12-10")).toEqual({
      from: "2026-12-06",
      to: "2026-12-12",
    });

    const weekPreset = getKolkataPresetDates("week");
    const presetStartDay = new Date(`${weekPreset.from}T00:00:00Z`).getUTCDay();
    expect(presetStartDay).toBe(0); // Sunday

    const historyWeeks = calculateKpiHistoricalPeriods(6, "week", "2026-12-10");
    expect(historyWeeks).toHaveLength(6);
    expect(historyWeeks.map((w) => w.label)).toEqual([
      "1 Nov",
      "8 Nov",
      "15 Nov",
      "22 Nov",
      "29 Nov",
      "6 Dec",
    ]);
    for (const w of historyWeeks) {
      expect(new Date(`${w.from}T00:00:00Z`).getUTCDay()).toBe(0); // Every bucket starts on Sunday
    }
    expect(historyWeeks[4]).toEqual({ label: "29 Nov", from: "2026-11-29", to: "2026-12-05" });
    expect(historyWeeks[5]).toEqual({ label: "6 Dec", from: "2026-12-06", to: "2026-12-10" });
  });

  it("2. Returns null overallScore and renders 'Insufficient data' when most scored metrics (e.g. tasks & punctuality) are missing", async () => {
    // Single live shift on 2026-12-10 with no finalized punctuality and no tasks assigned (only 2/5 metrics)
    mockState.attendance_days = [];
    mockState.attendance_sessions = [
      {
        id: "live-1",
        employee_id: "emp-low-data",
        work_date: "2026-12-10",
        check_in_at: "2026-12-10T04:00:00.000Z",
        check_out_at: null,
        source: "web",
        early_checkout: false,
      },
    ];

    const res = await computeKpi("emp-low-data", "2026-12-10", "2026-12-10", "full_time", "org-1");
    expect(res.dataPointsCount).toBeLessThan(3);
    expect(res.overallScore).toBeNull();

    const summary = getScoreSummaryInfo({
      overallScore: res.overallScore,
      target: 90,
      currentMetrics: res.metrics,
    });
    expect(summary.statusKey).toBe("no_data");
    expect(summary.comparisonLine).toBe("Insufficient data · Target 90%");

    render(
      <KpiBentoOverview
        overallScore={res.overallScore}
        overallTarget={90}
        trend={null}
        previousPeriodComparable={false}
        previousPeriodLabel="prior period"
        periodLabel="10 December"
        currentMetrics={res.metrics}
        hoursBreakdown={res.hoursBreakdown}
        historyPeriods={[]}
        onExportCsv={vi.fn()}
        onOpenMetric={vi.fn()}
      />
    );

    expect(screen.getAllByText("--").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Insufficient data")).toBeInTheDocument();
  });

  it("3. Calculates overallScore from finalized attendance and hours when tasks are unassigned, and marks Sunday 2026-12-06 as Weekly Off", async () => {
    mockState.attendance_days = [
      { employee_id: "emp-low-data", work_date: "2026-12-04", status: "present", is_late: false, total_minutes: 480 },
      { employee_id: "emp-low-data", work_date: "2026-12-05", status: "present", is_late: false, total_minutes: 480 },
      { employee_id: "emp-low-data", work_date: "2026-12-07", status: "present", is_late: false, total_minutes: 480 },
    ];
    mockState.attendance_sessions = [
      { id: "s1", employee_id: "emp-low-data", work_date: "2026-12-04", check_in_at: "2026-12-04T04:00:00Z", check_out_at: "2026-12-04T12:00:00Z", source: "web" },
      { id: "s2", employee_id: "emp-low-data", work_date: "2026-12-05", check_in_at: "2026-12-05T04:00:00Z", check_out_at: "2026-12-05T12:00:00Z", source: "web" },
      { id: "s3", employee_id: "emp-low-data", work_date: "2026-12-07", check_in_at: "2026-12-07T04:00:00Z", check_out_at: "2026-12-07T12:00:00Z", source: "web" },
    ];

    const res = await computeKpi("emp-low-data", "2026-12-04", "2026-12-07", "full_time", "org-1");
    expect(res.metrics.tasks_completed_vs_assigned.value).toBeNull();
    expect(res.overallScore).toBe(100);

    const sunDec6 = res.calendarDays.find((d) => d.date === "2026-12-06");
    expect(sunDec6?.status).toBe("weekend");
    expect(sunDec6?.label).toBe("Weekly Off");
    expect(res.actionableMissingDates).not.toContain("2026-12-06");
  });

  it("4. Proportionally normalizes attendance and hours weights when tasks are unassigned", async () => {
    mockState.attendance_days = [
      { employee_id: "emp-low-data", work_date: "2026-12-03", status: "present", is_late: false, total_minutes: 480 },
      { employee_id: "emp-low-data", work_date: "2026-12-04", status: "present", is_late: true, total_minutes: 360 },
    ];
    mockState.attendance_sessions = [
      { id: "s1", employee_id: "emp-low-data", work_date: "2026-12-03", check_in_at: "2026-12-03T03:30:00Z", check_out_at: "2026-12-03T11:30:00Z", source: "web" },
      { id: "s2", employee_id: "emp-low-data", work_date: "2026-12-04", check_in_at: "2026-12-04T05:30:00Z", check_out_at: "2026-12-04T11:30:00Z", source: "web" },
    ];

    const res = await computeKpi("emp-low-data", "2026-12-03", "2026-12-04", "full_time", "org-1");
    expect(res.metrics.on_time_check_in_rate.value).toBe(50);
    expect(res.metrics.days_worked_vs_expected.value).toBe(100);
    expect(res.metrics.worked_hours_vs_target.value).toBe(88);
    expect(res.metrics.tasks_completed_vs_assigned.value).toBeNull();
    // (50 * 0.20 + 100 * 0.20 + 88 * 0.25) / 0.65 = 52 / 0.65 = 80
    expect(res.overallScore).toBe(80);
  });

  it("5. Credits approved paid leave neutrally while excluding unpaid/LOP leave from hours and attendance credits", async () => {
    mockState.leave_types = [
      { id: "lt-cl", code: "CL", name: "Casual Leave", is_paid: true },
      { id: "lt-unpaid", code: "UNPAID", name: "Unpaid Leave", is_paid: false },
    ];
    // Mon 2026-12-07: Present (8h)
    // Tue 2026-12-08: Approved Paid CL (full day) -> excluded from expected, +8h credit
    // Wed 2026-12-09: Approved Unpaid Leave (full day) -> stays in expected, +0h credit
    // Thu 2026-12-10: Half-day Paid CL + Half-day Unpaid Leave -> 0.5d expected, +4h credit
    // Fri 2026-12-11: Present (8h)
    mockState.attendance_days = [
      { employee_id: "emp-low-data", work_date: "2026-12-07", status: "present", is_late: false, total_minutes: 480 },
      { employee_id: "emp-low-data", work_date: "2026-12-11", status: "present", is_late: false, total_minutes: 480 },
    ];
    mockState.attendance_sessions = [
      { id: "s1", employee_id: "emp-low-data", work_date: "2026-12-07", check_in_at: "2026-12-07T03:30:00Z", check_out_at: "2026-12-07T11:30:00Z", source: "web" },
      { id: "s2", employee_id: "emp-low-data", work_date: "2026-12-11", check_in_at: "2026-12-11T03:30:00Z", check_out_at: "2026-12-11T11:30:00Z", source: "web" },
    ];
    mockState.leave_requests = [
      { employee_id: "emp-low-data", leave_type_id: "lt-cl", start_date: "2026-12-08", end_date: "2026-12-08", day_part: "full", status: "approved" },
      { employee_id: "emp-low-data", leave_type_id: "lt-unpaid", start_date: "2026-12-09", end_date: "2026-12-09", day_part: "full", status: "approved" },
      { employee_id: "emp-low-data", leave_type_id: "lt-cl", start_date: "2026-12-10", end_date: "2026-12-10", day_part: "first_half", status: "approved" },
      { employee_id: "emp-low-data", leave_type_id: "lt-unpaid", start_date: "2026-12-10", end_date: "2026-12-10", day_part: "second_half", status: "approved" },
    ];

    const res = await computeKpi("emp-low-data", "2026-12-07", "2026-12-11", "full_time", "org-1");

    // Paid leave = 1.5d (8h + 4h = 12h credit); unpaid leave = 1.5d (0h credit)
    // Expected days = 5 - 1.5 = 3.5; worked = 2 -> 2/3.5 = 57%
    expect(res.eligibleDaysElapsed).toBe(3.5);
    expect(res.metrics.days_worked_vs_expected.value).toBe(57);
    expect(res.hoursBreakdown.leaveCreditMinutes).toBe(720); // 12h paid only
    // Effective hours = 16h worked + 12h paid leave = 28h / 40h target = 70%
    expect(res.metrics.worked_hours_vs_target.value).toBe(70);
    expect(res.metrics.on_time_check_in_rate.value).toBe(100);
    // (100 * 0.20 + 57 * 0.20 + 70 * 0.25) / 0.65 = 48.9 / 0.65 = 75%
    expect(res.overallScore).toBe(75);

    const paidDay = res.calendarDays.find((d) => d.date === "2026-12-08");
    const unpaidDay = res.calendarDays.find((d) => d.date === "2026-12-09");
    const mixedDay = res.calendarDays.find((d) => d.date === "2026-12-10");
    expect(paidDay?.label).toBe("Approved Leave");
    expect(unpaidDay?.label).toBe("Unpaid Leave");
    expect(mixedDay?.label).toBe("Paid + Unpaid Leave");

    const unpaidHourRow = res.metricDetails.worked_hours_vs_target.rows.find((r) => r.date === "2026-12-09");
    const mixedHourRow = res.metricDetails.worked_hours_vs_target.rows.find((r) => r.date === "2026-12-10");
    expect(unpaidHourRow?.checkIn).toBe("0.0 hrs effective");
    expect(unpaidHourRow?.statusText).toBe("Unpaid Leave");
    expect(mixedHourRow?.checkIn).toBe("4.0 hrs effective");

    // Cleanup shared mock state
    mockState.leave_requests = [];
    mockState.leave_types = [];
  });
});
