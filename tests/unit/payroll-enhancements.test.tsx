import * as fs from "node:fs";
import * as path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  calculateEmployeePayroll,
  resolvePayrollMonthCalendar,
} from "@/features/payroll/engine";
import { formatPayrollCalculationFormula } from "@/features/payroll/mock-data";
import { PayrollRunsTab } from "@/features/payroll/components/payroll-runs-tab";
import {
  PayProfilesTab,
  evaluateSalaryDraft,
  formatSalaryWithCommas,
} from "@/features/payroll/components/pay-profiles-tab";
import {
  parseBulkSalaryCsv,
  validateBulkSalaryEntry,
} from "@/features/payroll/bulk-salary";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";

const baseEmp: DirectoryPayrollEmployee = {
  employeeId: "emp-enh-1",
  fullName: "Aarav Mehta",
  email: "aarav@zenxea.com",
  department: "Engineering",
  designation: "Software Engineer",
  joinedOn: "2026-01-01",
  status: "active",
  profile: {
    id: "prof-enh-1",
    monthlySalary: 15000,
    paymentMethod: "net_banking",
    netBankingRail: "IMPS",
    upiId: "",
    upiIdMasked: "",
    bankName: "HDFC Bank",
    accountHolder: "Aarav Mehta",
    maskedAccount: "•••• 1234",
    ifsc: "HDFC0001234",
    updatedAt: "2026-12-01",
  },
};

describe("Payroll 5 enhancements", () => {
  it("1. Renders deterministic 'How this was calculated' formula line in Summary and handles missing salary", () => {
    expect(
      formatPayrollCalculationFormula({
        monthlySalary: 15000,
        divisorDays: 24,
        dailyRate: 625,
        payableWorkingDays: 18,
        netPay: 15000,
      })
    ).toBe("How this was calculated: ₹15,000 ÷ 24 = ₹625/day × 18 payable days = ₹15,000");

    expect(
      formatPayrollCalculationFormula({
        monthlySalary: 0,
        divisorDays: 24,
        dailyRate: 0,
        payableWorkingDays: 18,
        netPay: 0,
      })
    ).toBe("How this was calculated: No active salary configured");

    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-enh-1", full_name: "Aarav Mehta", joined_on: "2026-01-01" },
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const calc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-enh-1", full_name: "Aarav Mehta", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-enh-1", employee_id: "emp-enh-1", monthly_salary: 15000 },
      attendanceDays: novCal.scheduledWorkingDates.slice(0, 18).map((d, i) => ({
        id: `a-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    const html = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee: baseEmp,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: calc,
        initialOverviewRows: [
          {
            employeeId: "emp-enh-1",
            fullName: "Aarav Mehta",
            department: "Engineering",
            designation: "Software Engineer",
            status: "Draft",
            issueCount: 0,
            primaryIssue: "Ready",
            payableDays: 18,
            scheduledDays: 25,
            netPay: 15000,
            unresolvedDays: 0,
            unpaidDays: 0,
            needsReview: false,
          },
          {
            employeeId: "emp-enh-2",
            fullName: "James Aathithyan",
            department: "Engineering",
            designation: "Engineer",
            status: "Blocked",
            issueCount: 1,
            primaryIssue: "Missing salary profile",
            payableDays: 0,
            scheduledDays: 25,
            netPay: 0,
            unresolvedDays: 0,
            unpaidDays: 0,
            needsReview: true,
          },
        ],
      })
    );

    expect(html).toContain(
      "How this was calculated: ₹15,000 ÷ 25 = ₹600/day × 18 payable days - ₹4,200 LOP = ₹10,800"
    );
    expect(html).toContain("Month Overview — November 2026");
    expect(html).toContain("Needs review (1)");
    expect(html).toContain("James Aathithyan");
    expect(html).toContain("Missing salary profile");
  });

  it("2. Renders real Audit tab with Calculation Inputs & Provenance and Version Compare table", () => {
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-enh-1", full_name: "Aarav Mehta", joined_on: "2026-01-01" },
      holidays: [{ id: "h1", date: "2026-11-07", name: "Festival Holiday" }],
      asOfDate: "2026-12-08",
    });
    const calc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-enh-1", full_name: "Aarav Mehta", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-enh-1", employee_id: "emp-enh-1", monthly_salary: 15000 },
      attendanceDays: novCal.scheduledWorkingDates.map((d, i) => ({
        id: `a-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [],
      holidays: [{ id: "h1", date: "2026-11-07", name: "Festival Holiday" }],
      asOfDate: "2026-12-08",
    });

    const html = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee: baseEmp,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: calc,
        initialInnerTab: "audit",
        initialRevisions: [
          {
            id: "rev-2",
            run_version: 2,
            status: "DRAFT",
            net_pay: 15000,
            gross_pay: 15000,
            total_deductions: 0,
            unpaid_days: 0,
            payable_working_days: 24,
            monthly_salary: 15000,
            divisor_days: 24,
            revision_reason: "Holiday adjustment",
            payout_reference: null,
            paid_at: null,
            approved_at: null,
            approved_by: null,
            created_at: "2026-12-08T10:00:00Z",
            isPublished: false,
          },
          {
            id: "rev-1",
            run_version: 1,
            status: "PAID",
            net_pay: 13750,
            gross_pay: 13750,
            total_deductions: 0,
            unpaid_days: 2,
            payable_working_days: 22,
            monthly_salary: 15000,
            divisor_days: 24,
            revision_reason: null,
            payout_reference: "UTR123",
            paid_at: "2026-12-05T10:00:00Z",
            approved_at: "2026-12-04T10:00:00Z",
            approved_by: "admin-1",
            created_at: "2026-12-04T09:00:00Z",
            isPublished: true,
          },
        ],
      })
    );

    expect(html).toContain("Calculation Inputs &amp; Provenance");
    expect(html).toContain("2026-11-07");
    expect(html).toContain("Version Compare (v1 → v2)");
    expect(html).toContain("Holiday adjustment");
    expect(html).not.toContain("No persisted payroll run revisions for this period yet.");
  });

  it("3. Validates bulk salary entries and CSV import preview rows", () => {
    const refs = [
      {
        employeeId: "emp-1",
        fullName: "Aarav Mehta",
        email: "aarav@zenxea.com",
        monthlySalary: 0,
      },
      {
        employeeId: "emp-2",
        fullName: "Riya Kumari",
        email: "riya@zenxea.com",
        monthlySalary: 25000,
      },
    ];

    const csv = [
      "email,monthly_salary,payment_method",
      "aarav@zenxea.com,30000,net_banking",
      "riya@zenxea.com,0,upi",
      "unknown@zenxea.com,20000,upi",
      "aarav@zenxea.com,30000,cash",
    ].join("\n");

    const parsed = parseBulkSalaryCsv(csv, refs);
    expect(parsed).toHaveLength(4);
    expect(parsed[0]).toMatchObject({
      employeeId: "emp-1",
      monthlySalary: 30000,
      paymentMethod: "net_banking",
      valid: true,
    });
    expect(parsed[1].valid).toBe(false);
    expect(parsed[1].error).toContain("greater than zero");
    expect(parsed[2].valid).toBe(false);
    expect(parsed[2].error).toContain("Unknown employee email");
    expect(parsed[3].valid).toBe(false);
    expect(parsed[3].error).toContain("Unsupported payment method");

    const direct = validateBulkSalaryEntry(
      { employeeId: "emp-2", monthlySalary: 28000 },
      refs
    );
    expect(direct.valid).toBe(true);
    expect(direct.monthlySalary).toBe(28000);
  });

  it("4. Wires 2nd & 4th Saturday rule, custom divisor days, and weekly-off work rules into calendar & calculator", () => {
    const cal24Sat = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-sat", full_name: "Sat Rule", joined_on: "2026-01-01" },
      holidays: [],
      policy: { saturdayRule: "second_and_fourth_off", weeklyOffDays: [0] },
      asOfDate: "2026-12-08",
    });

    // Nov 2026 Saturdays: 7 (1st), 14 (2nd), 21 (3rd), 28 (4th)
    expect(cal24Sat.weeklyOffDates).toContain("2026-11-14");
    expect(cal24Sat.weeklyOffDates).toContain("2026-11-28");
    expect(cal24Sat.weeklyOffDates).not.toContain("2026-11-07");
    expect(cal24Sat.weeklyOffDates).not.toContain("2026-11-21");

    // Work on Sunday 2026-11-01 under all 3 weeklyOffWorkRule options (23 scheduled working days with 2nd & 4th Sat off)
    const baseInput = {
      monthKey: "2026-11",
      employee: { id: "emp-wo", full_name: "Weekly Off", joined_on: "2026-01-01" },
      salaryProfile: { id: "p-wo", employee_id: "emp-wo", monthly_salary: 24000 },
      attendanceDays: [
        ...cal24Sat.scheduledWorkingDates.map((d, i) => ({
          id: `w-${i}`,
          work_date: d,
          status: "present",
          total_minutes: 480,
        })),
        {
          id: "sun-work",
          work_date: "2026-11-01",
          status: "present",
          total_minutes: 480,
        },
      ],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-08",
    };

    const excluded = calculateEmployeePayroll({
      ...baseInput,
      policy: { saturdayRule: "second_and_fourth_off", weeklyOffWorkRule: "exclude_from_payable" },
    });
    expect(excluded.divisorDays).toBe(23);
    expect(excluded.weeklyOffWorkedDays).toBe(1);
    expect(excluded.payableWorkingDays).toBe(23);
    expect(excluded.netPay).toBe(24000);

    const extraDay = calculateEmployeePayroll({
      ...baseInput,
      policy: { saturdayRule: "second_and_fourth_off", weeklyOffWorkRule: "count_as_extra_day" },
    });
    expect(extraDay.payableWorkingDays).toBe(24);
    expect(extraDay.netPay).toBe(Math.round(24000 + 24000 / 23));

    const overtime = calculateEmployeePayroll({
      ...baseInput,
      policy: { saturdayRule: "second_and_fourth_off", weeklyOffWorkRule: "overtime_1_5x" },
    });
    expect(
      overtime.earnings.some(
        (e) => e.code === "WEEKLY_OFF_OT" && e.amount === Math.round((24000 / 23) * 1.5)
      )
    ).toBe(true);
    expect(overtime.netPay).toBe(Math.round(24000 + (24000 / 23) * 1.5));

    const customDivisor = calculateEmployeePayroll({
      ...baseInput,
      policy: { divisorMode: "24_days", customDivisorDays: 20 },
    });
    expect(customDivisor.divisorDays).toBe(20);
    expect(customDivisor.dailyRate).toBe(1200);
  });

  it("5. Removes Settings tab from /payroll while keeping backend policy logic intact", () => {
    const pagePath = path.join(process.cwd(), "src/app/payroll/page.tsx");
    const pageSource = fs.readFileSync(pagePath, "utf8");
    expect(pageSource).not.toContain("PayrollSettingsTab");
    expect(pageSource).not.toContain('handleTabChange("settings")');
    expect(pageSource).toContain("Salary &amp; Payout");
    expect(pageSource).toContain("Period Calculation &amp; Apply");
    expect(pageSource).toContain("My Payslips");

    const deletedTabPath = path.join(
      process.cwd(),
      "src/features/payroll/components/payroll-settings-tab.tsx"
    );
    expect(fs.existsSync(deletedTabPath)).toBe(false);
  });

  it("6. Renders redesigned PayProfilesTab filter strip, ±25% warning, inline validation, and sticky save bar", () => {
    const unsetEmp: DirectoryPayrollEmployee = {
      ...baseEmp,
      employeeId: "emp-enh-2",
      fullName: "James Aathithyan",
      email: "james@zenxea.com",
      profile: {
        ...baseEmp.profile,
        id: null,
        monthlySalary: 0,
        updatedAt: "Not configured",
      },
    };

    // Untouched state: sticky save bar hidden, Not set (1) shown
    const cleanHtml = renderToStaticMarkup(
      React.createElement(PayProfilesTab, {
        employee: baseEmp,
        employees: [baseEmp, unsetEmp],
        organizationId: "org-1",
        onProfileSaved: () => {},
      })
    );
    expect(cleanHtml).toContain("All (2)");
    expect(cleanHtml).toContain("Not set (1)");
    expect(cleanHtml).toContain("Edited (0)");
    expect(cleanHtml).toContain("CSV Import");
    expect(cleanHtml).not.toContain("All employees have a salary");
    expect(cleanHtml).not.toContain("Discard");
    expect(cleanHtml).toContain("15,000");

    // All salaries set: green badge renders
    const allSetHtml = renderToStaticMarkup(
      React.createElement(PayProfilesTab, {
        employee: baseEmp,
        employees: [baseEmp],
        organizationId: "org-1",
        onProfileSaved: () => {},
      })
    );
    expect(allSetHtml).toContain("All employees have a salary");

    // Edited >25%: delta chip, ±25% warning, and sticky save bar appear
    const editedHtml = renderToStaticMarkup(
      React.createElement(PayProfilesTab, {
        employee: baseEmp,
        employees: [baseEmp, unsetEmp],
        organizationId: "org-1",
        initialDrafts: {
          "emp-enh-1": "25000",
        },
        onProfileSaved: () => {},
      })
    );
    expect(editedHtml).toContain("Edited (1)");
    expect(editedHtml).toContain("₹15,000 →");
    expect(editedHtml).toContain("₹25,000");
    expect(editedHtml).toContain("+67%");
    expect(editedHtml).toContain("Change exceeds ±25% (+67%)");
    expect(editedHtml).toContain("1 unsaved change");
    expect(editedHtml).toContain("Discard");
    expect(editedHtml).toContain("Save 1 change");

    // Inline validation helper checks
    expect(evaluateSalaryDraft("", 15000).blockingError).toBe("Salary cannot be blank");
    expect(evaluateSalaryDraft("-500", 15000).blockingError).toBe("Must be greater than ₹0");
    expect(evaluateSalaryDraft("abc", 15000).blockingError).toBe("Enter a valid number");
    expect(evaluateSalaryDraft("18000", 15000)).toMatchObject({
      isEdited: true,
      parsedSalary: 18000,
      blockingError: null,
      percentWarning: null,
      deltaPercent: 20,
    });
    expect(formatSalaryWithCommas("30200")).toBe("30,200");
  });
});