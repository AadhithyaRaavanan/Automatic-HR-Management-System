import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import {
  computeLeaveBalanceBreakdown,
  deriveLeaveLedgerFromState,
  extractUnpaidLeaveUsage,
  getBalance,
  groupOperations,
  postCredit,
  postDebit,
  postReversal,
  recordLeaveLedgerEntry,
  summarizeLedgerByType,
  type LeaveLedgerRecord,
} from "@/features/leave/leave-ledger";
import { AuditableBalanceLedger } from "@/features/leave/components/auditable-balance-ledger";
import type { LeaveRequest } from "@/features/leave/types";

describe("Consolidated Leave Ledger engine & invariants", () => {
  it("handles approve 7d -> cancel -> approve 6d from 10d remaining cleanly with idempotency", () => {
    let entries: LeaveLedgerRecord[] = [];

    // Starting credit +12d CL, minus two earlier 1d CL leaves -> 10d remaining
    entries = postCredit(entries, {
      employeeId: "emp-riya",
      leaveType: "CL",
      days: 12,
      effectiveDate: "2026-01-01",
      recordedAt: "2026-01-01T09:00:00.000Z",
      reason: "Annual CL credit",
      idempotencyKey: "credit:emp-riya:CL:2026",
    }).entries;

    entries = postDebit(entries, {
      employeeId: "emp-riya",
      leaveType: "CL",
      days: 1,
      fromDate: "2026-11-12",
      toDate: "2026-11-12",
      leaveRequestId: "req-nov-1",
      recordedAt: "2026-11-12T09:00:00.000Z",
      reason: "Personal work",
    }).entries;

    entries = postDebit(entries, {
      employeeId: "emp-riya",
      leaveType: "CL",
      days: 1,
      fromDate: "2026-12-03",
      toDate: "2026-12-03",
      leaveRequestId: "req-dec-1",
      recordedAt: "2026-12-03T09:00:00.000Z",
      reason: "Family errand",
    }).entries;

    expect(getBalance(entries, "emp-riya", "CL").closing).toBe(10);

    // Approve 7d CL (16-23 Dec) -> drops to 3d
    const debit7 = postDebit(entries, {
      employeeId: "emp-riya",
      leaveType: "CL",
      days: 7,
      fromDate: "2026-12-16",
      toDate: "2026-12-23",
      leaveRequestId: "req-cl-7",
      recordedAt: "2026-12-16T10:00:00.000Z",
      reason: "Vacation",
    });
    entries = debit7.entries;
    expect(getBalance(entries, "emp-riya", "CL").closing).toBe(3);

    // Duplicate retry with same idempotencyKey is ignored cleanly
    const dupDebit = postDebit(entries, {
      employeeId: "emp-riya",
      leaveType: "CL",
      days: 7,
      fromDate: "2026-12-16",
      toDate: "2026-12-23",
      leaveRequestId: "req-cl-7",
      recordedAt: "2026-12-16T10:00:00.000Z",
    });
    expect(dupDebit.duplicate).toBe(true);
    expect(dupDebit.entries).toHaveLength(entries.length);

    // Cancel 7d -> restores to 10d
    entries = postReversal(entries, {
      employeeId: "emp-riya",
      leaveType: "CL",
      days: 7,
      fromDate: "2026-12-16",
      toDate: "2026-12-23",
      leaveRequestId: "req-cl-7",
      recordedAt: "2026-12-16T10:05:00.000Z",
      reason: "Adjusted dates",
    }).entries;
    expect(getBalance(entries, "emp-riya", "CL").closing).toBe(10);

    // Duplicate reversal retry is ignored
    const dupRev = postReversal(entries, {
      employeeId: "emp-riya",
      leaveType: "CL",
      days: 7,
      fromDate: "2026-12-16",
      toDate: "2026-12-23",
      leaveRequestId: "req-cl-7",
    });
    expect(dupRev.duplicate).toBe(true);

    // Re-apply & approve 6d (17-23 Dec) -> final closing 4d
    entries = postDebit(entries, {
      employeeId: "emp-riya",
      leaveType: "CL",
      days: 6,
      fromDate: "2026-12-17",
      toDate: "2026-12-23",
      leaveRequestId: "req-cl-6",
      recordedAt: "2026-12-16T10:10:00.000Z",
      reason: "Revised vacation",
    }).entries;

    const clSummary = getBalance(entries, "emp-riya", "CL");
    expect(clSummary.credits).toBe(12);
    expect(clSummary.used).toBe(8);
    expect(clSummary.reversed).toBe(7);
    expect(clSummary.closing).toBe(4);

    // Matches shared payroll balance breakdown equation
    const payrollCard = computeLeaveBalanceBreakdown({ allocated: 12, used: 8 });
    expect(payrollCard.availableBalance).toBe(clSummary.closing);

    // Collapses 7d -> cancel -> 6d sequence into one human-readable operation group
    const groups = groupOperations(entries);
    const editGroup = groups.find((g) => g.isMultiStep);
    expect(editGroup).toBeDefined();
    expect(editGroup?.summaryLabel).toContain("changed 7d → 6d · net -6d");
    expect(editGroup?.netDelta).toBe(-6);
    expect(editGroup?.steps).toHaveLength(3);
    expect(editGroup?.balanceAfter).toBe(4);
  });

  it("prevents phantom entries on cancelled pending requests and excludes UNPAID from paid ledger", async () => {
    const reqPendingCancelled: any = {
      id: "dfd3eb7a-af4c-4b5a-9c97-6e7207a52959",
      employee_id: "emp-1",
      leave_type_id: "lt-cl",
      start_date: "2026-12-16",
      end_date: "2026-12-23",
      total_days: 7,
      status: "cancelled",
      review_note: null,
      reviewed_at: null,
      cancelled_at: "2026-12-16T10:53:19.098Z",
      created_at: "2026-12-16T10:52:18.959Z",
      leave_types: { code: "CL", name: "Casual Leave", is_paid: true },
    };

    const reqApprovedCL: any = {
      id: "f8eeca01-f2f9-4d25-9983-6ff2dd28023e",
      employee_id: "emp-1",
      leave_type_id: "lt-cl",
      start_date: "2026-12-17",
      end_date: "2026-12-23",
      total_days: 6,
      status: "approved",
      review_note: "approved",
      reviewed_at: "2026-12-16T10:53:58.701Z",
      created_at: "2026-12-16T10:53:39.239Z",
      leave_types: { code: "CL", name: "Casual Leave", is_paid: true },
    };

    const reqUnpaidApproved: any = {
      id: "61151388-f8b5-4bdc-a25d-cc775c7efd1e",
      employee_id: "emp-1",
      leave_type_id: "lt-unpaid",
      start_date: "2026-12-25",
      end_date: "2026-12-30",
      total_days: 5,
      status: "approved",
      reason: "Personal unpaid leave",
      created_at: "2026-12-16T10:56:47.414Z",
      leave_types: { code: "UNPAID", name: "Unpaid Leave", is_paid: false },
    };

    const derived = deriveLeaveLedgerFromState({
      balances: [
        {
          id: "bal-cl",
          employee_id: "emp-1",
          leave_type_id: "lt-cl",
          allocated: 0,
          adjusted: 12,
          used: 6,
          period_start: "2026-01-01",
          leave_types: { code: "CL", is_paid: true },
        },
        {
          // Accidental UNPAID balance row must be completely excluded
          id: "bal-unpaid",
          employee_id: "emp-1",
          leave_type_id: "lt-unpaid",
          allocated: 0,
          adjusted: 12,
          used: 0,
          period_start: "2026-01-01",
          leave_types: { code: "UNPAID", is_paid: false },
        },
      ],
      requests: [reqPendingCancelled, reqApprovedCL, reqUnpaidApproved],
      adjustments: [
        {
          id: "adj-manual-cl",
          employee_id: "emp-1",
          leave_type_id: "lt-cl",
          amount: 12,
          reason: "Testing CL",
          created_at: "2026-12-06T18:48:26.409Z",
        },
        {
          // Leave approved adjustment maps cleanly to canonicalType=debit without raw UUIDs and dedupes with reqApprovedCL
          id: "adj-approve-cl-6",
          employee_id: "emp-1",
          leave_type_id: "lt-cl",
          amount: -6,
          reason: `Leave approved: ${reqApprovedCL.id}`,
          idempotency_key: `leave_approve:${reqApprovedCL.id}`,
          created_at: "2026-12-16T10:53:58.701Z",
        },
      ],
      employeeId: "emp-1",
    });

    // No UNPAID entries and no phantom pending-cancelled CL entries
    expect(derived.some((e) => e.leaveType === "UNPAID")).toBe(false);
    expect(derived.some((e) => e.leaveRequestId === reqPendingCancelled.id)).toBe(false);
    expect(derived).toHaveLength(2);

    const debitRow = derived.find((e) => e.canonicalType === "debit");
    expect(debitRow?.delta).toBe(-6);
    expect(debitRow?.displayLabel).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
    expect(debitRow?.balanceAfter).toBe(6);

    const byType = summarizeLedgerByType(derived, { employeeId: "emp-1", year: 2026 });
    expect(byType.CL.closing).toBe(6);

    // UNPAID tracks cleanly in extractUnpaidLeaveUsage
    const unpaid = extractUnpaidLeaveUsage([reqPendingCancelled, reqApprovedCL, reqUnpaidApproved], "emp-1");
    expect(unpaid.totalApprovedDays).toBe(5);
    expect(unpaid.entries).toHaveLength(1);

    // recordLeaveLedgerEntry refuses to record UNPAID into audit ledger
    const fakeInsert = vi.fn();
    const res = await recordLeaveLedgerEntry(
      { from: () => ({ insert: fakeInsert }) },
      {
        dedupeKey: "unpaid:skip",
        employeeId: "emp-1",
        leaveTypeCode: "UNPAID",
        entryType: "debit",
        delta: -5,
        balanceBefore: 0,
        balanceAfter: 0,
        reason: "Should not record",
      }
    );
    expect(res.recorded).toBe(false);
    expect(fakeInsert).not.toHaveBeenCalled();
  });
});

describe("AuditableBalanceLedger UI component", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders per-type filters, statement summary, operation grouping, Show reversals toggle, and UNPAID tab", () => {
    let entries: LeaveLedgerRecord[] = [];
    entries = postCredit(entries, {
      employeeId: "emp-1",
      leaveType: "CL",
      days: 12,
      effectiveDate: "2026-01-01",
      recordedAt: "2026-01-01T00:00:00.000Z",
      reason: "Opening CL allocation",
      idempotencyKey: "cr-cl-1",
    }).entries;
    entries = postDebit(entries, {
      employeeId: "emp-1",
      leaveType: "CL",
      days: 7,
      fromDate: "2026-12-16",
      toDate: "2026-12-23",
      leaveRequestId: "req-7",
      recordedAt: "2026-12-16T09:00:00.000Z",
      reason: "=SUM(A1:A2)",
    }).entries;
    entries = postReversal(entries, {
      employeeId: "emp-1",
      leaveType: "CL",
      days: 7,
      fromDate: "2026-12-16",
      toDate: "2026-12-23",
      leaveRequestId: "req-7",
      recordedAt: "2026-12-16T09:05:00.000Z",
    }).entries;
    entries = postDebit(entries, {
      employeeId: "emp-1",
      leaveType: "CL",
      days: 6,
      fromDate: "2026-12-17",
      toDate: "2026-12-23",
      leaveRequestId: "req-6",
      recordedAt: "2026-12-16T09:10:00.000Z",
      reason: "Trip dates confirmed",
    }).entries;

    // Standalone cancelled SL leave (zero net) hidden by default until Show reversals is toggled
    entries = postCredit(entries, {
      employeeId: "emp-1",
      leaveType: "SL",
      days: 10,
      effectiveDate: "2026-01-01",
      recordedAt: "2026-01-01T00:00:00.000Z",
      reason: "Annual SL credit",
      idempotencyKey: "cr-sl-1",
    }).entries;
    entries = postDebit(entries, {
      employeeId: "emp-1",
      leaveType: "SL",
      days: 2,
      fromDate: "2026-12-02",
      toDate: "2026-12-03",
      leaveRequestId: "req-sl-rev",
      recordedAt: "2026-12-01T09:00:00.000Z",
    }).entries;
    entries = postReversal(entries, {
      employeeId: "emp-1",
      leaveType: "SL",
      days: 2,
      fromDate: "2026-12-02",
      toDate: "2026-12-03",
      leaveRequestId: "req-sl-rev",
      recordedAt: "2026-12-01T10:00:00.000Z",
    }).entries;

    const requests: LeaveRequest[] = [
      {
        id: "req-unpaid-1",
        organization_id: "org-1",
        employee_id: "emp-1",
        leave_type_id: "lt-unpaid",
        start_date: "2026-12-25",
        end_date: "2026-12-30",
        day_part: "full",
        total_days: 5,
        reason: "Extended year-end break",
        status: "approved",
        created_at: "2026-12-16T10:56:00.000Z",
        leave_types: {
          id: "lt-unpaid",
          organization_id: "org-1",
          name: "Unpaid Leave",
          code: "UNPAID",
          is_paid: false,
          is_active: true,
        },
      },
    ];

    render(
      <AuditableBalanceLedger
        entries={[...entries].reverse()}
        requests={requests}
        employeeId="emp-1"
        defaultExpanded={true}
      />
    );

    // Edit group summary is shown by default cleanly
    expect(screen.getByText(/CL 17–23 Dec changed 7d → 6d · net -6d/)).toBeInTheDocument();

    // Standalone zero-net SL cancellation is hidden until "Show reversals" is checked
    expect(screen.queryByText(/SL 2–3 Dec cancelled/)).not.toBeInTheDocument();

    const revToggle = screen.getByRole("checkbox", { name: /show reversals/i });
    fireEvent.click(revToggle);
    expect(screen.getByText(/SL 2–3 Dec cancelled \(2d reversed\) · net 0d/)).toBeInTheDocument();

    // Expand multi-step 7d -> 6d group to reveal individual steps
    const stepsBtn = screen.getByRole("button", { name: /3 steps/i });
    fireEvent.click(stepsBtn);
    expect(screen.getByText(/Cancelled CL \(16–23 Dec\)/)).toBeInTheDocument();

    // Switch to CL chip -> closing balance shows 6d (12 - 6 = 6)
    fireEvent.click(screen.getByRole("button", { name: /^CL\b/i }));
    expect(screen.queryByText(/Annual SL credit/)).not.toBeInTheDocument();

    // Switch to Unpaid chip -> shows separate Unpaid Leave Usage table
    fireEvent.click(screen.getByRole("button", { name: /^Unpaid/i }));
    expect(screen.getByText("Unpaid Leave Usage")).toBeInTheDocument();
    expect(screen.getByText(/Approved: 5d/)).toBeInTheDocument();
    expect(screen.getByText("Extended year-end break")).toBeInTheDocument();
  });
});
