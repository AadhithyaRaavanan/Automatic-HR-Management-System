import { describe, it, expect, vi } from "vitest";
import {
  DEFAULT_ZENXEA_POLICY_CONFIG,
  loadZenXeaPolicyConfig,
  mergeZenXeaPolicyConfig,
  saveZenXeaPolicyConfig,
} from "@/features/leave/policy-config";
import {
  calculateCompletedServiceMonths,
  computeLeaveBalanceBreakdown,
  computeMonthlyAccrualCredit,
  computePermissionDurationMinutes,
  countPolicyLeaveDays,
  deriveLeaveLedgerFromState,
  evaluateLeaveApplication,
  evaluatePermissionRequest,
  listLeaveLedgerEntries,
  normalizeLeaveCategoryCode,
  recordLeaveLedgerEntry,
} from "@/features/leave/zenxea-leave-engine";

describe("Zen Xea Leave Policy & Ledger Engine", () => {
  it("normalizes EL/CL/SL while keeping all 3 leave categories strictly separate", () => {
    expect(normalizeLeaveCategoryCode("EL")).toBe("EL");
    expect(normalizeLeaveCategoryCode("pl")).toBe("EL");
    expect(normalizeLeaveCategoryCode("CL")).toBe("CL");
    expect(normalizeLeaveCategoryCode("SL")).toBe("SL");
  });

  it("computes balance formula Opening + Credits + Adjustments - Approved and keeps Pending separate by default", () => {
    const balance = {
      carried_forward: 5,
      allocated: 12,
      adjusted: 2,
      used: 4,
    };
    const defaultBreakdown = computeLeaveBalanceBreakdown(balance, 3, DEFAULT_ZENXEA_POLICY_CONFIG);
    expect(defaultBreakdown.totalEntitled).toBe(19);
    expect(defaultBreakdown.availableBalance).toBe(15); // Pending 3d not deducted
    expect(defaultBreakdown.pendingRequests).toBe(3);

    const reservedConfig = mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, {
      reservePendingBalances: true,
    });
    const reservedBreakdown = computeLeaveBalanceBreakdown(balance, 3, reservedConfig);
    expect(reservedBreakdown.availableBalance).toBe(12);
  });

  it("credits 1 day/month per category (12/yr each, 36/yr total) and enforces 45-day EL accumulation cap", () => {
    const normalEl = computeMonthlyAccrualCredit({
      categoryCode: "EL",
      currentAllocated: 4,
      currentCarriedForward: 20,
      currentAdjusted: 0,
      currentUsed: 0,
      joiningDate: "2024-01-01",
      referenceLocalDate: "2026-12-01",
    });
    expect(normalEl.credit).toBe(1);
    expect(normalEl.cappedByElMax).toBe(false);

    // Total accumulated = 40 + 5 + 0 - 0 = 45 -> cap reached
    const cappedEl = computeMonthlyAccrualCredit({
      categoryCode: "EL",
      currentAllocated: 5,
      currentCarriedForward: 40,
      currentAdjusted: 0,
      currentUsed: 0,
      joiningDate: "2020-01-01",
      referenceLocalDate: "2026-12-01",
    });
    expect(cappedEl.credit).toBe(0);
    expect(cappedEl.cappedByElMax).toBe(true);

    // Partial headroom (44.5 accumulated -> 0.5 credited)
    const partialEl = computeMonthlyAccrualCredit({
      categoryCode: "EL",
      currentAllocated: 4.5,
      currentCarriedForward: 40,
      currentAdjusted: 0,
      currentUsed: 0,
      joiningDate: "2020-01-01",
      referenceLocalDate: "2026-12-01",
    });
    expect(partialEl.credit).toBe(0.5);
    expect(partialEl.cappedByElMax).toBe(true);

    // CL & SL remain independent and unaffected by EL cap
    const clAccrual = computeMonthlyAccrualCredit({
      categoryCode: "CL",
      currentAllocated: 3,
      currentCarriedForward: 0,
      currentAdjusted: 0,
      referenceLocalDate: "2026-12-01",
    });
    expect(clAccrual.credit).toBe(1);
  });

  it("applies working-day deduction rule equally across EL, CL, and SL (Fri–Mon = 3 days when Sunday is non-working, excluding configured weekly offs & holidays)", () => {
    // Confirmed rule: 2026-12-04 (Fri) to 2026-12-07 (Mon) = 4 calendar days -> 3 deducted days (Sunday excluded)
    for (const categoryCode of ["EL", "CL", "SL"] as const) {
      const friToMon = countPolicyLeaveDays({
        startDate: "2026-12-04",
        endDate: "2026-12-07",
        categoryCode,
      });
      expect(friToMon.calendarDays).toBe(4);
      expect(friToMon.deductibleDays).toBe(3);
      expect(friToMon.excludedWeeklyOffDays).toBe(1);
      expect(friToMon.excludedHolidayDays).toBe(0);

      // Adding a declared public holiday on Saturday 2026-12-05 -> 2 deducted days across EL, CL, SL
      const withHoliday = countPolicyLeaveDays({
        startDate: "2026-12-04",
        endDate: "2026-12-07",
        categoryCode,
        holidays: [{ date: "2026-12-05" }],
      });
      expect(withHoliday.deductibleDays).toBe(2);
      expect(withHoliday.excludedWeeklyOffDays).toBe(1);
      expect(withHoliday.excludedHolidayDays).toBe(1);

      // Configured weeklyOffDays [0, 6] (Sunday + Saturday) -> Fri & Mon = 2 deducted days
      const satSunConfig = mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, {
        weeklyOffDays: [0, 6],
      });
      const satSunCount = countPolicyLeaveDays({
        startDate: "2026-12-04",
        endDate: "2026-12-07",
        categoryCode,
        config: satSunConfig,
      });
      expect(satSunCount.deductibleDays).toBe(2);
      expect(satSunCount.excludedWeeklyOffDays).toBe(2);
    }

    // Legacy "deduct_calendar_days" or false flag cannot override the confirmed exclusion rule
    const legacyConfig = mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, {
      elExcludesWeeklyOffsAndHolidays: false,
      clHolidayDeductionMode: "deduct_calendar_days",
      slHolidayDeductionMode: "deduct_calendar_days",
    });
    expect(legacyConfig.elExcludesWeeklyOffsAndHolidays).toBe(true);
    expect(legacyConfig.clHolidayDeductionMode).toBe("exclude_weekly_offs_and_holidays");
    expect(legacyConfig.slHolidayDeductionMode).toBe("exclude_weekly_offs_and_holidays");

    const clLegacyEval = evaluateLeaveApplication({
      categoryCode: "CL",
      startDate: "2026-12-04",
      endDate: "2026-12-07",
      referenceLocalDate: "2026-12-01",
      holidays: [{ date: "2026-12-05" }],
      balanceRow: { allocated: 5, carried_forward: 0, adjusted: 0, used: 0 },
      config: legacyConfig,
    });
    expect(clLegacyEval.deductibleDays).toBe(2);
    expect(clLegacyEval.excludedWeeklyOffDays).toBe(1);
    expect(clLegacyEval.excludedHolidayDays).toBe(1);

    const slEval = evaluateLeaveApplication({
      categoryCode: "SL",
      startDate: "2026-12-04",
      endDate: "2026-12-07",
      referenceLocalDate: "2026-12-08",
      balanceRow: { allocated: 5, carried_forward: 0, adjusted: 0, used: 0 },
    });
    expect(slEval.deductibleDays).toBe(3);
    expect(slEval.excludedWeeklyOffDays).toBe(1);
  });

  it("evaluates EL 12-month eligibility, 14-day notice, 6-day break limit, and 2-break/yr limit cleanly", () => {
    expect(calculateCompletedServiceMonths("2025-11-01", "2026-12-01")).toBe(13);
    expect(calculateCompletedServiceMonths("2026-06-15", "2026-12-01")).toBe(5);

    const evalRes = evaluateLeaveApplication({
      categoryCode: "EL",
      startDate: "2026-12-07", // 5 days notice (< 14)
      endDate: "2026-12-15",   // 8 working days (> 6)
      joiningDate: "2026-06-01", // 6m (< 12)
      referenceLocalDate: "2026-12-02",
      existingYearElRequests: [
        { start_date: "2026-03-02", end_date: "2026-03-06", total_days: 5, status: "approved" },
        { start_date: "2026-08-03", end_date: "2026-08-07", total_days: 5, status: "approved" },
      ],
      balanceRow: { allocated: 12, carried_forward: 10, adjusted: 0, used: 10 },
    });

    // Under default "flag" policy mode, allowed with warning flags for HR exception review
    expect(evalRes.allowed).toBe(true);
    const codes = evalRes.flags.map((f) => f.code);
    expect(codes).toContain("EL_SERVICE_ELIGIBILITY_EXCEPTION");
    expect(codes).toContain("EL_SHORT_NOTICE");
    expect(codes).toContain("EL_MAX_CONSECUTIVE_DAYS_EXCEEDED");
    expect(codes).toContain("EL_LONG_BREAK_LIMIT_EXCEEDED");

    // When HR toggles strict "block" mode, same request is blocked
    const strictConfig = mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, {
      elServiceEligibilityEnforcement: "block",
      halfDayEnabled: false,
    });
    const blockedRes = evaluateLeaveApplication({
      categoryCode: "EL",
      startDate: "2026-12-10",
      endDate: "2026-12-10",
      dayPart: "first_half",
      joiningDate: "2026-06-01",
      referenceLocalDate: "2026-12-01",
      balanceRow: { allocated: 12, carried_forward: 0, adjusted: 0, used: 0 },
      config: strictConfig,
    });
    expect(blockedRes.allowed).toBe(false);
    expect(blockedRes.blockingErrors.length).toBeGreaterThanOrEqual(2);
  });

  it("supports urgent CL and retrospective SL submissions without artificial blocks", () => {
    const slRetro = evaluateLeaveApplication({
      categoryCode: "SL",
      startDate: "2026-11-28",
      endDate: "2026-11-28",
      referenceLocalDate: "2026-12-02",
      balanceRow: { allocated: 12, carried_forward: 0, adjusted: 0, used: 0 },
    });
    expect(slRetro.allowed).toBe(true);
    expect(slRetro.isRetrospective).toBe(true);
    expect(slRetro.flags.some((f) => f.code === "SL_RETROSPECTIVE_HEALTH")).toBe(true);

    const clUrgent = evaluateLeaveApplication({
      categoryCode: "CL",
      startDate: "2026-12-02",
      endDate: "2026-12-02",
      referenceLocalDate: "2026-12-02",
      balanceRow: { allocated: 12, carried_forward: 0, adjusted: 0, used: 0 },
    });
    expect(clUrgent.allowed).toBe(true);
    expect(clUrgent.flags.some((f) => f.code === "CL_SHORT_NOTICE")).toBe(true);
  });

  it("prevents duplicate ledger entries for the same dedupeKey", async () => {
    const inserted: any[] = [];
    const mockDb = {
      from: vi.fn(() => {
        let checkingDup = false;
        const chain: any = {
          select: () => {
            checkingDup = true;
            return chain;
          },
          eq: () => chain,
          contains: () => chain,
          limit: async () => {
            if (checkingDup && inserted.length > 0) {
              return { data: [{ id: "existing-audit-1" }], error: null };
            }
            return { data: [], error: null };
          },
          insert: vi.fn(async (payload: any) => {
            inserted.push(payload);
            return { error: null };
          }),
        };
        return chain;
      }),
    };

    const first = await recordLeaveLedgerEntry(mockDb, {
      dedupeKey: "leave_cancel_reversal:req-1",
      employeeId: "emp-1",
      leaveTypeCode: "EL",
      entryType: "cancellation_reversal",
      delta: 2,
      balanceBefore: 10,
      balanceAfter: 12,
      reason: "Cancelled EL",
    });
    const second = await recordLeaveLedgerEntry(mockDb, {
      dedupeKey: "leave_cancel_reversal:req-1",
      employeeId: "emp-1",
      leaveTypeCode: "EL",
      entryType: "cancellation_reversal",
      delta: 2,
      balanceBefore: 10,
      balanceAfter: 12,
      reason: "Retry cancelled EL",
    });

    expect(first.recorded).toBe(true);
    expect(second.duplicate).toBe(true);
    expect(inserted).toHaveLength(1);
  });

  it("calculates exact 9 deductible days for 2026-12-04..2026-12-14 EL (excluding 2 Sundays) and keeps 1d/mo per category", () => {
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.elMonthlyAccrualDays).toBe(1);
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.clMonthlyAccrualDays).toBe(1);
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.slMonthlyAccrualDays).toBe(1);

    const evalRes = evaluateLeaveApplication({
      categoryCode: "EL",
      startDate: "2026-12-04",
      endDate: "2026-12-14",
      dayPart: "full",
      holidays: [],
      referenceLocalDate: "2026-12-03",
      balanceRow: { allocated: 12, carried_forward: 0, adjusted: 0, used: 0 },
    });

    expect(evalRes.calendarDays).toBe(11);
    expect(evalRes.excludedWeeklyOffDays).toBe(2);
    expect(evalRes.deductibleDays).toBe(9);
    expect(evalRes.allowed).toBe(true);
  });

  it("handles 42501 permission denied on audit_logs gracefully in policy save/load and ledger queries", async () => {
    const deniedDb = {
      from: vi.fn(() => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          contains: () => chain,
          order: () => chain,
          limit: async () => ({
            data: null,
            error: { code: "42501", message: "permission denied for table audit_logs" },
          }),
          insert: async () => ({
            error: { code: "42501", message: "permission denied for table audit_logs" },
          }),
        };
        return chain;
      }),
    };

    const saveRes = await saveZenXeaPolicyConfig(
      deniedDb,
      "00000000-0000-0000-0000-000000000001",
      "hr-1",
      { halfDayEnabled: false }
    );
    expect(saveRes.error).toBeNull();
    expect(saveRes.persistedToDb).toBe(false);
    expect(saveRes.config.halfDayEnabled).toBe(false);

    const loaded = await loadZenXeaPolicyConfig(
      deniedDb,
      "00000000-0000-0000-0000-000000000001"
    );
    expect(loaded.elMaxAccumulationDays).toBe(45);

    const entries = await listLeaveLedgerEntries(deniedDb, {
      organizationId: "00000000-0000-0000-0000-000000000001",
    });
    expect(entries).toEqual([]);
  });

  it("derives chronological EL/CL/SL ledger entries from balances, approvals, adjustments, and cancellations without duplicate reversals", () => {
    const entries = deriveLeaveLedgerFromState({
      balances: [
        {
          id: "bal-el",
          employee_id: "emp-1",
          leave_type_id: "lt-el",
          allocated: 12,
          carried_forward: 3,
          adjusted: 0,
          used: 9,
          period_start: "2026-01-01",
          leave_types: { code: "EL", name: "Earned Leave" },
        },
        {
          id: "bal-cl",
          employee_id: "emp-1",
          leave_type_id: "lt-cl",
          allocated: 12,
          carried_forward: 0,
          adjusted: 0,
          used: 0,
          period_start: "2026-01-01",
          leave_types: { code: "CL", name: "Casual Leave" },
        },
      ],
      requests: [
        {
          id: "req-approved-1",
          employee_id: "emp-1",
          leave_type_id: "lt-el",
          start_date: "2026-12-04",
          end_date: "2026-12-14",
          total_days: 9,
          status: "approved",
          review_note: "Approved",
          reviewed_at: "2026-12-03T06:00:00.000Z",
          created_at: "2026-12-03T05:00:00.000Z",
          leave_types: { code: "EL", name: "Earned Leave" },
        },
        {
          id: "req-cancel-2",
          employee_id: "emp-1",
          leave_type_id: "lt-cl",
          start_date: "2026-12-18",
          end_date: "2026-12-18",
          total_days: 1,
          status: "cancelled",
          reviewed_at: "2026-12-03T07:00:00.000Z",
          cancelled_at: "2026-12-03T08:00:00.000Z",
          created_at: "2026-12-03T06:30:00.000Z",
          leave_types: { code: "CL", name: "Casual Leave" },
        },
      ],
      existingEntries: [
        {
          id: "audit-existing-rev",
          dedupeKey: "leave_cancel_reversal:req-cancel-2",
          employeeId: "emp-1",
          leaveTypeCode: "CL",
          entryType: "cancellation_reversal",
          delta: 1,
          balanceBefore: 11,
          balanceAfter: 12,
          requestId: "req-cancel-2",
          reason: "Reversal already audited",
          recordedAt: "2026-12-03T08:00:00.000Z",
        },
      ],
      employeeId: "emp-1",
    });

    // Must never duplicate cancellation reversal for req-cancel-2
    const reversals = entries.filter(
      (e) => e.dedupeKey === "leave_cancel_reversal:req-cancel-2"
    );
    expect(reversals).toHaveLength(1);

    const elDeduction = entries.find((e) => e.dedupeKey === "leave_approve:req-approved-1");
    expect(elDeduction?.delta).toBe(-9);
    expect(elDeduction?.balanceBefore).toBe(15); // 3 opening + 12 credits
    expect(elDeduction?.balanceAfter).toBe(6);

    const clReversal = reversals[0];
    expect(clReversal.balanceAfter).toBe(12);
  });

  it("keeps EL year-1 accrual vs usability, EL cap treatment, and TBD permission fields configurable without hard-coding", () => {
    // Default config keeps permission limits null (TBD) and accrues EL in year 1 (usable after 12m)
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.permissionMonthlyCapCount).toBeNull();
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.permissionMaxMinutes).toBeNull();
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.permissionMonthlyHoursCap).toBeNull();
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.permissionExcessTreatment).toBe("flag_only");
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.elFirstYearAccrualMode).toBe("accrue_wait_to_use");

    const deferredConfig = mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, {
      elFirstYearAccrualMode: "defer_until_12m",
      elCapOverflowTreatment: "defer",
      permissionMonthlyCapCount: 2,
      permissionMaxMinutes: 120,
      permissionMonthlyHoursCap: 4,
      permissionExcessTreatment: "attendance_exception",
    });

    const deferredYear1 = computeMonthlyAccrualCredit({
      categoryCode: "EL",
      currentAllocated: 0,
      currentCarriedForward: 0,
      currentAdjusted: 0,
      joiningDate: "2026-06-01",
      referenceLocalDate: "2026-12-01",
      config: deferredConfig,
    });
    expect(deferredYear1.credit).toBe(0);
    expect(deferredYear1.blockedByServiceEligibility).toBe(true);

    const cappedDefer = computeMonthlyAccrualCredit({
      categoryCode: "EL",
      currentAllocated: 5,
      currentCarriedForward: 40,
      currentAdjusted: 0,
      currentUsed: 0,
      joiningDate: "2020-01-01",
      referenceLocalDate: "2026-12-01",
      config: deferredConfig,
    });
    expect(cappedDefer.credit).toBe(0);
    expect(cappedDefer.reason).toContain("defer");
    expect(deferredConfig.permissionMonthlyHoursCap).toBe(4);
    expect(deferredConfig.permissionExcessTreatment).toBe("attendance_exception");
  });

  it("keeps Section 5 permission rules TBD-safe with no hard-coded counts, caps, timing locks, or balance deductions", () => {
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.permissionRequestTimingRule).toBe("tbd");
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.permissionApprovalFlow).toBe("tbd");
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.permissionLateClassificationMode).toBe("tbd");
    expect(DEFAULT_ZENXEA_POLICY_CONFIG.permissionAutoDeductLeave).toBe(false);

    // Computes duration strictly from start/end times without a magic 120-minute fallback
    expect(computePermissionDurationMinutes("09:30", "10:15")).toBe(45);
    expect(computePermissionDurationMinutes("14:00", "14:00")).toBeNull();
    expect(computePermissionDurationMinutes("15:00", "13:00")).toBeNull();
    expect(computePermissionDurationMinutes("", "11:00")).toBeNull();

    // Unconfirmed TBD defaults never enforce silent limits or auto-deduction
    const tbdEval = evaluatePermissionRequest({
      durationMinutes: 180,
      permissionDate: "2026-12-04",
      permissionType: "personal",
      existingMonthCount: 5,
      existingMonthMinutes: 600,
      todayDate: "2026-12-04",
      config: DEFAULT_ZENXEA_POLICY_CONFIG,
    });
    expect(tbdEval.allowed).toBe(true);
    expect(tbdEval.excessDetected).toBe(false);
    expect(tbdEval.autoDeductLeaveEnabled).toBe(false);
    expect(tbdEval.unconfirmedRules).toContain("permissionMonthlyCapCount");
    expect(tbdEval.unconfirmedRules).toContain("permissionMaxMinutes");
    expect(tbdEval.unconfirmedRules).toContain("permissionMonthlyHoursCap");
    expect(tbdEval.unconfirmedRules).toContain("permissionRequestTimingRule");
    expect(tbdEval.unconfirmedRules).toContain("permissionApprovalFlow");
    expect(tbdEval.unconfirmedRules).toContain("permissionLateClassificationMode");

    // Configured Section 5 overrides enforce explicit flags cleanly when set by HR
    const configured = mergeZenXeaPolicyConfig(DEFAULT_ZENXEA_POLICY_CONFIG, {
      permissionMonthlyCapCount: 2,
      permissionMaxMinutes: 90,
      permissionMonthlyHoursCap: 3,
      permissionRequestTimingRule: "advance_required_except_emergency",
      permissionApprovalFlow: "manager_then_hr",
      permissionLateClassificationMode: "convertible_after_grace",
      permissionAutoDeductLeave: true,
      permissionExcessTreatment: "leave_deduction",
    });

    const configuredEval = evaluatePermissionRequest({
      durationMinutes: 120,
      permissionDate: "2026-12-04",
      permissionType: "personal",
      existingMonthCount: 2,
      existingMonthMinutes: 150,
      todayDate: "2026-12-04",
      config: configured,
    });
    expect(configuredEval.excessDetected).toBe(true);
    expect(configuredEval.unconfirmedRules).toEqual([]);
    expect(configuredEval.autoDeductLeaveEnabled).toBe(true);
    expect(configuredEval.approvalFlowMode).toBe("manager_then_hr");
    expect(configuredEval.lateClassificationMode).toBe("convertible_after_grace");
    expect(configuredEval.flags.map((f) => f.code)).toEqual(
      expect.arrayContaining([
        "PERMISSION_MONTHLY_COUNT_EXCEEDED",
        "PERMISSION_MAX_DURATION_EXCEEDED",
        "PERMISSION_MONTHLY_HOURS_EXCEEDED",
        "PERMISSION_ADVANCE_NOTICE_REQUIRED",
      ])
    );

    // Emergency permission satisfies advance_required_except_emergency without notice flag
    const emergencyEval = evaluatePermissionRequest({
      durationMinutes: 60,
      permissionDate: "2026-12-04",
      permissionType: "emergency",
      existingMonthCount: 0,
      existingMonthMinutes: 0,
      todayDate: "2026-12-04",
      config: configured,
    });
    expect(emergencyEval.flags.some((f) => f.code === "PERMISSION_ADVANCE_NOTICE_REQUIRED")).toBe(
      false
    );
  });
});
