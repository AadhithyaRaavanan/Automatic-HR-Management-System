import ExcelJS from "exceljs";
import type {
  PayrollAttendanceDayInput,
  PayrollEmployeeInput,
  PayrollHolidayInput,
  PayrollSalaryProfileInput,
} from "@/features/payroll/engine/types";

export interface ParsedAttendanceCell {
  raw: string | null;
  status: "present" | "half_day" | "absent" | "missing";
  totalMinutes: number;
}

/**
 * Parses raw Attendance.xlsx cell strings into canonical payroll attendance statuses.
 * Handles notations observed in Zen Xea sheets:
 * - "P", "p", "1", "1-1hr (p)", "1- 1hr P" -> present (480m)
 * - "HD", "0.5", "half", "half_day" -> half_day (240m)
 * - "A", "absent", "0" -> absent (0m)
 * - null / "" / "-" -> missing (needs review)
 */
export function parseAttendanceCellStatus(rawCell: unknown): ParsedAttendanceCell {
  if (rawCell === null || rawCell === undefined) {
    return { raw: null, status: "missing", totalMinutes: 0 };
  }
  const str = String(rawCell).trim();
  if (!str || str === "-" || str.toLowerCase() === "null") {
    return { raw: str || null, status: "missing", totalMinutes: 0 };
  }

  const lower = str.toLowerCase();
  if (
    lower === "p" ||
    lower === "present" ||
    lower === "1" ||
    /\(p\)|\b1hr\s*p\b/.test(lower)
  ) {
    return { raw: str, status: "present", totalMinutes: 480 };
  }

  if (lower === "hd" || lower === "half_day" || lower === "half" || lower === "0.5") {
    return { raw: str, status: "half_day", totalMinutes: 240 };
  }

  if (lower === "a" || lower === "absent" || lower === "0") {
    return { raw: str, status: "absent", totalMinutes: 0 };
  }

  return { raw: str, status: "missing", totalMinutes: 0 };
}

export const XLSX_HOLIDAYS: Record<"2026-10" | "2026-11" | "2026-12", PayrollHolidayInput[]> = {
  "2026-10": [
    { id: "hol-oct-02", date: "2026-10-02", name: "Gandhi Jayanti", is_active: true, is_paid: true },
    { id: "hol-oct-19", date: "2026-10-19", name: "Festival Holiday 1", is_active: true, is_paid: true },
    { id: "hol-oct-20", date: "2026-10-20", name: "Festival Holiday 2", is_active: true, is_paid: true },
    { id: "hol-oct-27", date: "2026-10-27", name: "Regional Holiday", is_active: true, is_paid: true },
  ],
  "2026-11": [
    { id: "hol-nov-07", date: "2026-11-07", name: "Festival Eve (Sat)", is_active: true, is_paid: true },
    { id: "hol-nov-08", date: "2026-11-08", name: "Festival Day (Sun Overlap)", is_active: true, is_paid: true },
    { id: "hol-nov-09", date: "2026-11-09", name: "Festival Observance (Mon)", is_active: true, is_paid: true },
  ],
  "2026-12": [],
};

export interface XlsxEmployeeSeed {
  id: string;
  full_name: string;
  email: string;
  joined_on: string;
  exit_date?: string | null;
  monthly_salary: number;
}

export const XLSX_EMPLOYEES: Record<string, XlsxEmployeeSeed> = {
  malarvizhi: {
    id: "10000000-0000-4000-8000-000000000001",
    full_name: "Malarvizhi",
    email: "malarvizhi@zenxea.com",
    joined_on: "2026-01-01",
    monthly_salary: 18000,
  },
  shriharini: {
    id: "10000000-0000-4000-8000-000000000002",
    full_name: "Shriharini",
    email: "shriharini@zenxea.com",
    joined_on: "2026-01-01",
    monthly_salary: 20000,
  },
  abinaya: {
    id: "10000000-0000-4000-8000-000000000003",
    full_name: "Abinaya",
    email: "abinaya@zenxea.com",
    joined_on: "2026-10-09",
    monthly_salary: 15000,
  },
  james: {
    id: "10000000-0000-4000-8000-000000000004",
    full_name: "James Aadhithyan",
    email: "james@zenxea.com",
    joined_on: "2026-10-14",
    monthly_salary: 22000,
  },
  keerthana: {
    id: "10000000-0000-4000-8000-000000000005",
    full_name: "Keerthana k",
    email: "keerthana@zenxea.com",
    joined_on: "2026-10-15",
    monthly_salary: 16000,
  },
  aadhithya: {
    id: "10000000-0000-4000-8000-000000000006",
    full_name: "Aadhithya",
    email: "aadhithya@zenxea.com",
    joined_on: "2026-01-01",
    monthly_salary: 30000,
  },
  magesh: {
    id: "10000000-0000-4000-8000-000000000007",
    full_name: "Magesh",
    email: "magesh@zenxea.com",
    joined_on: "2026-01-01",
    monthly_salary: 21000,
  },
  gayathiri: {
    id: "10000000-0000-4000-8000-000000000008",
    full_name: "Gayathiri",
    email: "gayathiri@zenxea.com",
    joined_on: "2026-11-05",
    exit_date: "2026-11-19",
    monthly_salary: 18000,
  },
  akash: {
    id: "10000000-0000-4000-8000-000000000009",
    full_name: "Akash",
    email: "akash@zenxea.com",
    joined_on: "2026-11-12", // 16 working days remaining in Nov 2026 (Nov 12..30)
    monthly_salary: 15000,
  },
  sanjay: {
    id: "10000000-0000-4000-8000-000000000010",
    full_name: "Sanjay",
    email: "sanjay@zenxea.com",
    joined_on: "2026-11-23",
    monthly_salary: 15000,
  },
  riya: {
    id: "10000000-0000-4000-8000-000000000011",
    full_name: "Riya",
    email: "riya@zenxea.com",
    joined_on: "2026-11-25",
    monthly_salary: 15000,
  },
};

export function toPayrollEmployee(
  seed: XlsxEmployeeSeed,
  overrideWindow?: { joined_on?: string; exit_date?: string | null }
): PayrollEmployeeInput {
  return {
    id: seed.id,
    full_name: seed.full_name,
    email: seed.email,
    joined_on: overrideWindow?.joined_on ?? seed.joined_on,
    exit_date: overrideWindow?.exit_date !== undefined ? overrideWindow.exit_date : seed.exit_date ?? null,
    status: "active",
    timezone: "Asia/Kolkata",
  };
}

export function toSalaryProfile(seed: XlsxEmployeeSeed): PayrollSalaryProfileInput {
  return {
    id: `prof-${seed.id}`,
    employee_id: seed.id,
    monthly_salary: seed.monthly_salary,
  };
}

/**
 * Builds an ExcelJS Workbook matching the October 2026, November 2026, and December 2026 (Dec 1-7)
 * sheets, including leaked 2026-11-02 column in October, special string cells ('1-1hr (p)', '1- 1hr P'),
 * Sunday 2026-11-15 logged attendance, and Abinaya's missing/null cell on 2026-11-24.
 */
export function buildAttendanceFixtureWorkbook(): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();

  // --- Sheet 1: October 2026 (scheduled dates + leaked 2026-11-02 column) ---
  const octCols = [
    "2026-10-01", "2026-10-03", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08",
    "2026-10-09", "2026-10-10", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15",
    "2026-10-16", "2026-10-17", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24",
    "2026-10-26", "2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31",
    "2026-11-02", // Leaked November column in October sheet!
  ];
  const octSheet = wb.addWorksheet("October 2026");
  octSheet.addRow(["Employee", ...octCols]);

  const makeRow = (
    name: string,
    cols: string[],
    joinedOn: string,
    overrides: Record<string, string | null> = {}
  ) => [
    name,
    ...cols.map((d) => {
      if (Object.prototype.hasOwnProperty.call(overrides, d)) return overrides[d];
      if (d < joinedOn) return null;
      return "P";
    }),
  ];

  octSheet.addRow(makeRow("Malarvizhi", octCols, "2026-10-01", { "2026-10-26": "A" }));
  octSheet.addRow(
    makeRow("Shriharini", octCols, "2026-10-01", { "2026-10-30": "HD", "2026-10-31": "A" })
  );
  octSheet.addRow(makeRow("Abinaya", octCols, "2026-10-09"));
  octSheet.addRow(makeRow("James Aadhithyan", octCols, "2026-10-14"));
  octSheet.addRow(makeRow("Keerthana k", octCols, "2026-10-15"));

  // --- Sheet 2: November 2026 (23 scheduled days + Sunday 2026-11-15 column) ---
  const novCols = [
    "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06",
    "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14",
    "2026-11-15", // Sunday weekly-off with logged attendance
    "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20",
    "2026-11-21", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26",
    "2026-11-27", "2026-11-28", "2026-11-30",
  ];
  const novSheet = wb.addWorksheet("November 2026");
  novSheet.addRow(["Employee", ...novCols]);

  novSheet.addRow(
    makeRow("Shriharini", novCols, "2026-11-01", {
      "2026-11-19": "1-1hr (p)",
      "2026-11-15": "P", // Worked on Sunday 2026-11-15 -> must not make 24/23
    })
  );
  novSheet.addRow(
    makeRow("James Aadhithyan", novCols, "2026-11-01", {
      "2026-11-05": "1- 1hr P",
      "2026-11-15": null,
    })
  );
  novSheet.addRow(makeRow("Aadhithya", novCols, "2026-11-01", { "2026-11-15": null }));
  novSheet.addRow(
    makeRow("Magesh", novCols, "2026-11-01", { "2026-11-02": "A", "2026-11-15": null })
  );
  novSheet.addRow(
    makeRow("Abinaya", novCols, "2026-11-01", { "2026-11-24": null, "2026-11-15": null })
  );
  novSheet.addRow(
    makeRow("Gayathiri", novCols, "2026-11-05", {
      "2026-11-15": null,
      "2026-11-16": "HD",
      "2026-11-20": null,
      "2026-11-21": null,
      "2026-11-23": null,
      "2026-11-24": null,
      "2026-11-25": null,
      "2026-11-26": null,
      "2026-11-27": null,
      "2026-11-28": null,
      "2026-11-30": null,
    })
  );
  novSheet.addRow(
    makeRow("Keerthana k", novCols, "2026-11-01", {
      "2026-11-02": "A",
      "2026-11-15": null,
      "2026-11-24": null,
      "2026-11-25": null,
      "2026-11-26": null,
      "2026-11-27": null,
      "2026-11-28": null,
      "2026-11-30": null,
    })
  );
  novSheet.addRow(makeRow("Akash", novCols, "2026-11-12", { "2026-11-15": null }));
  novSheet.addRow(makeRow("Sanjay", novCols, "2026-11-23", { "2026-11-15": null }));
  novSheet.addRow(makeRow("Riya", novCols, "2026-11-25", { "2026-11-15": null }));

  // --- Sheet 3: December 2026 Partial Log (Dec 1-7; Dec 6 is Sunday) ---
  const decCols = [
    "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-07",
  ];
  const decSheet = wb.addWorksheet("December 2026");
  decSheet.addRow(["Employee", ...decCols]);

  decSheet.addRow(makeRow("Shriharini", decCols, "2026-12-01"));
  decSheet.addRow(makeRow("James Aadhithyan", decCols, "2026-12-01"));
  decSheet.addRow(makeRow("Magesh", decCols, "2026-12-01"));
  decSheet.addRow(makeRow("Aadhithya", decCols, "2026-12-01"));
  decSheet.addRow(makeRow("Riya", decCols, "2026-12-01"));
  decSheet.addRow(makeRow("Akash", decCols, "2026-12-01", { "2026-12-07": "HD" }));
  decSheet.addRow(makeRow("Sanjay", decCols, "2026-12-01", { "2026-12-05": "A" }));

  return wb;
}

/**
 * Extracts PayrollAttendanceDayInput[] for a named employee row from an ExcelJS worksheet,
 * omitting null/missing cells so the Phase 2 reconciler flags them as MISSING_ATTENDANCE.
 */
export function extractEmployeeAttendanceFromSheet(
  sheet: ExcelJS.Worksheet,
  employeeName: string
): PayrollAttendanceDayInput[] {
  const headerRow = sheet.getRow(1);
  const dateCols: Array<{ colIdx: number; date: string }> = [];
  headerRow.eachCell((cell, colNumber) => {
    if (colNumber === 1) return;
    const val = String(cell.value || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
      dateCols.push({ colIdx: colNumber, date: val });
    }
  });

  const rows: PayrollAttendanceDayInput[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const rowName = String(row.getCell(1).value || "").trim();
    if (rowName.toLowerCase() !== employeeName.toLowerCase()) return;

    for (const { colIdx, date } of dateCols) {
      const parsed = parseAttendanceCellStatus(row.getCell(colIdx).value);
      if (parsed.status === "missing") continue; // Missing cell left unrecorded for Phase 2 check
      rows.push({
        id: `${employeeName.toLowerCase().replace(/\s+/g, "-")}:${date}`,
        work_date: date,
        status: parsed.status,
        total_minutes: parsed.totalMinutes,
      });
    }
  });

  return rows;
}
