import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const mockRouterReplace = vi.fn();
let mockSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: mockRouterReplace, refresh: vi.fn() }),
  usePathname: () => "/payroll",
  useSearchParams: () => mockSearchParams,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useAppSession: () => ({
    userId: "admin-1",
    organizationId: "org-1",
    userRole: "admin",
    isLoaded: true,
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

import { PayrollRunsTab } from "@/features/payroll/components/payroll-runs-tab";
import { PayrollStatusBadge, PayrollStatusLegend } from "@/features/payroll/components/payroll-status-badge";
import PayrollPage from "@/app/payroll/page";
import type { DirectoryPayrollEmployee } from "@/features/payroll/server/payroll-data-loader";
import type { PayrollMonthOverviewRow } from "@/features/payroll/engine";

const emp1: DirectoryPayrollEmployee = {
  employeeId: "emp-1",
  fullName: "Riya Kumari",
  email: "riya@zenxea.com",
  department: "Technology",
  designation: "Tech Intern",
  role: "employee",
  employmentCategory: "intern",
  joinedOn: "2026-11-25",
  profile: {
    monthlySalary: 5000,
    effectiveFrom: "2026-11-25",
    paymentMethod: "UPI",
    upiApp: "Google Pay",
    upiId: "riya@okaxis",
    bankName: null,
    bankAccountNumberMasked: null,
    ifscCode: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
};

const emp2: DirectoryPayrollEmployee = {
  ...emp1,
  employeeId: "emp-2",
  fullName: "James Aathithyan",
  email: "james@zenxea.com",
  department: "Management",
  designation: "Operations Lead",
  profile: {
    ...emp1.profile,
    monthlySalary: 0,
  },
};

const sampleOverviewRows: PayrollMonthOverviewRow[] = [
  {
    employeeId: "emp-1",
    fullName: "Riya Kumari",
    department: "Technology",
    designation: "Tech Intern",
    status: "Ready" as any,
    issueCount: 0,
    primaryIssue: "Ready",
    payableDays: 25,
    scheduledDays: 25,
    netPay: 5000,
    unresolvedDays: 0,
    unpaidDays: 0,
    needsReview: false,
  },
  {
    employeeId: "emp-2",
    fullName: "James Aathithyan",
    department: "Management",
    designation: "Operations Lead",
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
];

describe("Payroll Overview-First UX, Drawer, Unified Statuses & URL Sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (typeof HTMLDialogElement !== "undefined") {
      HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute("open", "");
      };
      HTMLDialogElement.prototype.close = function () {
        this.removeAttribute("open");
      };
    }
    mockSearchParams = new URLSearchParams();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/payroll/directory")) {
          return {
            ok: true,
            json: async () => ({ employees: [emp1, emp2], policy: {} }),
          } as Response;
        }
        if (url.includes("/api/payroll/overview")) {
          return {
            ok: true,
            json: async () => ({ overview: sampleOverviewRows }),
          } as Response;
        }
        if (url.includes("/api/payroll/runs")) {
          return {
            ok: true,
            json: async () => ({
              run: null,
              isStale: false,
              liveCalculation: null,
              revisions: [],
              exceptions: [],
            }),
          } as Response;
        }
        return { ok: true, json: async () => ({}) } as Response;
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders unified status badges and legend with icon + text", () => {
    render(
      <div>
        <PayrollStatusLegend />
        <PayrollStatusBadge status="Stale" />
      </div>
    );

    const legend = screen.getByRole("region", { name: "Payroll status legend" });
    expect(legend).toHaveTextContent("Draft");
    expect(legend).toHaveTextContent("Ready");
    expect(legend).toHaveTextContent("Blocked");
    expect(legend).toHaveTextContent("Stale");
    expect(legend).toHaveTextContent("Approved");
    expect(legend).toHaveTextContent("Published");
    expect(legend).toHaveTextContent("Paid");
  });

  it("lands on Month Overview first, opens slide-over drawer on row click, supports tab keyboard nav & Escape close", () => {
    const onSelectEmployee = vi.fn();
    render(
      <PayrollRunsTab
        employee={emp1}
        employees={[emp1, emp2]}
        selectedEmployeeId="emp-1"
        onSelectEmployee={onSelectEmployee}
        userRole="admin"
        initialMonthKey="2026-11"
        initialOverviewRows={sampleOverviewRows}
        initialDrawerOpen={false}
      />
    );

    // Drawer is closed initially on landing
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Month Overview — November 2026")).toBeInTheDocument();

    // Actionable problem & inline fix button on Blocked row
    expect(screen.getAllByRole("button", { name: "Set Salary" }).length).toBeGreaterThanOrEqual(1);

    // Sticky bulk-action bar shows Total Net Pay and Ready / Blocked counts
    const bulkBar = screen.getByRole("region", { name: "Bulk payroll summary and actions" });
    expect(bulkBar).toHaveTextContent("₹5,000");
    expect(bulkBar).toHaveTextContent("Ready: 1");
    expect(bulkBar).toHaveTextContent("Blocked: 1");

    // Clicking Approve Ready opens confirmation excluding Blocked rows
    fireEvent.click(screen.getByRole("button", { name: /Approve Ready \(1\)/i }));
    expect(
      screen.getByText(/Only 1 Ready employee\(s\) will be approved\. 1 Blocked employee\(s\) are automatically excluded\./i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // Click an employee row to open the slide-over drawer
    fireEvent.click(screen.getAllByText("Riya Kumari")[0]);
    expect(onSelectEmployee).toHaveBeenCalledWith("emp-1");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Period Calculation")).toBeInTheDocument();

    // Tablist keyboard navigation
    const summaryTab = screen.getByRole("tab", { name: "Summary" });
    expect(summaryTab).toHaveAttribute("aria-selected", "true");
    summaryTab.focus();
    fireEvent.keyDown(summaryTab, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Leave" })).toHaveAttribute("aria-selected", "true");

    // Pressing Escape closes the drawer
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("syncs ?month=YYYY-MM&employee=<id>&tab=... URL query state and preserves deep-linked employee on PayrollPage", async () => {
    mockSearchParams = new URLSearchParams("tab=runs&month=2026-12&employee=emp-2");

    render(<PayrollPage />);

    // Deep-linked employee emp-2 (James Aathithyan) opens the drawer directly without resetting to emp-1
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    const empSelect = screen.getByLabelText("Select employee for period calculation") as HTMLSelectElement;
    expect(empSelect.value).toBe("emp-2");

    // Closing the drawer removes `employee` from URL search params while preserving month & tab
    fireEvent.click(screen.getByLabelText("Close period calculation drawer"));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(mockRouterReplace).toHaveBeenCalledWith("/payroll?tab=runs&month=2026-12", { scroll: false });
    });
  });

  it("toggles status legend filters on Month Overview, maps Preview to Draft, and clears when clicked again", () => {
    const rowsWithPreview: PayrollMonthOverviewRow[] = [
      ...sampleOverviewRows,
      {
        employeeId: "emp-3",
        fullName: "Akash Kumar",
        department: "Engineering",
        designation: "Developer",
        status: "Preview",
        issueCount: 0,
        primaryIssue: "Ready",
        payableDays: 10,
        scheduledDays: 25,
        netPay: 4000,
        unresolvedDays: 0,
        unpaidDays: 0,
        needsReview: false,
      },
    ];

    render(
      <PayrollRunsTab
        employee={emp1}
        employees={[emp1, emp2]}
        selectedEmployeeId="emp-1"
        onSelectEmployee={vi.fn()}
        userRole="admin"
        initialMonthKey="2026-11"
        initialOverviewRows={rowsWithPreview}
        initialDrawerOpen={false}
      />
    );

    expect(screen.getByText("3 employees")).toBeInTheDocument();

    // Filter by Blocked
    const blockedFilter = screen.getByRole("button", { name: "Filter by Blocked status" });
    expect(blockedFilter).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(blockedFilter);
    expect(blockedFilter).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("1 of 3 employees")).toBeInTheDocument();
    expect(screen.getAllByText("James Aathithyan").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Riya Kumari")).not.toBeInTheDocument();

    // Clicking active Blocked pill again clears the filter
    fireEvent.click(blockedFilter);
    expect(blockedFilter).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("3 employees")).toBeInTheDocument();

    // Filtering by Draft includes Preview rows (preview -> draft mapping)
    const draftFilter = screen.getByRole("button", { name: "Filter by Draft status" });
    fireEvent.click(draftFilter);
    expect(draftFilter).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("1 of 3 employees")).toBeInTheDocument();
    expect(screen.getAllByText("Akash Kumar").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Riya Kumari")).not.toBeInTheDocument();
  });

  it("refreshes Month Overview from Blocked to Ready and enables Approve Ready after inline Recalculate", async () => {
    const blockedRow: PayrollMonthOverviewRow = {
      employeeId: "emp-1",
      fullName: "Riya Kumari",
      department: "Technology",
      designation: "Tech Intern",
      status: "Blocked",
      issueCount: 1,
      primaryIssue: "Missing attendance record on scheduled working day 2026-10-15.",
      payableDays: 24,
      scheduledDays: 25,
      netPay: 4800,
      unresolvedDays: 1,
      unpaidDays: 0,
      needsReview: true,
    };

    const resolvedDraftRow: PayrollMonthOverviewRow = {
      ...blockedRow,
      status: "Draft",
      issueCount: 0,
      primaryIssue: "Ready",
      payableDays: 25,
      scheduledDays: 25,
      netPay: 5000,
      unresolvedDays: 0,
      needsReview: false,
    };

    let overviewCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/payroll/overview")) {
          overviewCalls++;
          return {
            ok: true,
            json: async () => ({
              overview: overviewCalls === 1 ? [blockedRow] : [resolvedDraftRow],
            }),
          } as Response;
        }
        if (url.includes("/api/payroll/runs") && init?.method === "POST") {
          return {
            ok: true,
            json: async () => ({
              run: { id: "run-1", status: "DRAFT", net_pay: 5000 },
              liveCalculation: null,
            }),
          } as Response;
        }
        return {
          ok: true,
          json: async () => ({ run: null, liveCalculation: null, revisions: [], exceptions: [] }),
        } as Response;
      })
    );

    render(
      <PayrollRunsTab
        employee={emp1}
        employees={[emp1]}
        selectedEmployeeId="emp-1"
        onSelectEmployee={vi.fn()}
        userRole="admin"
        initialMonthKey="2026-10"
        initialDrawerOpen={false}
      />
    );

    await waitFor(() => {
      expect(screen.getAllByText(/Missing attendance record on scheduled working day 2026-10-15/i).length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getAllByRole("link", { name: "Review Attendance" }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("button", { name: /Approve Ready \(0\)/i })).toBeDisabled();

    // Click Recalculate Selected in the sticky bulk-action bar (triggers batch calculate & overview refresh)
    fireEvent.click(screen.getByRole("button", { name: "Recalculate Selected" }));

    await waitFor(() => {
      const bulkBar = screen.getByRole("region", { name: "Bulk payroll summary and actions" });
      expect(bulkBar).toHaveTextContent("Ready: 1");
      expect(bulkBar).toHaveTextContent("Blocked: 0");
      expect(bulkBar).toHaveTextContent("₹5,000");
    });

    expect(screen.queryByText(/Missing attendance record on scheduled working day 2026-10-15/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Approve Ready \(1\)/i })).not.toBeDisabled();
  });

  it("surfaces per-employee skip reasons when Approve Ready skips runs", async () => {
    const readyRow1: PayrollMonthOverviewRow = {
      employeeId: "emp-1",
      fullName: "Mahesh waran",
      department: "Engineering",
      designation: "Developer",
      status: "Draft",
      issueCount: 0,
      primaryIssue: "Ready",
      needsReview: false,
      payableDays: 25,
      scheduledDays: 25,
      netPay: 14957,
      unresolvedDays: 0,
      unpaidDays: 0,
    };

    const maheshEmp: DirectoryPayrollEmployee = {
      ...emp1,
      fullName: "Mahesh waran",
      profile: { ...emp1.profile, monthlySalary: 15000 },
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/payroll/overview")) {
          return new Response(JSON.stringify({ rows: [readyRow1] }), { status: 200 });
        }
        if (url.includes("/api/payroll/runs") && init?.method === "POST") {
          const body = JSON.parse(String(init.body || "{}"));
          if (body.action === "calculate") {
            return new Response(
              JSON.stringify({
                error:
                  "Payroll snapshot v1 is APPROVED and cannot be overwritten. Create a revision instead.",
                code: "SNAPSHOT_IMMUTABLE",
              }),
              { status: 409 }
            );
          }
        }
        return new Response(
          JSON.stringify({ run: null, liveCalculation: null, exceptions: [], revisions: [] }),
          { status: 200 }
        );
      })
    );

    render(
      <PayrollRunsTab
        employee={maheshEmp}
        employees={[maheshEmp]}
        selectedEmployeeId="emp-1"
        onSelectEmployee={vi.fn()}
        userRole="admin"
        initialMonthKey="2026-10"
        initialOverviewRows={[readyRow1]}
        initialDrawerOpen={false}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Approve Ready \(1\)/i }));
    await waitFor(() => {
      expect(screen.getByText(/Approve Ready Payroll Runs/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Confirm Approve \(1\)/i }));

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("Bulk approval skipped 1 employee(s)");
      expect(alert).toHaveTextContent("Mahesh waran");
      expect(alert).toHaveTextContent("SNAPSHOT_IMMUTABLE");
      expect(alert).toHaveTextContent(/cannot be overwritten/i);
    });
  });
});
