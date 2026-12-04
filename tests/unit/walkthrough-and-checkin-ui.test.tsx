import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  parsePhoneWithCountry,
  validateCombinedPhone,
} from "@/components/shared/phone-country-input";
import {
  ROLE_TUTORIAL_STEPS,
  getTutorialStepsForUser,
} from "@/features/tutorial/tutorial-config";
import { HeroCheckInCard } from "@/features/attendance/components/hero-check-in-card";

vi.mock("@/features/attendance/early-checkout-alert", () => ({
  getShiftStatus: () => ({ isLocked: false, reason: null, openTimeString: "08:55" }),
  formatTimeInDeclaredTimezone: (d: Date) => d.toISOString(),
  isBeforeShiftEnd: () => false,
}));

vi.mock("@/lib/api/notifications", () => ({
  triggerShiftStartNotification: vi.fn(),
}));

describe("Onboarding +91 phone, role walkthroughs, and pre-checkin status", () => {
  it("defaults to +91 (IN) and validates 10-digit Indian phone numbers", () => {
    const empty = parsePhoneWithCountry("");
    expect(empty.country.iso2).toBe("IN");
    expect(empty.country.dialCode).toBe("+91");

    const withPrefix = parsePhoneWithCountry("+917695991483");
    expect(withPrefix.country.iso2).toBe("IN");
    expect(withPrefix.localDigits).toBe("7695991483");

    expect(validateCombinedPhone("+917695991483", "Emergency phone")).toBeNull();
    expect(validateCombinedPhone("+9176959", "Emergency phone")).toMatch(/10 digits/);
    expect(validateCombinedPhone("", "Emergency phone")).toBe("Emergency phone is required.");
  });

  it("scopes walkthrough routes strictly to each role's permitted pages", () => {
    const empRoutes = ROLE_TUTORIAL_STEPS.employee.map((s) => s.route);
    expect(empRoutes.length).toBeGreaterThan(0);
    for (const r of empRoutes) {
      expect(r.startsWith("/ems")).toBe(false);
      expect(r.startsWith("/hr")).toBe(false);
      expect(r.startsWith("/admin")).toBe(false);
      expect(r.startsWith("/reports")).toBe(false);
      expect(r.startsWith("/team")).toBe(false);
      expect(r.startsWith("/tasks")).toBe(false);
      expect(r.startsWith("/kpi")).toBe(false);
    }

    expect(getTutorialStepsForUser("team_lead")).toEqual(ROLE_TUTORIAL_STEPS.employee);

    const mgrRoutes = ROLE_TUTORIAL_STEPS.manager.map((s) => s.route);
    for (const r of mgrRoutes) {
      expect(r.startsWith("/hr")).toBe(false);
      expect(r.startsWith("/admin")).toBe(false);
      expect(r.startsWith("/reports")).toBe(false);
      expect(r.startsWith("/tasks")).toBe(false);
      expect(r.startsWith("/kpi")).toBe(false);
    }

    const hrRoutes = ROLE_TUTORIAL_STEPS.hr.map((s) => s.route);
    for (const r of hrRoutes) {
      if (r.startsWith("/admin")) {
        expect(r.startsWith("/admin/users")).toBe(true);
      }
      expect(r.startsWith("/tasks")).toBe(false);
      expect(r.startsWith("/kpi")).toBe(false);
    }

    expect(ROLE_TUTORIAL_STEPS.admin).toEqual([]);
  });

  it("displays 'Not checked in' before checking in and 'Checked out' only after checkout", () => {
    const baseProps = {
      isCheckedIn: false,
      activeTime: "00:00:00",
      workDate: "2026-12-02",
      targetMinutes: 480,
      shiftStartTime: "09:00:00",
      shiftEndTime: "17:00:00",
      timezone: "Asia/Kolkata",
      isOnBreak: false,
      activeBreakType: null,
      totalBreakMinutes: 0,
      hasCompletedShortBreak: false,
      hasCompletedLunchBreak: false,
      isToggling: false,
      isLoadingAttendance: false,
      onCheckIn: vi.fn(),
      onCheckOut: vi.fn(),
      onStartBreak: vi.fn(),
      onEndBreak: vi.fn(),
    };

    const { rerender } = render(
      <HeroCheckInCard {...baseProps} hasCheckedOutToday={false} />
    );
    expect(screen.getByText("Not checked in")).toBeTruthy();
    expect(screen.queryByText("Checked out")).toBeNull();

    rerender(<HeroCheckInCard {...baseProps} hasCheckedOutToday={true} />);
    expect(screen.getByText("Checked out")).toBeTruthy();

    rerender(<HeroCheckInCard {...baseProps} isCheckedIn={true} hasCheckedOutToday={false} />);
    expect(screen.getByText("Active session")).toBeTruthy();
  });
});
