import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

const { mockGoals } = vi.hoisted(() => ({
  mockGoals: [
    { id: "g1", title: "Complete AWS certification", status: "not_started", note: "Due Q1" },
    { id: "g2", title: "Ship automated payroll checks", status: "on_track", note: "Sprint 2" },
    { id: "g3", title: "Resolve legacy timeout alerts", status: "At risk", note: "Needs profiling" },
    { id: "g4", title: "Publish onboarding playbook", status: "done", note: "Reviewed by HR" },
  ],
}));

vi.mock("@/lib/features", () => ({
  FEATURES: { KPI: true },
  isKpiEnabledForUser: () => true,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => ({ get: () => null }),
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useAppSession: () => ({ userId: "admin-1", userRole: "admin", isLoaded: true }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: any[] }) => {
    const key = queryKey?.[0];
    if (key === "kpi-goals") {
      return { data: { goals: mockGoals }, isLoading: false, refetch: vi.fn() };
    }
    if (key === "kpi-reviews") {
      return { data: { reviews: [] }, isLoading: false, refetch: vi.fn() };
    }
    if (key === "kpi-self-review") {
      return { data: { selfReview: null, canEdit: true, hasManagerReview: false }, isLoading: false, refetch: vi.fn() };
    }
    if (key === "kpi-dashboard") {
      return {
        data: { current: { metrics: {} }, previous: { metrics: {} }, scopedEmployees: [] },
        isLoading: false,
        refetch: vi.fn(),
      };
    }
    return { data: null, isLoading: false, refetch: vi.fn() };
  },
  useMutation: () => ({ isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() }),
}));

vi.mock("@/features/kpi/components/kpi-toolbar", () => ({
  KpiToolbar: ({ onTabChange }: { onTabChange: (tab: any) => void }) => (
    <button type="button" onClick={() => onTabChange("reviews_and_goals")}>
      Open Reviews and goals
    </button>
  ),
}));

vi.mock("@/features/kpi/components/kpi-hero-card", () => ({ KpiHeroCard: () => null }));
vi.mock("@/features/kpi/components/kpi-category-section", () => ({ KpiCategorySection: () => null }));
vi.mock("@/features/kpi/components/kpi-next-actions-card", () => ({ KpiNextActionsCard: () => null }));
vi.mock("@/features/kpi/components/kpi-compact-summary-lines", () => ({ KpiCompactSummaryLines: () => null }));
vi.mock("@/features/kpi/components/kpi-detail-drawer", () => ({ KpiDetailDrawer: () => null }));
vi.mock("@/features/kpi/components/kpi-team-overview", () => ({ KpiTeamOverview: () => null }));
vi.mock("@/features/kpi/components/kpi-calculation-footer", () => ({ KpiCalculationFooter: () => null }));

import KpiPage from "@/app/kpi/page";
import {
  computeGoalStatusCounts,
  filterGoalsByStatus,
  normalizeGoalStatus,
} from "@/features/kpi/goals-filters";

describe("KPI Goals & Milestones status filter buttons", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ departments: [] }),
    }) as any;
  });

  afterEach(() => {
    cleanup();
  });

  it("normalizes varied goal status strings and filters accurately", () => {
    expect(normalizeGoalStatus("Not started")).toBe("not_started");
    expect(normalizeGoalStatus("on track")).toBe("on_track");
    expect(normalizeGoalStatus("At Risk")).toBe("at_risk");
    expect(normalizeGoalStatus("Completed")).toBe("done");

    expect(computeGoalStatusCounts(mockGoals)).toEqual({
      not_started: 1,
      on_track: 1,
      at_risk: 1,
      done: 1,
    });

    expect(filterGoalsByStatus(mockGoals, "at_risk").map((g) => g.id)).toEqual(["g3"]);
    expect(filterGoalsByStatus(mockGoals, "all")).toHaveLength(4);
  });

  it("filters rendered goals when clicking Not started, On track, At risk, and Completed and toggles back to all", () => {
    render(<KpiPage />);

    fireEvent.click(screen.getByRole("button", { name: "Open Reviews and goals" }));

    // Initially all 4 goals are visible
    expect(screen.getByText("Complete AWS certification")).toBeInTheDocument();
    expect(screen.getByText("Ship automated payroll checks")).toBeInTheDocument();
    expect(screen.getByText("Resolve legacy timeout alerts")).toBeInTheDocument();
    expect(screen.getByText("Publish onboarding playbook")).toBeInTheDocument();

    const notStartedBtn = screen.getByRole("button", { name: /Not started:/i });
    const onTrackBtn = screen.getByRole("button", { name: /On track:/i });
    const atRiskBtn = screen.getByRole("button", { name: /At risk:/i });
    const completedBtn = screen.getByRole("button", { name: /Completed:/i });
    const allBtn = screen.getByRole("button", { name: /All:/i });

    // Filter to At risk
    fireEvent.click(atRiskBtn);
    expect(atRiskBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Resolve legacy timeout alerts")).toBeInTheDocument();
    expect(screen.queryByText("Complete AWS certification")).not.toBeInTheDocument();

    // Filter to On track
    fireEvent.click(onTrackBtn);
    expect(onTrackBtn).toHaveAttribute("aria-pressed", "true");
    expect(atRiskBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Ship automated payroll checks")).toBeInTheDocument();
    expect(screen.queryByText("Resolve legacy timeout alerts")).not.toBeInTheDocument();

    // Toggle active filter button off -> shows all goals again
    fireEvent.click(onTrackBtn);
    expect(onTrackBtn).toHaveAttribute("aria-pressed", "false");
    expect(allBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Complete AWS certification")).toBeInTheDocument();
    expect(screen.getByText("Publish onboarding playbook")).toBeInTheDocument();

    // Filter to Completed, then click All to reset
    fireEvent.click(completedBtn);
    expect(screen.getByText("Publish onboarding playbook")).toBeInTheDocument();
    expect(screen.queryByText("Complete AWS certification")).not.toBeInTheDocument();

    fireEvent.click(notStartedBtn);
    expect(screen.getByText("Complete AWS certification")).toBeInTheDocument();
    expect(screen.queryByText("Publish onboarding playbook")).not.toBeInTheDocument();

    fireEvent.click(allBtn);
    expect(screen.getByText("Complete AWS certification")).toBeInTheDocument();
    expect(screen.getByText("Publish onboarding playbook")).toBeInTheDocument();
  });
});
