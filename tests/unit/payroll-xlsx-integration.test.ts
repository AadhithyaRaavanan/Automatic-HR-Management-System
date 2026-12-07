import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => ({}),
  supabaseAdmin: {},
}));

import {
  calculateEmployeePayroll,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine";
import {
  computePayrollInputFingerprint,
  transitionPayrollRunStatus,
  upsertPayrollDraftSnapshot,
} from "@/features/payroll/persistence";
import {
  XLSX_EMPLOYEES,
  XLSX_HOLIDAYS,
  buildAttendanceFixtureWorkbook,
  extractEmployeeAttendanceFromSheet,
  parseAttendanceCellStatus,
  toPayrollEmployee,
  toSalaryProfile,
} from "../fixtures/attendance-xlsx-dataset";

function createLocalRunsDb() {
  const runs: any[] = [];
  const auditLogs: any[] = [];
  let seq = 1;
  const from = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    const list = table === "payroll_runs" ? runs : auditLogs;
    const chain: any = {
      select: () => chain,
      eq: (c: string, v: any) => {
        filters.push((r) => r[c] === v);
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      insert: (row: any) => {
        pendingInsert = row;
        return chain;
      },
      update: (patch: any) => {
        pendingUpdate = patch;
        return chain;
      },
      single: async () => {
        if (pendingUpdate) {
          const row = list.filter((r) => filters.every((fn) => fn(r)))[0];
          Object.assign(row, pendingUpdate);
          return { data: row, error: null };
        }
        const created = { id: `run-${seq++}`, ...pendingInsert };
        list.push(created);
        return { data: created, error: null };
      },
      maybeSingle: async () => ({
        data: list.filter((r) => filters.every((fn) => fn(r)))[0] || null,
        error: null,
      }),
      then: (resolve: any) => {
        if (pendingInsert) {
          const created = { id: `run-${seq++}`, ...pendingInsert };
          list.push(created);
          return resolve({ data: created, error: null });
        }
        return resolve({ data: list.filter((r) => filters.every((fn) => fn(r))), error: null });
      },
    };
    return chain;
  };
  return { db: { from }, runs, auditLogs };
}

describe("Attendance.xlsx Payroll Integration Suite (Oct, Nov, Dec 1-7 2026)", () => {
  const wb = buildAttendanceFixtureWorkbook();

  it("1. October 2026: excludes leaked 2026-11-02 column and verifies full-month & mid-month joiners", () => {
    const octSheet = wb.getWorksheet("October 2026")!;
    const holidays = XLSX_HOLIDAYS["2026-10"];

    // Calendar checks: 31 days, 4 Sundays (4,11,18,25), 4 holidays (2,19,20,27) => 8 off, 23 scheduled
    const baseCal = resolvePayrollMonthCalendar({
      monthKey: "2026-10",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.malarvizhi),
      holidays,
    });
    expect(baseCal.calendarDays).toBe(31);
    expect(baseCal.sundayDates).toEqual(["2026-10-04", "2026-10-11", "2026-10-18", "2026-10-25"]);
    expect(baseCal.holidayDates).toEqual(["2026-10-02", "2026-10-19", "2026-10-20", "2026-10-27"]);
    expect(baseCal.uniquePaidNonWorkingDates).toHaveLength(8);
    expect(baseCal.scheduledWorkingDays).toBe(23);

    // Leaked 2026-11-02 column exists in raw sheet extraction, must be excluded from Oct calc
    const malarRaw = extractEmployeeAttendanceFromSheet(octSheet, "Malarvizhi");
    expect(malarRaw.some((d) => d.work_date === "2026-11-02")).toBe(true);

    const malarRes = calculateEmployeePayroll({
      monthKey: "2026-10",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.malarvizhi),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.malarvizhi),
      attendanceDays: malarRaw,
      leaveRequests: [],
      leaveBalances: [],
      holidays,
      policy: { divisorMode: "scheduled_working_days" },
    });
    expect(malarRes.actualWorkedDays).toBe(22);
    expect(malarRes.unpaidDays).toBe(1);
    expect(malarRes.payableWorkingDays).toBe(22);
    expect(malarRes.dailyReconciliations.some((d) => d.date === "2026-11-02")).toBe(false);

    const shriRes = calculateEmployeePayroll({
      monthKey: "2026-10",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.shriharini),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.shriharini),
      attendanceDays: extractEmployeeAttendanceFromSheet(octSheet, "Shriharini"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
      policy: { divisorMode: "scheduled_working_days" },
    });
    expect(shriRes.actualWorkedDays).toBe(21.5);
    expect(shriRes.unpaidDays).toBe(1.5);
    expect(shriRes.payableWorkingDays).toBe(21.5);

    // Mid-month joiners
    const abinayaRes = calculateEmployeePayroll({
      monthKey: "2026-10",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.abinaya),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.abinaya),
      attendanceDays: extractEmployeeAttendanceFromSheet(octSheet, "Abinaya"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    });
    expect(abinayaRes.calendar.eligibleWorkingDays).toBe(17);
    expect(abinayaRes.actualWorkedDays).toBe(17);
    expect(abinayaRes.unpaidDays).toBe(0);

    const jamesRes = calculateEmployeePayroll({
      monthKey: "2026-10",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.james),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.james),
      attendanceDays: extractEmployeeAttendanceFromSheet(octSheet, "James Aadhithyan"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    });
    expect(jamesRes.calendar.eligibleWorkingDays).toBe(13);
    expect(jamesRes.actualWorkedDays).toBe(13);
    expect(jamesRes.unpaidDays).toBe(0);

    const keerthanaRes = calculateEmployeePayroll({
      monthKey: "2026-10",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.keerthana),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.keerthana),
      attendanceDays: extractEmployeeAttendanceFromSheet(octSheet, "Keerthana k"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    });
    expect(keerthanaRes.calendar.eligibleWorkingDays).toBe(12);
    expect(keerthanaRes.actualWorkedDays).toBe(12);
    expect(keerthanaRes.unpaidDays).toBe(0);
  });

  it("2. November 2026: union Sunday+holiday, special cells, Sunday 2026-11-15 handling, Abinaya NEEDS_REVIEW & mid-month windows", async () => {
    const novSheet = wb.getWorksheet("November 2026")!;
    const holidays = XLSX_HOLIDAYS["2026-11"];

    // Verify special cell parser
    expect(parseAttendanceCellStatus("1-1hr (p)").status).toBe("present");
    expect(parseAttendanceCellStatus("1- 1hr P").status).toBe("present");
    expect(parseAttendanceCellStatus(null).status).toBe("missing");

    // 30 calendar days, 5 Sundays (1,8,15,22,29), 3 holidays (7 Sat, 8 Sun, 9 Mon) -> 7 unique paid off, 23 scheduled
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.aadhithya),
      holidays,
    });
    expect(novCal.calendarDays).toBe(30);
    expect(novCal.sundayDates).toEqual(["2026-11-01", "2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"]);
    expect(novCal.uniquePaidNonWorkingDates).toHaveLength(7);
    expect(novCal.scheduledWorkingDays).toBe(23);

    // Shriharini: includes '1-1hr (p)' on Nov 19 AND attendance logged on Sunday 2026-11-15 -> 23.0/23.0 (NOT 24/23)
    const shriRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.shriharini, { joined_on: "2026-01-01" }),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.shriharini),
      attendanceDays: extractEmployeeAttendanceFromSheet(novSheet, "Shriharini"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
      policy: { divisorMode: "scheduled_working_days" },
    });
    expect(shriRes.actualWorkedDays).toBe(23);
    expect(shriRes.payableWorkingDays).toBe(23);
    expect(shriRes.weeklyOffWorkedDays).toBe(1);
    expect(shriRes.netPay).toBe(20000);
    const sunNov15 = shriRes.dailyReconciliations.find((d) => d.date === "2026-11-15")!;
    expect(sunNov15.attendanceStatus).toBe("weekly_off_worked");
    expect(sunNov15.isScheduledWorkingDay).toBe(false);

    // James Aadhithyan ('1- 1hr P' on Nov 5) & Aadhithya -> 23.0/23.0 (100% base pay)
    const jamesRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.james, { joined_on: "2026-01-01" }),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.james),
      attendanceDays: extractEmployeeAttendanceFromSheet(novSheet, "James Aadhithyan"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
      policy: { divisorMode: "scheduled_working_days" },
    });
    expect(jamesRes.payableWorkingDays).toBe(23);
    expect(jamesRes.netPay).toBe(22000);

    const aadhithyaRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.aadhithya),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.aadhithya),
      attendanceDays: extractEmployeeAttendanceFromSheet(novSheet, "Aadhithya"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
      policy: { divisorMode: "scheduled_working_days" },
    });
    expect(aadhithyaRes.payableWorkingDays).toBe(23);
    expect(aadhithyaRes.netPay).toBe(30000);

    // Magesh: absent Nov 2 -> 22.0/23.0 payable (1.0 unpaid)
    const mageshRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.magesh),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.magesh),
      attendanceDays: extractEmployeeAttendanceFromSheet(novSheet, "Magesh"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
      policy: { divisorMode: "scheduled_working_days" },
    });
    expect(mageshRes.payableWorkingDays).toBe(22);
    expect(mageshRes.unpaidDays).toBe(1);

    // Abinaya: missing/null cell on 2026-11-24 -> NEEDS_REVIEW + blocks Approve until resolved
    const abinayaInput = {
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.abinaya),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.abinaya),
      attendanceDays: extractEmployeeAttendanceFromSheet(novSheet, "Abinaya"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    };
    const abinayaCalc = calculateEmployeePayroll(abinayaInput);
    expect(abinayaCalc.hasBlockingExceptions).toBe(true);
    expect(
      abinayaCalc.exceptions.some(
        (e) => e.code === "MISSING_ATTENDANCE" && e.date === "2026-11-24"
      )
    ).toBe(true);

    const { db } = createLocalRunsDb();
    const draftRes = await upsertPayrollDraftSnapshot({
      db,
      organizationId: "org-1",
      actorId: "admin-1",
      calculation: abinayaCalc,
      inputFingerprint: computePayrollInputFingerprint(abinayaInput),
    });
    expect(draftRes.ok).toBe(true);
    if (!draftRes.ok) return;
    expect(draftRes.data.status).toBe("NEEDS_REVIEW");

    const blockedApprove = await transitionPayrollRunStatus({
      db,
      organizationId: "org-1",
      runId: draftRes.data.id,
      actorId: "admin-1",
      toStatus: "APPROVED",
    });
    expect(blockedApprove.ok).toBe(false);
    if (!blockedApprove.ok) expect(blockedApprove.code).toBe("BLOCKING_EXCEPTIONS");

    // Mid-month active windows in Nov 2026
    const gayathiriRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.gayathiri),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.gayathiri),
      attendanceDays: extractEmployeeAttendanceFromSheet(novSheet, "Gayathiri"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    });
    expect(gayathiriRes.calendar.eligibleWorkingDays).toBe(11);
    expect(gayathiriRes.actualWorkedDays).toBe(10.5);
    expect(gayathiriRes.unpaidDays).toBe(0.5);

    const keerthanaNovRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.keerthana, {
        joined_on: "2026-10-15",
        exit_date: "2026-11-23",
      }),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.keerthana),
      attendanceDays: extractEmployeeAttendanceFromSheet(novSheet, "Keerthana k"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    });
    expect(keerthanaNovRes.calendar.eligibleWorkingDays).toBe(17);
    expect(keerthanaNovRes.actualWorkedDays).toBe(16);
    expect(keerthanaNovRes.unpaidDays).toBe(1);

    const akashRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.akash),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.akash),
      attendanceDays: extractEmployeeAttendanceFromSheet(novSheet, "Akash"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    });
    expect(akashRes.calendar.eligibleWorkingDays).toBe(16);
    expect(akashRes.actualWorkedDays).toBe(16);

    const sanjayRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.sanjay),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.sanjay),
      attendanceDays: extractEmployeeAttendanceFromSheet(novSheet, "Sanjay"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    });
    expect(sanjayRes.calendar.eligibleWorkingDays).toBe(7);
    expect(sanjayRes.actualWorkedDays).toBe(7);

    const riyaRes = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.riya),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.riya),
      attendanceDays: extractEmployeeAttendanceFromSheet(novSheet, "Riya"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    });
    expect(riyaRes.calendar.eligibleWorkingDays).toBe(5);
    expect(riyaRes.actualWorkedDays).toBe(5);
  });

  it("3. December 2026 Partial Log (Dec 1-7; Dec 6 Sunday): verifies 6 scheduled days and exact worked/unpaid figures", () => {
    const decSheet = wb.getWorksheet("December 2026")!;
    const holidays = XLSX_HOLIDAYS["2026-12"];

    const fullDecNames: Array<[string, keyof typeof XLSX_EMPLOYEES]> = [
      ["Shriharini", "shriharini"],
      ["James Aadhithyan", "james"],
      ["Magesh", "magesh"],
      ["Aadhithya", "aadhithya"],
      ["Riya", "riya"],
    ];

    for (const [sheetName, key] of fullDecNames) {
      const res = calculateEmployeePayroll({
        monthKey: "2026-12",
        employee: toPayrollEmployee(XLSX_EMPLOYEES[key], {
          joined_on: "2026-12-01",
          exit_date: "2026-12-07",
        }),
        salaryProfile: toSalaryProfile(XLSX_EMPLOYEES[key]),
        attendanceDays: extractEmployeeAttendanceFromSheet(decSheet, sheetName),
        leaveRequests: [],
        leaveBalances: [],
        holidays,
      });
      expect(res.calendar.eligibleWorkingDays).toBe(6);
      expect(res.actualWorkedDays).toBe(6);
      expect(res.unpaidDays).toBe(0);
    }

    const akashDec = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.akash, {
        joined_on: "2026-12-01",
        exit_date: "2026-12-07",
      }),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.akash),
      attendanceDays: extractEmployeeAttendanceFromSheet(decSheet, "Akash"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    });
    expect(akashDec.calendar.eligibleWorkingDays).toBe(6);
    expect(akashDec.actualWorkedDays).toBe(5.5);
    expect(akashDec.unpaidDays).toBe(0.5);

    const sanjayDec = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: toPayrollEmployee(XLSX_EMPLOYEES.sanjay, {
        joined_on: "2026-12-01",
        exit_date: "2026-12-07",
      }),
      salaryProfile: toSalaryProfile(XLSX_EMPLOYEES.sanjay),
      attendanceDays: extractEmployeeAttendanceFromSheet(decSheet, "Sanjay"),
      leaveRequests: [],
      leaveBalances: [],
      holidays,
    });
    expect(sanjayDec.calendar.eligibleWorkingDays).toBe(6);
    expect(sanjayDec.actualWorkedDays).toBe(5);
    expect(sanjayDec.unpaidDays).toBe(1);
  });
});
