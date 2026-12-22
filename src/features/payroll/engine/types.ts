export type PayrollDivisorMode =
  | "24_days"
  | "30_days"
  | "calendar_days"
  | "scheduled_working_days";

export type PayrollRoundingMode =
  | "nearest_integer"
  | "half_up_2dp"
  | "floor_integer"
  | "ceil_integer";

export type PayrollLeaveCode = "CL" | "SL" | "EL" | "LOP";

export type PayrollSaturdayRule = "working" | "all_off" | "second_and_fourth_off";

export type PayrollWeeklyOffWorkRule =
  | "exclude_from_payable"
  | "count_as_extra_day"
  | "overtime_1_5x";

export type KpiIncentiveMode = "fixed_bonus" | "percent_of_salary" | "slab_bonus";
export type KpiEvaluationPeriod = "payroll_month" | "previous_month";
export type KpiIncompleteHandling = "skip_incentive" | "flag_for_review";

export interface KpiIncentiveSlab {
  minScore: number;
  bonusAmount?: number;
  percentOfSalary?: number;
}

export interface KpiIncentiveConfig {
  /** Strictly opt-in (false by default per organization). */
  enabled: boolean;
  mode: KpiIncentiveMode;
  minScoreThreshold: number;
  maxIncentiveCap: number | null;
  maxPercentOfPayableSalary?: number | null;
  prorateByAttendance?: boolean;
  fixedBonusAmount?: number;
  percentOfMonthlySalary?: number;
  slabs?: KpiIncentiveSlab[];
  eligibleCategories?: string[];
  evaluationPeriod: KpiEvaluationPeriod;
  incompleteKpiHandling: KpiIncompleteHandling;
}

export interface PayrollKpiSnapshotInput {
  employeeId: string;
  employmentCategory?: string | null;
  evaluationMonthKey: string;
  periodFrom: string;
  periodTo: string;
  overallScore: number | null;
  dataStatus?: "complete" | "partial" | "insufficient" | "unavailable";
  unavailableSources?: string[];
  manualOverrideAmount?: number | null;
  manualOverrideReason?: string | null;
  manualOverrideActorId?: string | null;
}

export interface PayrollKpiIncentiveSummary {
  enabled: boolean;
  applied: boolean;
  incentiveAmount: number;
  scoreUsed: number | null;
  minScoreThreshold: number;
  mode: KpiIncentiveMode;
  evaluationMonthKey: string;
  dataStatus: string;
  eligibleCategory: string;
  isOverridden: boolean;
  overrideReason?: string | null;
  formulaNote: string;
}

export interface PayrollPolicyConfig {
  policyVersion: string;
  timezone: string;
  /** 0 = Sunday ... 6 = Saturday. Saturdays (6) are working days unless included here or declared a holiday. */
  weeklyOffDays: number[];
  saturdayRule?: PayrollSaturdayRule;
  divisorMode: PayrollDivisorMode;
  customDivisorDays?: number | null;
  effectiveFrom?: string | null;
  weeklyOffWorkRule?: PayrollWeeklyOffWorkRule;
  roundingMode: PayrollRoundingMode;
  /** 1..28 = day of following month; 0 = last working day of payroll month. Default: 7. */
  payoutDayOfMonth?: number;
  payoutNonWorkingAdjustment?: "previous_working_day" | "next_working_day";
  kpiIncentiveConfig?: KpiIncentiveConfig;
}

export interface PayrollEmployeeInput {
  id: string;
  full_name: string;
  email?: string;
  joined_on: string;
  exit_date?: string | null;
  status?: string;
  timezone?: string | null;
  expected_office_days?: number[] | null;
  employment_category?: string | null;
  designation?: string | null;
}

export interface PayrollEarningsComponent {
  code: string;
  label: string;
  amount: number;
  prorate?: boolean;
}

export interface PayrollDeductionComponent {
  code: string;
  label: string;
  amount: number;
}

export interface PayrollSalaryProfileInput {
  id: string;
  employee_id: string;
  monthly_salary: number;
  earnings?: PayrollEarningsComponent[];
  fixed_deductions?: PayrollDeductionComponent[];
  effective_from?: string | null;
  effective_to?: string | null;
}

export interface PayrollAttendanceDayInput {
  id?: string;
  work_date: string;
  status: string;
  total_minutes?: number;
  locked?: boolean;
  has_open_session?: boolean;
}

export interface PayrollRegularizationInput {
  id: string;
  work_date: string;
  status: string;
  resolved_status?: "present" | "half_day" | "absent";
  requested_minutes?: number;
}

export interface PayrollLeaveRequestInput {
  id: string;
  leave_type_code: string;
  is_paid?: boolean;
  start_date: string;
  end_date: string;
  day_part?: "full" | "first_half" | "second_half";
  total_days?: number;
  status: string;
}

export interface PayrollLeaveBalanceInput {
  id?: string;
  leave_type_code: string;
  allocated: number;
  used: number;
  carried_forward?: number;
  adjusted?: number;
  /** Prior approved usage already reflected before the target payroll month (e.g. from earlier months). */
  prior_used_before_month?: number;
}

export interface PayrollHolidayInput {
  id: string;
  date: string;
  name: string;
  is_active?: boolean;
  is_paid?: boolean;
}

export interface PayrollCalendarSummary {
  monthKey: string;
  timezone: string;
  monthStart: string;
  monthEnd: string;
  calendarDays: number;
  allDates: string[];
  sundayDates: string[];
  weeklyOffDates: string[];
  holidayDates: string[];
  /** Union of weeklyOffDates and declared paid holidayDates (so a Sunday holiday counts once). */
  uniquePaidNonWorkingDates: string[];
  scheduledWorkingDates: string[];
  scheduledWorkingDays: number;
  eligibleWindowStart: string | null;
  eligibleWindowEnd: string | null;
  eligibleCalendarDates: string[];
  eligiblePaidNonWorkingDates: string[];
  eligibleWorkingDates: string[];
  eligibleWorkingDays: number;
  holidaySourceIds: string[];
  todayInOrgTz: string;
  asOfDate: string;
  evaluationWindowEnd: string | null;
  isOpenPeriod: boolean;
  isFuturePeriod: boolean;
}

export interface PayrollDayReconciliation {
  date: string;
  isScheduledWorkingDay: boolean;
  isPaidNonWorkingDay: boolean;
  isEligibleDay: boolean;
  attendanceStatus: string;
  workedFraction: number;
  paidLeaveFraction: number;
  unpaidFraction: number;
  unresolvedFraction?: number;
  payableFraction: number;
  leaveBreakdown: {
    cl: number;
    sl: number;
    el: number;
    lop: number;
  };
  sourceIds: {
    attendanceId?: string;
    regularizationIds: string[];
    leaveRequestIds: string[];
    holidayIds: string[];
  };
  notes: string[];
}

export interface PayrollQuotaStatus {
  code: "CL" | "SL" | "EL";
  annualEntitled: number;
  priorUsed: number;
  availableEnteringMonth: number;
  requestedInMonth: number;
  redeemedInMonth: number;
  uncoveredExcess: number;
  remainingAfterMonth: number;
  sourceBalanceId?: string;
}

export type PayrollExceptionCode =
  | "MISSING_ATTENDANCE"
  | "CONFLICTING_ATTENDANCE"
  | "PENDING_LEAVE"
  | "CONFLICTING_LEAVE"
  | "MISSING_SALARY_PROFILE"
  | "INVALID_POLICY"
  | "ZERO_SCHEDULED_DAYS"
  | "FUTURE_PERIOD_BLOCKED"
  | "KPI_DATA_INCOMPLETE";

export interface PayrollException {
  code: PayrollExceptionCode;
  severity: "blocking" | "warning";
  date?: string;
  message: string;
  sourceIds: string[];
}

export interface PayrollCalculationInput {
  monthKey: string;
  employee: PayrollEmployeeInput;
  salaryProfile: PayrollSalaryProfileInput | null;
  /** Optional dated salary segments for mid-month salary revisions (matched against effective_from..effective_to). */
  salarySegments?: PayrollSalaryProfileInput[];
  attendanceDays: PayrollAttendanceDayInput[];
  regularizations?: PayrollRegularizationInput[];
  leaveRequests: PayrollLeaveRequestInput[];
  leaveBalances: PayrollLeaveBalanceInput[];
  holidays: PayrollHolidayInput[];
  policy?: Partial<PayrollPolicyConfig>;
  /** Optional KPI snapshot used ONLY when policy.kpiIncentiveConfig.enabled is true. */
  kpiSnapshot?: PayrollKpiSnapshotInput | null;
  /** Optional YYYY-MM-DD cutoff override for deterministic evaluation/testing. Defaults to today in org timezone. */
  asOfDate?: string;
}

export interface PayrollCalculationResult {
  employeeId: string;
  monthKey: string;
  policyVersion: string;
  divisorMode: PayrollDivisorMode;
  roundingMode: PayrollRoundingMode;
  calendar: PayrollCalendarSummary;
  dailyReconciliations: PayrollDayReconciliation[];
  quotas: PayrollQuotaStatus[];
  exceptions: PayrollException[];
  hasBlockingExceptions: boolean;
  actualWorkedDays: number;
  weeklyOffWorkedDays: number;
  paidLeaveDays: number;
  unpaidDays: number;
  unresolvedDays?: number;
  payableWorkingDays: number;
  divisorDays: number;
  monthlySalary?: number;
  dailyRate: number;
  payoutDayOfMonth: number;
  expectedPayoutDate: string;
  proratedBaseSalary: number;
  earnings: Array<{ code: string; label: string; amount: number }>;
  deductions: Array<{ code: string; label: string; amount: number }>;
  grossPay: number;
  lopAmount?: number;
  otherDeductionsTotal?: number;
  totalDeductions: number;
  roundingDelta?: number;
  netPay: number;
  kpiIncentive?: PayrollKpiIncentiveSummary | null;
  sourceIds: {
    employeeId: string;
    salaryProfileId: string | null;
    holidayIds: string[];
    leaveRequestIds: string[];
    leaveBalanceIds: string[];
    regularizationIds: string[];
  };
}

export type PayrollOverviewStatus =
  | "Blocked"
  | "Draft"
  | "Preview"
  | "Approved"
  | "Published"
  | "Paid";

export interface PayrollMonthOverviewRow {
  employeeId: string;
  fullName: string;
  department: string;
  designation: string;
  status: PayrollOverviewStatus;
  issueCount: number;
  primaryIssue: string;
  payableDays: number;
  scheduledDays: number;
  eligibleDays?: number;
  netPay: number;
  unresolvedDays: number;
  unpaidDays: number;
  needsReview: boolean;
}
