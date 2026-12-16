import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

const mockPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: vi.fn() }),
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ setTheme: vi.fn(), theme: "light" }),
}));

vi.mock("@/components/shell/sidebar-context", () => ({
  useSidebar: () => ({ isCollapsed: false, toggleSidebar: vi.fn() }),
}));

vi.mock("@/features/attendance/context/attendance-context", () => ({
  useOptionalAttendanceContext: () => ({ isCheckedIn: false }),
}));

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => false,
}));

vi.mock("@/lib/features", () => ({
  FEATURES: { TASKS: true, KPI: true },
  isTasksEnabledForUser: () => true,
  isKpiEnabledForUser: () => true,
}));

vi.mock("@/components/shell/app-shell", () => ({
  useAppSession: () => ({
    userId: "user-1",
    userEmail: "employee@zenxea.com",
    userRole: "employee",
    organizationId: "org-1",
    isLoaded: true,
  }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { CommandPalette } from "@/components/shared/command-palette";

describe("CommandPalette real cmdk ArrowDown/ArrowUp/Enter navigation", () => {
  let scrollIntoViewSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    scrollIntoViewSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoViewSpy,
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("moves selection downward across Quick actions and Navigation on ArrowDown, scrolls into view, wraps cleanly, and activates on Enter", async () => {
    const onOpenChange = vi.fn();
    render(<CommandPalette open={true} onOpenChange={onOpenChange} userRole="employee" />);

    const input = screen.getByPlaceholderText("Search actions or type a command...");
    input.focus();

    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(6);

    // Wait for initial open frame to select first item ("apply for leave")
    await waitFor(() => {
      expect(options[0].getAttribute("data-selected")).toBe("true");
      expect(options[0].getAttribute("aria-selected")).toBe("true");
    });

    // Step down 6 times: Quick actions (5 items) -> Navigation: Dashboard (index 5) -> Attendance (index 6)
    for (let step = 1; step <= 6; step++) {
      const ev = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        code: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }

    await waitFor(() => {
      expect(options[6].getAttribute("data-selected")).toBe("true");
      expect(options[6].getAttribute("aria-selected")).toBe("true");
      expect(options[6].textContent).toContain("Attendance");
    });
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: "nearest" });

    // Press Enter to activate "Attendance"
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    expect(mockPush).toHaveBeenCalledWith("/attendance");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("wraps cleanly from the last item back to the first on ArrowDown and back up on ArrowUp", async () => {
    const onOpenChange = vi.fn();
    render(<CommandPalette open={true} onOpenChange={onOpenChange} userRole="employee" />);

    const input = screen.getByPlaceholderText("Search actions or type a command...");
    input.focus();
    const options = screen.getAllByRole("option");

    await waitFor(() => {
      expect(options[0].getAttribute("aria-selected")).toBe("true");
    });

    // ArrowUp from index 0 wraps to last visible item
    fireEvent.keyDown(input, { key: "ArrowUp", code: "ArrowUp" });
    await waitFor(() => {
      expect(options[options.length - 1].getAttribute("aria-selected")).toBe("true");
    });

    // ArrowDown from last visible item wraps back to index 0
    fireEvent.keyDown(input, { key: "ArrowDown", code: "ArrowDown" });
    await waitFor(() => {
      expect(options[0].getAttribute("aria-selected")).toBe("true");
    });
  });
});
