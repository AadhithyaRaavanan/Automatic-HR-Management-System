// ============================================================================
// Deterministic Local-Dev / Fallback Attendance & Holiday Fixture for KPI
// Active roster (7 employees): Mahesh, Shriharini, James Aadhithyan,
// Aadhithya Raavanan, Akash, Sanjay, Riya Kumari (2026-10-01 .. 2026-12-07)
// Excludes Keerthana, Abinaya/Abhinaya, Gayathiri, and Malarvizhi.
// ============================================================================

import { isDemoModeEnabled } from "@/lib/config/demo";
import { isSupabaseAdminConfigured } from "@/lib/supabase/admin-config";

export function isKpiLocalFallbackEnabled(request?: {
  headers?: { get(name: string): string | null };
}): boolean {
  if (process.env.NODE_ENV === "development" || isDemoModeEnabled()) return true;
  if (process.env.NODE_ENV !== "test" && !isSupabaseAdminConfigured()) return true;
  const host = request?.headers?.get("host") || "";
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
}

export interface ExcelFixtureHoliday {
  date: string;
  name: string;
  is_active: boolean;
}

export interface ExcelFixtureAttendanceDay {
  employee_id: string;
  work_date: string;
  status: "present" | "half_day" | "absent";
  is_late: boolean;
  total_minutes: number;
  note?: string;
}

export interface ExcelFixtureAttendanceSession {
  id: string;
  employee_id: string;
  work_date: string;
  check_in_at: string;
  check_out_at: string;
  source: "web";
  early_checkout: boolean;
}

export interface ExcelFixtureEmployee {
  id: string;
  full_name: string;
  aliases: string[];
  email: string;
  joinDate: string;
  employment_category: "full_time";
  work_target_minutes: number;
  timezone: "Asia/Kolkata";
  status: "active";
}

export const EXCEL_FIXTURE_HOLIDAYS: ExcelFixtureHoliday[] = [
  { date: "2026-10-02", name: "Govt Holiday", is_active: true },
  { date: "2026-10-19", name: "Govt Holiday", is_active: true },
  { date: "2026-10-20", name: "Govt Holiday", is_active: true },
  { date: "2026-10-29", name: "Holiday", is_active: true },
  { date: "2026-11-07", name: "Holiday", is_active: true },
  { date: "2026-11-08", name: "Holiday", is_active: true },
  { date: "2026-11-09", name: "Holiday", is_active: true },
];

export const EXCEL_FIXTURE_EXCLUDED_NAMES = [
  "keerthana",
  "abinaya",
  "abhinaya",
  "gayathiri",
  "malarvizhi",
] as const;

export const EXCEL_FIXTURE_EMPLOYEES: ExcelFixtureEmployee[] = [
  {
    id: "kpi-fixture-shriharini",
    full_name: "Shriharini",
    aliases: ["shriharini"],
    email: "shriharini@zenxea.local",
    joinDate: "2026-10-01",
    employment_category: "full_time",
    work_target_minutes: 480,
    timezone: "Asia/Kolkata",
    status: "active",
  },
  {
    id: "kpi-fixture-james-aadhithyan",
    full_name: "James Aadhithyan",
    aliases: ["james aadhithyan", "james aathithyan", "james"],
    email: "james.aadhithyan@zenxea.local",
    joinDate: "2026-10-14",
    employment_category: "full_time",
    work_target_minutes: 480,
    timezone: "Asia/Kolkata",
    status: "active",
  },
  {
    id: "kpi-fixture-mahesh",
    full_name: "Mahesh",
    aliases: ["mahesh", "magesh"],
    email: "mahesh@zenxea.local",
    joinDate: "2026-11-02",
    employment_category: "full_time",
    work_target_minutes: 480,
    timezone: "Asia/Kolkata",
    status: "active",
  },
  {
    id: "kpi-fixture-aadhithya-raavanan",
    full_name: "Aadhithya Raavanan",
    aliases: ["aadhithya raavanan", "aadhithya"],
    email: "aadhithya.raavanan@gmail.com",
    joinDate: "2026-11-02",
    employment_category: "full_time",
    work_target_minutes: 480,
    timezone: "Asia/Kolkata",
    status: "active",
  },
  {
    id: "kpi-fixture-akash",
    full_name: "Akash",
    aliases: ["akash"],
    email: "akash@zenxea.local",
    joinDate: "2026-11-10",
    employment_category: "full_time",
    work_target_minutes: 480,
    timezone: "Asia/Kolkata",
    status: "active",
  },
  {
    id: "kpi-fixture-sanjay",
    full_name: "Sanjay",
    aliases: ["sanjay"],
    email: "sanjay@zenxea.local",
    joinDate: "2026-11-23",
    employment_category: "full_time",
    work_target_minutes: 480,
    timezone: "Asia/Kolkata",
    status: "active",
  },
  {
    id: "kpi-fixture-riya-kumari",
    full_name: "Riya Kumari",
    aliases: ["riya kumari", "riya"],
    email: "riya.kumari@zenxea.local",
    joinDate: "2026-11-25",
    employment_category: "full_time",
    work_target_minutes: 480,
    timezone: "Asia/Kolkata",
    status: "active",
  },
];

interface EmployeeDaySpec {
  present: string[];
  permission1h?: string[];
  halfDay?: string[];
  absent?: string[];
}

function expandMonthDates(yearMonth: string, days: number[]): string[] {
  return days.map((d) => `${yearMonth}-${String(d).padStart(2, "0")}`);
}

const EMPLOYEE_SPECS: Record<string, EmployeeDaySpec> = {
  "kpi-fixture-shriharini": {
    present: [
      ...expandMonthDates("2026-10", [
        1, 3, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16, 17, 21, 22, 23, 24, 26, 28, 29,
      ]),
      ...expandMonthDates("2026-11", [
        2, 3, 4, 5, 6, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 21, 23, 24, 25, 26, 27, 28, 30,
      ]),
      ...expandMonthDates("2026-12", [1, 2, 3, 4, 5, 7]),
    ],
    permission1h: ["2026-11-19"],
    halfDay: ["2026-10-30"],
    absent: ["2026-10-31"],
  },
  "kpi-fixture-james-aadhithyan": {
    present: [
      ...expandMonthDates("2026-10", [14, 15, 16, 17, 21, 22, 23, 24, 26, 28, 29, 30, 31]),
      ...expandMonthDates("2026-11", [
        2, 3, 4, 6, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27, 28, 30,
      ]),
      ...expandMonthDates("2026-12", [1, 2, 3, 4, 5, 7]),
    ],
    permission1h: ["2026-11-05"],
  },
  "kpi-fixture-mahesh": {
    present: [
      ...expandMonthDates("2026-11", [
        3, 4, 5, 6, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27, 28, 30,
      ]),
      ...expandMonthDates("2026-12", [1, 2, 3, 4, 5, 7]),
    ],
    absent: ["2026-11-02"],
  },
  "kpi-fixture-aadhithya-raavanan": {
    present: [
      ...expandMonthDates("2026-11", [
        2, 3, 4, 5, 6, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27, 28, 30,
      ]),
      ...expandMonthDates("2026-12", [1, 2, 3, 4, 5, 7]),
    ],
  },
  "kpi-fixture-akash": {
    present: [
      ...expandMonthDates("2026-11", [
        10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27, 28, 30,
      ]),
      ...expandMonthDates("2026-12", [1, 2, 3, 4, 5]),
    ],
    halfDay: ["2026-12-07"],
  },
  "kpi-fixture-sanjay": {
    present: [
      ...expandMonthDates("2026-11", [23, 24, 25, 26, 27, 28, 30]),
      ...expandMonthDates("2026-12", [1, 2, 3, 4, 7]),
    ],
    absent: ["2026-12-05"],
  },
  "kpi-fixture-riya-kumari": {
    present: [
      ...expandMonthDates("2026-11", [25, 26, 27, 28, 30]),
      ...expandMonthDates("2026-12", [1, 2, 3, 4, 5, 7]),
    ],
  },
};

export function findExcelFixtureEmployee(params: {
  employeeId?: string | null;
  fullName?: string | null;
  email?: string | null;
}): ExcelFixtureEmployee | null {
  const idNorm = (params.employeeId || "").trim().toLowerCase();
  const nameNorm = (params.fullName || "").trim().toLowerCase();
  const emailNorm = (params.email || "").trim().toLowerCase();

  if (
    EXCEL_FIXTURE_EXCLUDED_NAMES.some(
      (ex) => nameNorm.includes(ex) || emailNorm.includes(ex) || idNorm.includes(ex)
    )
  ) {
    return null;
  }

  for (const emp of EXCEL_FIXTURE_EMPLOYEES) {
    if (idNorm && emp.id === idNorm) return emp;
    if (emailNorm && emp.email.toLowerCase() === emailNorm) return emp;
    if (
      nameNorm &&
      (emp.full_name.toLowerCase() === nameNorm ||
        emp.aliases.some((a) => a === nameNorm || nameNorm.includes(a)))
    ) {
      return emp;
    }
  }
  return null;
}

export function getExcelFixtureAttendanceForRange(
  fixtureEmpId: string,
  targetEmployeeId: string,
  from: string,
  to: string
): {
  attendanceDays: ExcelFixtureAttendanceDay[];
  attendanceSessions: ExcelFixtureAttendanceSession[];
  holidays: ExcelFixtureHoliday[];
} {
  const spec = EMPLOYEE_SPECS[fixtureEmpId];
  const attendanceDays: ExcelFixtureAttendanceDay[] = [];
  const attendanceSessions: ExcelFixtureAttendanceSession[] = [];

  if (spec) {
    const pushDay = (
      date: string,
      status: "present" | "half_day" | "absent",
      totalMinutes: number,
      checkOutIst?: string,
      note?: string
    ) => {
      if (date < from || date > to) return;
      attendanceDays.push({
        employee_id: targetEmployeeId,
        work_date: date,
        status,
        is_late: false,
        total_minutes: totalMinutes,
        note,
      });
      if (checkOutIst) {
        attendanceSessions.push({
          id: `fixture-sess-${targetEmployeeId}-${date}`,
          employee_id: targetEmployeeId,
          work_date: date,
          check_in_at: `${date}T09:30:00+05:30`,
          check_out_at: `${date}T${checkOutIst}+05:30`,
          source: "web",
          early_checkout: status === "half_day",
        });
      }
    };

    for (const d of spec.present) {
      pushDay(d, "present", 480, "17:30:00");
    }
    for (const d of spec.permission1h || []) {
      pushDay(d, "present", 420, "16:30:00", "1h permission");
    }
    for (const d of spec.halfDay || []) {
      pushDay(d, "half_day", 240, "13:30:00", "Half day");
    }
    for (const d of spec.absent || []) {
      pushDay(d, "absent", 0);
    }

    attendanceDays.sort((a, b) => a.work_date.localeCompare(b.work_date));
    attendanceSessions.sort((a, b) => a.work_date.localeCompare(b.work_date));
  }

  const holidays = EXCEL_FIXTURE_HOLIDAYS.filter((h) => h.date >= from && h.date <= to);

  return { attendanceDays, attendanceSessions, holidays };
}
