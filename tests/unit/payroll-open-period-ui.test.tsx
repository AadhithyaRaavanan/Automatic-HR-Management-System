import * as React from "react";
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
}));

import { PayrollRunsTab } from "@/features/payroll/components/payroll-runs-tab";
import { calculateEmployeePayroll, resolvePayrollMonthCalendar } from "@/features/payroll/engine";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";

describe("PayrollRunsTab open-period preview UI", () => {
  it("renders 'Preview — Month not closed' badge and banner when viewing an in-progress month", () => {
    const employee: DirectoryPayrollEmployee = {
      employeeId: "emp-open-ui",
      fullName: "Aadhithya Raavanan",
      email: "aadhithya@zenxea.com",
      department: "Engineering",
      designation: "Engineer",
      joinedOn: "2026-01-01",
      status: "active",
      profile: {
        id: "prof-1",
        monthlySalary: 35000,
        paymentMethod: "upi",
        netBankingRail: "IMPS",
        upiId: "aa***@okicici",
        upiIdMasked: "aa***@okicici",
        bankName: "",
        accountHolder: "Aadhithya Raavanan",
        maskedAccount: "",
        ifsc: "",
        payoutLinkEmail: "",
        payoutLinkPhone: "",
        payoutLinkContactMasked: "",
        updatedAt: "2026-12-08",
      },
    };

    const decCal = resolvePayrollMonthCalendar({
      monthKey: "2026-12",
      employee: { id: "emp-open-ui", full_name: "Aadhithya Raavanan", joined_on: "2026-01-01" },
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const liveCalc = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: { id: "emp-open-ui", full_name: "Aadhithya Raavanan", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-1", employee_id: "emp-open-ui", monthly_salary: 35000 },
      attendanceDays: decCal.scheduledWorkingDates
        .filter((d) => d <= "2026-12-08")
        .map((d, idx) => ({ id: `att-${idx}`, work_date: d, status: "present", total_minutes: 480 })),
      leaveRequests: [],
      leaveBalances: [
        { id: "b1", leave_type_code: "CL", allocated: 6, used: 0 },
        { id: "b2", leave_type_code: "SL", allocated: 6, used: 0 },
        { id: "b3", leave_type_code: "EL", allocated: 12, used: 0 },
      ],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    const html = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-12",
        initialLiveCalculation: liveCalc,
        initialRun: {
          id: "run-dec-draft",
          organization_id: "org-1",
          employee_id: "emp-open-ui",
          payroll_month: "2026-12",
          run_version: 1,
          status: "DRAFT",
          policy_version: liveCalc.policyVersion,
          input_fingerprint: "fp-dec",
          calculation_breakdown: liveCalc,
          source_snapshot: {},
          exceptions: [],
          has_blocking_exceptions: false,
          actual_worked_days: liveCalc.actualWorkedDays,
          paid_leave_days: liveCalc.paidLeaveDays,
          unpaid_days: liveCalc.unpaidDays,
          payable_working_days: liveCalc.payableWorkingDays,
          gross_pay: liveCalc.grossPay,
          total_deductions: liveCalc.totalDeductions,
          net_pay: liveCalc.netPay,
          payment_method: "upi",
          masked_payment_destination: "aa***@okicici",
          payout_idempotency_key: null,
          payout_reference: null,
          approved_by: null,
          approved_at: null,
          paid_at: null,
          supersedes_run_id: null,
          revision_reason: null,
          created_by: "admin-1",
        },
      })
    );

    expect(html).toContain(">Period Calculation<");
    expect(html).not.toContain("Period Calculation — Aadhithya Raavanan");
    expect(html).toContain("Preview · Ready");
    expect(html).toContain("Provisional preview, approval locked until the month closes (as of 08 Dec 2026)");
    expect(html).not.toContain("Base ");
    expect(html).toContain("Earned so far (");
    expect(html).toContain("Projected ₹35,000");
    expect(html).not.toContain(">Calculate Draft<");
    expect(html).toContain(">Recalculate<");
    expect(html).toContain("disabled");
  });

  it("omits 'Preview — Month not closed' and enables Approve for a clean closed past period (Nov 2026 on 2026-12-08)", () => {
    const employee: DirectoryPayrollEmployee = {
      employeeId: "emp-closed-ui",
      fullName: "Aadhithya Raavanan",
      email: "aadhithya@zenxea.com",
      department: "Engineering",
      designation: "Engineer",
      joinedOn: "2026-01-01",
      status: "active",
      profile: {
        id: "prof-1",
        monthlySalary: 35000,
        paymentMethod: "upi",
        netBankingRail: "IMPS",
        upiId: "aa***@okicici",
        upiIdMasked: "aa***@okicici",
        bankName: "",
        accountHolder: "Aadhithya Raavanan",
        maskedAccount: "",
        ifsc: "",
        payoutLinkEmail: "",
        payoutLinkPhone: "",
        payoutLinkContactMasked: "",
        updatedAt: "2026-12-08",
      },
    };

    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-closed-ui", full_name: "Aadhithya Raavanan", joined_on: "2026-01-01" },
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const liveCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-closed-ui", full_name: "Aadhithya Raavanan", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-1", employee_id: "emp-closed-ui", monthly_salary: 35000 },
      attendanceDays: novCal.scheduledWorkingDates.map((d, idx) => ({
        id: `att-${idx}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [
        { id: "b1", leave_type_code: "CL", allocated: 6, used: 0 },
        { id: "b2", leave_type_code: "SL", allocated: 6, used: 0 },
        { id: "b3", leave_type_code: "EL", allocated: 12, used: 0 },
      ],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    const html = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: liveCalc,
        initialRun: {
          id: "run-nov-draft",
          organization_id: "org-1",
          employee_id: "emp-closed-ui",
          payroll_month: "2026-11",
          run_version: 1,
          status: "DRAFT",
          policy_version: liveCalc.policyVersion,
          input_fingerprint: "fp-nov",
          calculation_breakdown: liveCalc,
          source_snapshot: {},
          exceptions: [],
          has_blocking_exceptions: false,
          actual_worked_days: liveCalc.actualWorkedDays,
          paid_leave_days: liveCalc.paidLeaveDays,
          unpaid_days: liveCalc.unpaidDays,
          payable_working_days: liveCalc.payableWorkingDays,
          gross_pay: liveCalc.grossPay,
          total_deductions: liveCalc.totalDeductions,
          net_pay: liveCalc.netPay,
          payment_method: "upi",
          masked_payment_destination: "aa***@okicici",
          payout_idempotency_key: null,
          payout_reference: null,
          approved_by: null,
          approved_at: null,
          paid_at: null,
          supersedes_run_id: null,
          revision_reason: null,
          created_by: "admin-1",
        },
      })
    );

    expect(html).not.toContain("Preview ·");
    expect(html).not.toContain("Provisional preview, approval locked until the month closes");
    expect(html).toContain("Draft · Ready");
    expect(html).toContain(">Approve &amp; Publish<");
    expect(html).not.toContain("Approval is locked while month is open");
  });

  it("hides 'Payslip Published' and 'Payment Method: NetBanking' on Blocked/Unpublished runs and shows them only when published", () => {
    const employee: DirectoryPayrollEmployee = {
      employeeId: "emp-email-preview",
      fullName: "Aadhithya Raavanan",
      email: "aadhithya@zenxea.com",
      department: "Engineering",
      designation: "Engineer",
      joinedOn: "2026-01-01",
      status: "active",
      profile: {
        id: "prof-1",
        monthlySalary: 35000,
        paymentMethod: "net_banking",
        netBankingRail: "IMPS",
        upiId: "",
        upiIdMasked: "",
        bankName: "",
        accountHolder: "Aadhithya Raavanan",
        maskedAccount: "",
        ifsc: "",
        payoutLinkEmail: "",
        payoutLinkPhone: "",
        payoutLinkContactMasked: "",
        updatedAt: "2026-12-08",
      },
    };

    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-email-preview", full_name: "Aadhithya Raavanan", joined_on: "2026-01-01" },
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const liveCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-email-preview", full_name: "Aadhithya Raavanan", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-1", employee_id: "emp-email-preview", monthly_salary: 35000 },
      attendanceDays: novCal.scheduledWorkingDates.map((d, idx) => ({
        id: `att-${idx}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [
        { id: "b1", leave_type_code: "CL", allocated: 6, used: 0 },
        { id: "b2", leave_type_code: "SL", allocated: 6, used: 0 },
        { id: "b3", leave_type_code: "EL", allocated: 12, used: 0 },
      ],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    // Blocked / Unpublished (NEEDS_REVIEW)
    const blockedHtml = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: liveCalc,
        initialRun: {
          id: "run-blocked",
          organization_id: "org-1",
          employee_id: "emp-email-preview",
          payroll_month: "2026-11",
          run_version: 1,
          status: "NEEDS_REVIEW",
          policy_version: liveCalc.policyVersion,
          input_fingerprint: "fp-nov",
          calculation_breakdown: liveCalc,
          source_snapshot: {},
          exceptions: [],
          has_blocking_exceptions: true,
          actual_worked_days: liveCalc.actualWorkedDays,
          paid_leave_days: liveCalc.paidLeaveDays,
          unpaid_days: liveCalc.unpaidDays,
          payable_working_days: liveCalc.payableWorkingDays,
          gross_pay: liveCalc.grossPay,
          total_deductions: liveCalc.totalDeductions,
          net_pay: liveCalc.netPay,
          payment_method: "net_banking",
          masked_payment_destination: "Bank on file",
          payout_idempotency_key: null,
          payout_reference: null,
          approved_by: null,
          approved_at: null,
          paid_at: null,
          supersedes_run_id: null,
          revision_reason: null,
          created_by: "admin-1",
        },
      })
    );
    expect(blockedHtml).toContain("No email notification will be sent until published.");
    expect(blockedHtml).not.toContain("Payslip Published");
    expect(blockedHtml).not.toContain("Payment Method: NetBanking");
    expect(blockedHtml).not.toContain(">Notifications<");

    // Published (PAYOUT_PENDING)
    const publishedHtml = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: liveCalc,
        initialRun: {
          id: "run-published",
          organization_id: "org-1",
          employee_id: "emp-email-preview",
          payroll_month: "2026-11",
          run_version: 1,
          status: "PAYOUT_PENDING",
          policy_version: liveCalc.policyVersion,
          input_fingerprint: "fp-nov",
          calculation_breakdown: liveCalc,
          source_snapshot: {},
          exceptions: [],
          has_blocking_exceptions: false,
          actual_worked_days: liveCalc.actualWorkedDays,
          paid_leave_days: liveCalc.paidLeaveDays,
          unpaid_days: liveCalc.unpaidDays,
          payable_working_days: liveCalc.payableWorkingDays,
          gross_pay: liveCalc.grossPay,
          total_deductions: liveCalc.totalDeductions,
          net_pay: liveCalc.netPay,
          payment_method: "net_banking",
          masked_payment_destination: "Bank on file",
          payout_idempotency_key: "idem-1",
          payout_reference: null,
          approved_by: "admin-1",
          approved_at: "2026-12-01T10:00:00Z",
          paid_at: null,
          supersedes_run_id: null,
          revision_reason: null,
          created_by: "admin-1",
        },
      })
    );
    expect(publishedHtml).toContain(">Notifications<");
    expect(publishedHtml).toContain("Payslip published for November 2026.");
    expect(publishedHtml).not.toContain("Payment Method: NetBanking");
  });

  it("separates Unresolved (missing) days from confirmed Unpaid (LOP) days and displays Eligible Days for full-month and mid-month join", () => {
    const baseEmp: DirectoryPayrollEmployee = {
      employeeId: "emp-days",
      fullName: "Aadhithya Raavanan",
      email: "aadhithya@zenxea.com",
      department: "Engineering",
      designation: "Engineer",
      joinedOn: "2026-01-01",
      status: "active",
      profile: {
        id: "prof-1",
        monthlySalary: 35000,
        paymentMethod: "upi",
        netBankingRail: "IMPS",
        upiId: "aa***@okicici",
        upiIdMasked: "aa***@okicici",
        bankName: "",
        accountHolder: "Aadhithya Raavanan",
        maskedAccount: "",
        ifsc: "",
        payoutLinkEmail: "",
        payoutLinkPhone: "",
        payoutLinkContactMasked: "",
        updatedAt: "2026-12-08",
      },
    };

    // Full month (Dec 2026 as of 2026-12-08): 4 present, 2 missing (unresolved), 0 confirmed absent
    const decCal = resolvePayrollMonthCalendar({
      monthKey: "2026-12",
      employee: { id: "emp-days", full_name: "Aadhithya Raavanan", joined_on: "2026-01-01" },
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const elapsedWorking = decCal.scheduledWorkingDates.filter((d) => d <= "2026-12-08");
    const presentDays = elapsedWorking.slice(0, 4).map((d, idx) => ({
      id: `p-${idx}`,
      work_date: d,
      status: "present",
      total_minutes: 480,
    }));
    const missingCount = elapsedWorking.length - 4;

    const unresolvedCalc = calculateEmployeePayroll({
      monthKey: "2026-12",
      employee: { id: "emp-days", full_name: "Aadhithya Raavanan", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-1", employee_id: "emp-days", monthly_salary: 35000 },
      attendanceDays: presentDays,
      leaveRequests: [],
      leaveBalances: [
        { id: "b1", leave_type_code: "CL", allocated: 6, used: 0 },
        { id: "b2", leave_type_code: "SL", allocated: 6, used: 0 },
        { id: "b3", leave_type_code: "EL", allocated: 12, used: 0 },
      ],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    expect(unresolvedCalc.unresolvedDays).toBe(missingCount);
    expect(unresolvedCalc.unpaidDays).toBe(0);
    expect(unresolvedCalc.lopAmount).toBe(
      Math.round((35000 / decCal.scheduledWorkingDays) * missingCount)
    );

    const fullHtml = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee: baseEmp,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-12",
        initialLiveCalculation: unresolvedCalc,
      })
    );
    expect(fullHtml).toContain("Eligible Days");
    expect(fullHtml).toContain(`${decCal.eligibleWorkingDays}d`);
    expect(fullHtml).toContain("Unresolved");
    expect(fullHtml).toContain("Unpaid LOP");
    expect(fullHtml).toContain(`Unresolved: ${missingCount}d`);
    expect(fullHtml).toContain("-₹3,889 LOP");

    // Mid-month join (Nov 2026, joined 2026-11-16)
    const midJoinEmp = { ...baseEmp, joinedOn: "2026-11-16" };
    const novMidCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-days", full_name: "Aadhithya Raavanan", joined_on: "2026-11-16" },
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const midJoinCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-days", full_name: "Aadhithya Raavanan", joined_on: "2026-11-16" },
      salaryProfile: { id: "prof-1", employee_id: "emp-days", monthly_salary: 35000 },
      attendanceDays: novMidCal.eligibleWorkingDates.map((d, idx) => ({
        id: `mj-${idx}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      leaveRequests: [],
      leaveBalances: [
        { id: "b1", leave_type_code: "CL", allocated: 6, used: 0 },
        { id: "b2", leave_type_code: "SL", allocated: 6, used: 0 },
        { id: "b3", leave_type_code: "EL", allocated: 12, used: 0 },
      ],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    const midJoinHtml = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee: midJoinEmp,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: midJoinCalc,
      })
    );
    expect(midJoinHtml).toContain("Mid-month join:");
    expect(midJoinHtml).toContain("2026-11-16");
    expect(midJoinHtml).toContain(`Eligible Days: ${novMidCal.eligibleWorkingDays}d`);
  });

  it("5. Shows daily salary rate and 24d divisor to admin/HR users, and hides them from non-admin employee views", () => {
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-role", full_name: "Role Test", joined_on: "2026-01-01" },
      holidays: [],
    });
    const calc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-role", full_name: "Role Test", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-role", employee_id: "emp-role", monthly_salary: 15000 },
      attendanceDays: novCal.scheduledWorkingDates.map((d, i) => ({
        id: `r-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      regularizations: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
    });

    const empProps = {
      employee: {
        employeeId: "emp-role",
        fullName: "Role Test",
        email: "role@example.com",
        department: "Engineering",
        designation: "Engineer",
        joinedOn: "2026-01-01",
        profile: { monthlySalary: 15000, updatedAt: "2026-11-01", paymentMethod: "upi" },
      } as any,
      organizationId: "org-1",
      currentUserId: "emp-role",
      initialMonthKey: "2026-11",
      initialLiveCalculation: calc,
    };

    const adminHtml = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, { ...empProps, userRole: "admin" })
    );
    expect(adminHtml).toContain("/day");
    expect(adminHtml).toContain("25d sched divisor");

    const employeeHtml = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, { ...empProps, userRole: "employee" })
    );
    expect(employeeHtml).not.toContain("/day");
    expect(employeeHtml).not.toContain("25d sched divisor");
    expect(employeeHtml).toContain("15,000");
  });

  it("6. Hides Mid-month join banner when joining on first working day (2026-11-02 -> 25d/25d) and excludes attendance holiday rows from Unpaid LOP", () => {
    const firstWorkDayEmp: DirectoryPayrollEmployee = {
      employeeId: "emp-james",
      fullName: "James Aathithyan",
      email: "james@zenxea.com",
      department: "Engineering",
      designation: "Engineer",
      joinedOn: "2026-11-02", // Nov 1 is Sunday, so Nov 2 is first working day -> 25/25 eligible days
      status: "active",
      profile: {
        id: "prof-james",
        monthlySalary: 25000,
        updatedAt: "2026-11-01",
        paymentMethod: "upi",
      },
    };
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-james", full_name: "James Aathithyan", joined_on: "2026-11-02" },
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const calc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-james", full_name: "James Aathithyan", joined_on: "2026-11-02" },
      salaryProfile: { id: "prof-james", employee_id: "emp-james", monthly_salary: 25000 },
      attendanceDays: novCal.scheduledWorkingDates.map((d, i) => ({
        id: `j-${i}`,
        work_date: d,
        status: d === "2026-11-07" || d === "2026-11-09" ? "holiday" : "present",
        total_minutes: d === "2026-11-07" || d === "2026-11-09" ? 0 : 480,
      })),
      regularizations: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    expect(calc.unpaidDays).toBe(0);
    expect(calc.calendar.holidayDates).toEqual(["2026-11-07", "2026-11-09"]);
    expect(calc.calendar.eligibleWorkingDays).toBe(calc.calendar.scheduledWorkingDays);

    const html = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee: firstWorkDayEmp,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: calc,
      })
    );
    expect(html).not.toContain("Mid-month join:");
    expect(html).toContain("Expand Table");
  });

  it("7. Does not leak stale DRAFT snapshot salary (e.g. ₹12,000/mo) into Period Calculation header or Salary tile when profile.monthlySalary is 0", () => {
    const noProfileEmp: DirectoryPayrollEmployee = {
      employeeId: "emp-no-prof",
      fullName: "No Profile Emp",
      email: "noprof@zenxea.com",
      department: "Engineering",
      designation: "Engineer",
      joinedOn: "2026-01-01",
      status: "active",
      profile: {
        id: null,
        monthlySalary: 0,
        updatedAt: "Not configured",
        paymentMethod: "upi",
      },
    };
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-no-prof", full_name: "No Profile Emp", joined_on: "2026-01-01" },
      holidays: [],
      asOfDate: "2026-12-08",
    });
    const staleDraftCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-no-prof", full_name: "No Profile Emp", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-stale", employee_id: "emp-no-prof", monthly_salary: 12000 },
      attendanceDays: novCal.scheduledWorkingDates.map((d, i) => ({
        id: `np-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      regularizations: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    const html = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee: noProfileEmp,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: staleDraftCalc,
        initialRun: {
          id: "run-draft-stale",
          organization_id: "org-1",
          employee_id: "emp-no-prof",
          payroll_month: "2026-11",
          run_version: 1,
          status: "DRAFT",
          policy_version: staleDraftCalc.policyVersion,
          input_fingerprint: "fp-stale",
          calculation_breakdown: staleDraftCalc,
          source_snapshot: {},
          exceptions: [],
          has_blocking_exceptions: true,
          actual_worked_days: staleDraftCalc.actualWorkedDays,
          paid_leave_days: 0,
          unpaid_days: 0,
          payable_working_days: staleDraftCalc.payableWorkingDays,
          gross_pay: 0,
          total_deductions: 0,
          net_pay: 0,
          payment_method: "upi",
          masked_payment_destination: null,
          payout_idempotency_key: null,
          payout_reference: null,
          approved_by: null,
          approved_at: null,
          paid_at: null,
          supersedes_run_id: null,
          revision_reason: null,
          created_by: "admin-1",
        },
      })
    );

    expect(html).toContain("Not set");
    expect(html).toContain("Draft · Blocked");
    expect(html).not.toContain("12,000");
  });

  it("8. Blocks Period Calculation when KPI Tasks Test Employee has no active salary profile (never falls back to ₹15,000/mo)", () => {
    const kpiNoSalaryEmp: DirectoryPayrollEmployee = {
      employeeId: "emp-kpi-no-sal",
      fullName: "KPI Tasks Test Employee",
      email: "kpi.employee@zenxea.com",
      department: "Operations",
      designation: "Operations Specialist",
      joinedOn: "2026-01-01",
      status: "active",
      profile: {
        id: null,
        monthlySalary: 0,
        updatedAt: "Not configured",
        paymentMethod: "upi",
      },
    };
    const novCal = resolvePayrollMonthCalendar({
      monthKey: "2026-11",
      employee: { id: "emp-kpi-no-sal", full_name: "KPI Tasks Test Employee", joined_on: "2026-01-01" },
      holidays: [],
      asOfDate: "2026-12-08",
    });

    const missingCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-kpi-no-sal", full_name: "KPI Tasks Test Employee", joined_on: "2026-01-01" },
      salaryProfile: null,
      attendanceDays: novCal.scheduledWorkingDates.map((d, i) => ({
        id: `k-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      regularizations: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    expect(missingCalc.monthlySalary).toBe(0);
    expect(missingCalc.netPay).toBe(0);
    expect(missingCalc.hasBlockingExceptions).toBe(true);
    expect(missingCalc.exceptions.some((e) => e.code === "MISSING_SALARY_PROFILE")).toBe(true);

    const missingHtml = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee: kpiNoSalaryEmp,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: missingCalc,
      })
    );
    expect(missingHtml).toContain("Not set");
    expect(missingHtml).toContain("Draft · Blocked");
    expect(missingHtml).toContain("1 issue:");
    expect(missingHtml).toContain("missing salary profile");
    expect(missingHtml).toContain(">Fix<");

    // Even if a stale 15000 draft calculation were passed, PayrollRunsTab keeps it blocked at ₹0 / Not set
    const stale15kCalc = calculateEmployeePayroll({
      monthKey: "2026-11",
      employee: { id: "emp-kpi-no-sal", full_name: "KPI Tasks Test Employee", joined_on: "2026-01-01" },
      salaryProfile: { id: "prof-stale-15k", employee_id: "emp-kpi-no-sal", monthly_salary: 15000 },
      attendanceDays: novCal.scheduledWorkingDates.map((d, i) => ({
        id: `k2-${i}`,
        work_date: d,
        status: "present",
        total_minutes: 480,
      })),
      regularizations: [],
      leaveRequests: [],
      leaveBalances: [],
      holidays: [],
      asOfDate: "2026-12-08",
    });

    const html = renderToStaticMarkup(
      React.createElement(PayrollRunsTab, {
        employee: kpiNoSalaryEmp,
        organizationId: "org-1",
        currentUserId: "admin-1",
        userRole: "admin",
        initialMonthKey: "2026-11",
        initialLiveCalculation: stale15kCalc,
      })
    );

    expect(html).toContain("Not set");
    expect(html).toContain("Draft · Blocked");
    expect(html).not.toContain("15,000");
  });
});
