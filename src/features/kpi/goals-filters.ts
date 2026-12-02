export type NormalizedGoalStatus = "not_started" | "on_track" | "at_risk" | "done";
export type GoalStatusFilter = "all" | NormalizedGoalStatus;

export const GOAL_STATUS_FILTERS: Array<{
  key: NormalizedGoalStatus;
  label: string;
}> = [
  { key: "not_started", label: "Not started" },
  { key: "on_track", label: "On track" },
  { key: "at_risk", label: "At risk" },
  { key: "done", label: "Completed" },
];

export function normalizeGoalStatus(rawStatus: unknown): NormalizedGoalStatus {
  const cleaned = String(rawStatus || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

  if (cleaned === "on_track" || cleaned === "ontrack") return "on_track";
  if (cleaned === "at_risk" || cleaned === "atrisk") return "at_risk";
  if (cleaned === "done" || cleaned === "completed" || cleaned === "complete") return "done";
  return "not_started";
}

export function computeGoalStatusCounts<T extends { status?: string | null }>(goals: T[]) {
  const counts: Record<NormalizedGoalStatus, number> = {
    not_started: 0,
    on_track: 0,
    at_risk: 0,
    done: 0,
  };

  for (const goal of goals || []) {
    counts[normalizeGoalStatus(goal?.status)]++;
  }

  return counts;
}

export function filterGoalsByStatus<T extends { status?: string | null }>(
  goals: T[],
  filter: GoalStatusFilter
): T[] {
  if (!filter || filter === "all") return goals || [];
  return (goals || []).filter((goal) => normalizeGoalStatus(goal?.status) === filter);
}
