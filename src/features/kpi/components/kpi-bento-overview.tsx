"use client";

import * as React from "react";
import {
  Target,
  Clock,
  CheckSquare,
  ArrowUpRight,
  Download,
  TrendingUp,
  AlertTriangle,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface HistoryPeriod {
  label?: string;
  from?: string;
  to?: string;
  overallScore?: number | null;
  attendanceScore?: number | null;
  hoursScore?: number | null;
  tasksScore?: number | null;
}

interface HoursBreakdown {
  workedMinutes?: number;
  effectiveMinutes?: number;
  targetMinutes?: number;
  hasAbnormalHours?: boolean;
  hasUnclosedSessions?: boolean;
  anomalyFlags?: string[];
}

interface KpiBentoOverviewProps {
  overallScore: number | null;
  overallTarget: number;
  trend: number | null;
  previousPeriodComparable: boolean;
  previousPeriodLabel: string;
  periodLabel: string;
  currentMetrics: any;
  hoursBreakdown?: HoursBreakdown | null;
  historyPeriods?: HistoryPeriod[];
  onExportCsv: () => void;
  exportDisabled?: boolean;
  onOpenMetric: (key: string, label: string) => void;
}

function clampPct(val: number | null | undefined): number {
  if (val == null || !Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const cx = (p0.x + p1.x) / 2;
    d += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
  }
  return d;
}

export function KpiBentoOverview({
  overallScore,
  overallTarget,
  trend,
  previousPeriodComparable,
  previousPeriodLabel,
  periodLabel,
  currentMetrics,
  hoursBreakdown,
  historyPeriods = [],
  onExportCsv,
  exportDisabled = false,
  onOpenMetric,
}: KpiBentoOverviewProps) {
  const [hoveredIdx, setHoveredIdx] = React.useState<number | null>(null);

  const onTimeVal = currentMetrics?.on_time_check_in_rate?.value ?? null;
  const daysPresentVal = currentMetrics?.days_worked_vs_expected?.value ?? null;
  const tasksCompletedVal = currentMetrics?.tasks_completed_vs_assigned?.value ?? null;
  const taskOnTimeVal = currentMetrics?.task_on_time_rate?.value ?? null;

  const onTimePct = clampPct(onTimeVal);
  const daysPresentPct = clampPct(daysPresentVal);
  const tasksCompletedPct = clampPct(tasksCompletedVal);
  const taskOnTimePct = clampPct(taskOnTimeVal);

  // Extract counts from authoritative displayValue strings (matching KpiHeroCard)
  const daysMatch = currentMetrics?.days_worked_vs_expected?.displayValue?.match(
    /([\d.]+)\s+of\s+([\d.]+)/
  );
  const workedDays = daysMatch ? parseFloat(daysMatch[1]) : null;
  const expectedDays = daysMatch ? parseFloat(daysMatch[2]) : null;

  const taskMatch = currentMetrics?.tasks_completed_vs_assigned?.displayValue?.match(
    /(\d+)\s*\/\s*(\d+)/
  );
  const doneTasks = taskMatch ? parseInt(taskMatch[1], 10) : null;
  const totalTasks = taskMatch ? parseInt(taskMatch[2], 10) : null;

  const workedHours =
    Math.round(
      ((hoursBreakdown?.effectiveMinutes ?? hoursBreakdown?.workedMinutes ?? 0) / 60) * 10
    ) / 10;
  const targetHours =
    Math.round(((hoursBreakdown?.targetMinutes ?? 0) / 60) * 10) / 10;
  const currentHoursPct =
    targetHours > 0 ? clampPct((workedHours / targetHours) * 100) : 0;

  const attendanceScore =
    onTimeVal != null && daysPresentVal != null
      ? Math.round((onTimePct + daysPresentPct) / 2)
      : onTimeVal != null
      ? onTimePct
      : daysPresentVal != null
      ? daysPresentPct
      : null;

  const trendText =
    previousPeriodComparable && trend != null
      ? `${trend >= 0 ? "+" : ""}${Math.round(trend)}% vs ${previousPeriodLabel}`
      : overallScore == null
      ? "Insufficient data"
      : `Target ${overallTarget}%`;

  // Use real multi-period history from /api/kpi/history, keeping the latest period synced with live kpiData
  const chartPeriods = React.useMemo(() => {
    const periods = historyPeriods.slice(-6);
    if (periods.length > 0) {
      return periods.map((p, i) => {
        const isLatest = i === periods.length - 1;
        return {
          label: p.label || `P${i + 1}`,
          overall: isLatest && overallScore != null
            ? clampPct(overallScore)
            : p.overallScore != null
            ? clampPct(p.overallScore)
            : null,
          attendance: isLatest && attendanceScore != null
            ? attendanceScore
            : p.attendanceScore != null
            ? clampPct(p.attendanceScore)
            : null,
          task: isLatest && tasksCompletedVal != null
            ? tasksCompletedPct
            : p.tasksScore != null
            ? clampPct(p.tasksScore)
            : null,
          hoursPct: isLatest && targetHours > 0
            ? currentHoursPct
            : p.hoursScore != null
            ? clampPct(p.hoursScore)
            : null,
        };
      });
    }
    return [
      {
        label: "Current",
        overall: overallScore != null ? clampPct(overallScore) : null,
        attendance: attendanceScore,
        task: tasksCompletedVal != null ? tasksCompletedPct : null,
        hoursPct: targetHours > 0 ? currentHoursPct : null,
      },
    ];
  }, [
    historyPeriods,
    overallScore,
    attendanceScore,
    tasksCompletedVal,
    tasksCompletedPct,
    targetHours,
    currentHoursPct,
  ]);

  // Smooth SVG trend coordinates (viewBox 440 x 135)
  const svgWidth = 440;
  const svgHeight = 135;
  const padX = 24;
  const padY = 18;
  const innerW = svgWidth - padX * 2;
  const innerH = svgHeight - padY * 2;

  const overallPoints = chartPeriods.map((p, idx) => {
    const x =
      chartPeriods.length === 1
        ? svgWidth / 2
        : padX + (idx / (chartPeriods.length - 1)) * innerW;
    const val = p.overall ?? 0;
    const y = padY + ((100 - val) / 100) * innerH;
    return { x, y, val, hasData: p.overall != null, label: p.label };
  });

  const attendancePoints = chartPeriods.map((p, idx) => {
    const x =
      chartPeriods.length === 1
        ? svgWidth / 2
        : padX + (idx / (chartPeriods.length - 1)) * innerW;
    const val = p.attendance ?? 0;
    const y = padY + ((100 - val) / 100) * innerH;
    return { x, y, val, hasData: p.attendance != null, label: p.label };
  });

  const overallPath = buildSmoothPath(overallPoints);
  const attendancePath = buildSmoothPath(attendancePoints);

  const activePointIdx =
    hoveredIdx != null && hoveredIdx < overallPoints.length
      ? hoveredIdx
      : overallPoints.length - 1;
  const activePoint = overallPoints[activePointIdx];

  const rankedMetrics = [
    {
      rank: "01",
      key: "on_time_check_in_rate",
      label: "On-Time Check-In Rate",
      pct: onTimePct,
      hasData: onTimeVal != null,
      accent: "lime" as const,
    },
    {
      rank: "02",
      key: "days_worked_vs_expected",
      label: "Days Present vs Expected",
      pct: daysPresentPct,
      hasData: daysPresentVal != null,
      accent: "mint" as const,
    },
    {
      rank: "03",
      key: "tasks_completed_vs_assigned",
      label: "Tasks Completed",
      pct: tasksCompletedPct,
      hasData: tasksCompletedVal != null,
      accent: "lime" as const,
    },
    {
      rank: "04",
      key: "task_on_time_rate",
      label: "Task On-Time Delivery",
      pct: taskOnTimePct,
      hasData: taskOnTimeVal != null,
      accent: "mint" as const,
    },
  ];

  return (
    <div className="space-y-4">
      {/* Row 1: Summary Black Tiles (7 cols) + Hours Stacked Bar Card (5 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Top-Left Summary Card */}
        <div className="xl:col-span-7 bg-white rounded-2xl border border-[#E6E6E6] p-5 flex flex-col justify-between gap-4 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold text-black tracking-tight">
                Performance Snapshot
              </h2>
              <p className="text-xs text-[#666] mt-0.5">{periodLabel}</p>
            </div>
            <button
              type="button"
              onClick={onExportCsv}
              disabled={exportDisabled}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#E6E6E6] bg-white hover:bg-[#F5F5F5] text-xs font-bold text-black cursor-pointer disabled:opacity-50 transition-colors"
            >
              <span>Export</span>
              <Download className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Tile 1: Overall Score */}
            <div className="rounded-2xl bg-[#D8FF48] p-1 flex flex-col justify-between">
              <div className="rounded-xl bg-[#0B0B0C] text-white p-3.5 flex flex-col justify-between gap-3 flex-1">
                <div className="flex items-start justify-between">
                  <div className="w-8 h-8 rounded-full bg-white text-black flex items-center justify-center shrink-0">
                    <Target className="w-4 h-4" />
                  </div>
                  <ArrowUpRight className="w-3.5 h-3.5 text-white/60" />
                </div>
                <div>
                  <div className="text-2xl font-extrabold tracking-tight tabular-nums">
                    {overallScore != null ? `${Math.round(overallScore)}%` : "--"}
                  </div>
                  <div className="text-[11px] font-medium text-white/70 mt-0.5">
                    Overall Score
                  </div>
                </div>
              </div>
              <div className="px-2.5 py-1.5 text-[11px] font-bold text-black truncate text-center">
                {trendText}
              </div>
            </div>

            {/* Tile 2: Attendance & Punctuality */}
            <button
              type="button"
              onClick={() => onOpenMetric("days_worked_vs_expected", "Days present")}
              className="text-left rounded-2xl bg-[#72E0B2] p-1 flex flex-col justify-between cursor-pointer hover:opacity-95 transition-opacity"
            >
              <div className="rounded-xl bg-[#0B0B0C] text-white p-3.5 flex flex-col justify-between gap-3 flex-1 w-full">
                <div className="flex items-start justify-between">
                  <div className="w-8 h-8 rounded-full bg-white text-black flex items-center justify-center shrink-0">
                    <Clock className="w-4 h-4" />
                  </div>
                  <ArrowUpRight className="w-3.5 h-3.5 text-white/60" />
                </div>
                <div>
                  <div className="text-2xl font-extrabold tracking-tight tabular-nums">
                    {attendanceScore != null ? `${attendanceScore}%` : "--"}
                  </div>
                  <div className="text-[11px] font-medium text-white/70 mt-0.5">
                    Attendance
                  </div>
                </div>
              </div>
              <div className="px-2.5 py-1.5 text-[11px] font-bold text-black truncate text-center w-full">
                {workedDays != null && expectedDays != null
                  ? `${workedDays}/${expectedDays} days present`
                  : daysPresentVal != null
                  ? `${daysPresentPct}% present`
                  : "No shift days yet"}
              </div>
            </button>

            {/* Tile 3: Task Delivery */}
            <button
              type="button"
              onClick={() => onOpenMetric("tasks_completed_vs_assigned", "Tasks completed")}
              className="text-left rounded-2xl bg-[#D8FF48] p-1 flex flex-col justify-between cursor-pointer hover:opacity-95 transition-opacity"
            >
              <div className="rounded-xl bg-[#0B0B0C] text-white p-3.5 flex flex-col justify-between gap-3 flex-1 w-full">
                <div className="flex items-start justify-between">
                  <div className="w-8 h-8 rounded-full bg-white text-black flex items-center justify-center shrink-0">
                    <CheckSquare className="w-4 h-4" />
                  </div>
                  <ArrowUpRight className="w-3.5 h-3.5 text-white/60" />
                </div>
                <div>
                  <div className="text-2xl font-extrabold tracking-tight tabular-nums">
                    {tasksCompletedVal != null ? `${tasksCompletedPct}%` : "--"}
                  </div>
                  <div className="text-[11px] font-medium text-white/70 mt-0.5">
                    Task Delivery
                  </div>
                </div>
              </div>
              <div className="px-2.5 py-1.5 text-[11px] font-bold text-black truncate text-center w-full">
                {doneTasks != null && totalTasks != null
                  ? `${doneTasks}/${totalTasks} completed`
                  : tasksCompletedVal != null
                  ? `${tasksCompletedPct}% completed`
                  : "No tasks assigned"}
              </div>
            </button>
          </div>
        </div>

        {/* Top-Right: Hours & Attendance Stacked Bar Card */}
        <div className="xl:col-span-5 bg-white rounded-2xl border border-[#E6E6E6] p-5 flex flex-col justify-between gap-4 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-extrabold text-black tracking-tight">
              Hours & Attendance
            </h2>
            <span className="text-[11px] font-semibold text-[#666]">
              Target attainment
            </span>
          </div>

          <div className="flex items-end justify-between gap-2.5 h-28 px-2 pt-2">
            {chartPeriods.map((p, idx) => {
              const pct = p.hoursPct ?? 0;
              const workedH = p.hoursPct != null ? Math.max(8, Math.min(92, pct)) : 0;
              const remainingH = p.hoursPct != null ? Math.max(8, 100 - workedH) : 100;
              return (
                <div
                  key={`${p.label}-${idx}`}
                  className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end"
                >
                  <div className="w-4 sm:w-5 rounded-md overflow-hidden flex flex-col justify-end h-full bg-[#F3F4F6]">
                    {p.hoursPct != null ? (
                      <>
                        <div
                          className="w-full bg-[#5BC49B] transition-all"
                          style={{ height: `${remainingH}%` }}
                          title={`${p.label}: ${pct}% of target hours`}
                        />
                        <div
                          className="w-full bg-[#D8FF48] transition-all"
                          style={{ height: `${workedH}%` }}
                          title={`${p.label}: ${pct}% worked`}
                        />
                      </>
                    ) : (
                      <div className="w-full bg-[#E5E7EB] h-2" title={`${p.label}: No data`} />
                    )}
                  </div>
                  <span className="text-[10px] font-medium text-[#808080] truncate max-w-full">
                    {p.label}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-3 pt-3 border-t border-[#F0F0F0]">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#666]">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#D8FF48] border border-black/10" />
                <span>Worked Hours</span>
              </div>
              <div className="text-sm font-extrabold text-black mt-0.5 tabular-nums">
                {workedHours}h
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#666]">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#5BC49B]" />
                <span>Expected Hours</span>
              </div>
              <div className="text-sm font-extrabold text-black mt-0.5 tabular-nums">
                {targetHours}h
              </div>
            </div>
          </div>
          {hoursBreakdown?.anomalyFlags && hoursBreakdown.anomalyFlags.length > 0 && (
            <button
              type="button"
              onClick={() => onOpenMetric("worked_hours_vs_target", "Worked Hours vs Target")}
              className="w-full text-left px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-[11px] font-medium flex items-start gap-2 hover:bg-amber-100/70 transition-colors cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{hoursBreakdown.anomalyFlags[0]}</span>
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Lime Comparison Card (5 cols) + Smooth Dual-Line Trend Chart (7 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Middle-Left: Vibrant Lime Accent Card */}
        <div className="xl:col-span-5 rounded-2xl bg-[#D8FF48] p-5 flex flex-col justify-between gap-4 relative overflow-hidden shadow-xs">
          <div className="flex items-center justify-between relative z-10">
            <div>
              <h2 className="text-base font-extrabold text-black tracking-tight">
                Reliability Balance
              </h2>
              <p className="text-xs font-medium text-black/70 mt-0.5">
                Attendance vs Task Delivery
              </p>
            </div>
          </div>

          <div className="flex items-end justify-between gap-3 h-28 px-1 relative z-10">
            {chartPeriods.map((p, idx) => (
              <div
                key={`bal-${p.label}-${idx}`}
                className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end"
              >
                <div className="flex items-end gap-1 h-full">
                  <div
                    className={cn(
                      "w-2.5 sm:w-3 rounded-t-sm transition-all",
                      p.attendance != null ? "bg-[#0B0B0C]" : "bg-black/15"
                    )}
                    style={{ height: `${p.attendance != null ? Math.max(10, p.attendance) : 6}%` }}
                    title={`${p.label} Attendance: ${p.attendance != null ? `${p.attendance}%` : "No data"}`}
                  />
                  <div
                    className={cn(
                      "w-2.5 sm:w-3 rounded-t-sm transition-all",
                      p.task != null ? "bg-[#5BC49B]" : "bg-black/15"
                    )}
                    style={{ height: `${p.task != null ? Math.max(10, p.task) : 6}%` }}
                    title={`${p.label} Tasks: ${p.task != null ? `${p.task}%` : "No data"}`}
                  />
                </div>
                <span className="text-[10px] font-semibold text-black/75 truncate max-w-full">
                  {p.label}
                </span>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-5 pt-2 border-t border-black/10 relative z-10">
            <div className="flex items-center gap-1.5 text-xs font-bold text-black">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#0B0B0C]" />
              <span>Attendance</span>
            </div>
            <div className="flex items-center gap-1.5 text-xs font-bold text-black">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#5BC49B]" />
              <span>Tasks</span>
            </div>
          </div>
        </div>

        {/* Middle-Right: Smooth Dual-Line Trend Chart */}
        <div className="xl:col-span-7 bg-white rounded-2xl border border-[#E6E6E6] p-5 flex flex-col justify-between gap-3 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-black" />
              <h2 className="text-base font-extrabold text-black tracking-tight">
                Performance Trend
              </h2>
            </div>
            {activePoint && (
              <span className="px-2.5 py-1 rounded-full bg-[#0B0B0C] text-white text-xs font-bold tabular-nums">
                {activePoint.label}: {activePoint.hasData ? `${activePoint.val}%` : "No data"}
              </span>
            )}
          </div>

          <div className="w-full relative">
            <svg
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="w-full h-36 overflow-visible"
              role="img"
              aria-label="Performance score trend chart"
            >
              {[25, 50, 75, 100].map((tick) => {
                const y = padY + ((100 - tick) / 100) * innerH;
                return (
                  <g key={tick}>
                    <line
                      x1={padX}
                      x2={svgWidth - padX}
                      y1={y}
                      y2={y}
                      stroke="#F0F0F0"
                      strokeWidth="1"
                    />
                    <text
                      x={4}
                      y={y + 3}
                      fontSize="9"
                      fill="#9CA3AF"
                      fontWeight="600"
                    >
                      {tick}
                    </text>
                  </g>
                );
              })}

              {attendancePath && (
                <path
                  d={attendancePath}
                  fill="none"
                  stroke="#5BC49B"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              )}
              {overallPath && (
                <path
                  d={overallPath}
                  fill="none"
                  stroke="#B8E600"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
              )}

              {overallPoints.map((pt, idx) => (
                <g
                  key={`pt-${idx}`}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                >
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={idx === activePointIdx ? 5.5 : 3.5}
                    fill={
                      !pt.hasData
                        ? "#D1D5DB"
                        : idx === activePointIdx
                        ? "#0B0B0C"
                        : "#B8E600"
                    }
                    stroke="#FFFFFF"
                    strokeWidth="2"
                  />
                  <text
                    x={pt.x}
                    y={svgHeight - 2}
                    textAnchor="middle"
                    fontSize="10"
                    fill="#6B7280"
                    fontWeight="600"
                  >
                    {pt.label}
                  </text>
                </g>
              ))}
            </svg>
          </div>

          <div className="flex items-center gap-5 pt-2 border-t border-[#F0F0F0]">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#4D4D4D]">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#B8E600]" />
              <span>Overall Score</span>
            </div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#4D4D4D]">
              <span className="w-2.5 h-2.5 rounded-xs bg-[#5BC49B]" />
              <span>Attendance Score</span>
            </div>
          </div>
        </div>
      </div>

      {/* Row 3: Ranked Metrics Breakdown Table */}
      <div className="bg-white rounded-2xl border border-[#E6E6E6] p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-extrabold text-black tracking-tight">
              Key Metrics Breakdown
            </h2>
            <p className="text-xs text-[#666]">
              Click any metric to inspect daily logs and calculations
            </p>
          </div>
        </div>

        <div className="divide-y divide-[#F2F2F2]">
          <div className="grid grid-cols-12 text-[11px] font-bold uppercase tracking-wider text-[#808080] pb-2">
            <span className="col-span-1">#</span>
            <span className="col-span-5 sm:col-span-4">Metric</span>
            <span className="col-span-4 sm:col-span-5">Progress</span>
            <span className="col-span-2 text-right">Score</span>
          </div>

          {rankedMetrics.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => onOpenMetric(m.key, m.label)}
              className="w-full grid grid-cols-12 items-center py-3 text-left hover:bg-[#FAFAFA] rounded-lg px-1 -mx-1 transition-colors cursor-pointer"
            >
              <span className="col-span-1 text-xs font-bold text-[#808080] tabular-nums">
                {m.rank}
              </span>
              <span className="col-span-5 sm:col-span-4 text-xs sm:text-sm font-bold text-black truncate pr-2">
                {m.label}
              </span>
              <div className="col-span-4 sm:col-span-5 pr-3">
                <div className="w-full h-2 rounded-full bg-[#F1F2F4] overflow-hidden">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      m.accent === "lime" ? "bg-[#D8FF48]" : "bg-[#5BC49B]"
                    )}
                    style={{ width: `${m.hasData ? m.pct : 0}%` }}
                  />
                </div>
              </div>
              <div className="col-span-2 flex justify-end">
                <span className="px-2.5 py-0.5 rounded-full bg-[#0B0B0C] text-white text-xs font-bold tabular-nums">
                  {m.hasData ? `${m.pct}%` : "--"}
                </span>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
