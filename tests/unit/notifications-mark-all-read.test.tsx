import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextRequest } from "next/server";

// --- Router & Shell mocks ---
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
}));

vi.mock("@/components/shell/app-shell", () => ({
  useAppSession: () => ({
    userId: "user-1",
    userRole: "admin",
    fullName: "Aadhithya Raavanan",
    timezone: "Asia/Kolkata",
    isLoaded: true,
    jobTitleName: "admin",
  }),
}));

vi.mock("@/components/shared/command-palette", () => ({
  CommandPalette: () => null,
}));

const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: any[]) => mockToastSuccess(...args),
    error: (...args: any[]) => mockToastError(...args),
    info: vi.fn(),
  },
}));

vi.mock("@/features/notifications/sound", () => ({
  playNotificationTone: vi.fn(),
}));

// --- Supabase mocks ---
const mockGetSession = vi.fn().mockResolvedValue({
  data: { session: { access_token: "tok-123", user: { id: "user-1" } } },
});
const mockGetUser = vi.fn().mockResolvedValue({
  data: { user: { id: "user-1" } },
});

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: mockGetSession,
      getUser: mockGetUser,
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
    },
    channel: () => ({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn(),
    }),
    removeChannel: vi.fn(),
  }),
}));

// Server route mocks for POST /api/notifications/read
let mockAuthUser: any = { id: "user-1" };
let mockUnreadRows = [
  { id: "n1", user_id: "user-1", title: "N1", body: "Body 1", read_at: null, created_at: "2026-12-01T09:00:00Z", type: "leave" },
  { id: "n2", user_id: "user-1", title: "N2", body: "Body 2", read_at: null, created_at: "2026-12-01T09:01:00Z", type: "task" },
  { id: "n3", user_id: "user-1", title: "N3", body: "Body 3", read_at: null, created_at: "2026-12-01T09:02:00Z", type: "request" },
  { id: "n4", user_id: "user-1", title: "N4", body: "Body 4", read_at: null, created_at: "2026-12-01T09:03:00Z", type: "kpi" },
];

const mockServerAdmin = {
  from: vi.fn(() => ({
    update: vi.fn((payload: any) => {
      let uidFilter: string | null = null;
      const chain: any = {
        eq: vi.fn((col: string, val: string) => {
          if (col === "user_id") uidFilter = val;
          return chain;
        }),
        in: vi.fn(() => chain),
        is: vi.fn(() => chain),
        select: vi.fn(async () => {
          const updated: any[] = [];
          mockUnreadRows = mockUnreadRows.map((r) => {
            if (r.user_id === uidFilter && !r.read_at) {
              updated.push({ id: r.id });
              return { ...r, read_at: payload.read_at };
            }
            return r;
          });
          return { data: updated, error: null };
        }),
      };
      return chain;
    }),
    select: vi.fn(() => {
      let uidFilter: string | null = null;
      const makeResult = async () => ({
        count: mockUnreadRows.filter((r) => r.user_id === uidFilter && !r.read_at).length,
        error: null,
      });
      const chain: any = {
        eq: vi.fn((col: string, val: string) => {
          if (col === "user_id") uidFilter = val;
          return chain;
        }),
        is: vi.fn(() => ({
          then: (resolve: any, reject: any) => makeResult().then(resolve, reject),
          not: vi.fn(makeResult),
        })),
      };
      return chain;
    }),
  })),
};

vi.mock("@/features/notifications/auth", () => ({
  getNotificationAuth: vi.fn(async () => ({
    user: mockAuthUser,
    supabase: mockServerAdmin,
    organizationId: "org-1",
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  isSupabaseAdminConfigured: () => true,
  supabaseAdmin: new Proxy(
    {},
    {
      get(_target, prop) {
        return (mockServerAdmin as any)[prop];
      },
    }
  ),
}));

import { POST as markReadPost } from "@/app/api/notifications/read/route";
import { TopNavBar } from "@/components/shell/top-nav-bar";

describe("POST /api/notifications/read", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthUser = { id: "user-1" };
    mockUnreadRows = [
      { id: "n1", user_id: "user-1", title: "N1", body: "Body 1", read_at: null, created_at: "2026-12-01T09:00:00Z", type: "leave" },
      { id: "n2", user_id: "user-1", title: "N2", body: "Body 2", read_at: null, created_at: "2026-12-01T09:01:00Z", type: "task" },
      { id: "n3", user_id: "user-1", title: "N3", body: "Body 3", read_at: null, created_at: "2026-12-01T09:02:00Z", type: "request" },
      { id: "n4", user_id: "user-1", title: "N4", body: "Body 4", read_at: null, created_at: "2026-12-01T09:03:00Z", type: "kpi" },
    ];
  });

  it("marks all unread notifications as read with read_at and returns unreadCount: 0", async () => {
    const req = new NextRequest("http://localhost:3000/api/notifications/read", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok-123" },
      body: JSON.stringify({ all: true }),
    });

    const res = await markReadPost(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.count).toBe(4);
    expect(json.unreadCount).toBe(0);
    expect(mockUnreadRows.every((r) => r.read_at !== null)).toBe(true);
  });
});

describe("NotificationCenter & TopNavBar Mark all read sync", () => {
  let serverStore: any[];
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    serverStore = [
      { id: "n1", user_id: "user-1", title: "Leave approved", body: "Approved", read_at: null, created_at: "2026-12-01T09:00:00Z", type: "leave", link: "/leave" },
      { id: "n2", user_id: "user-1", title: "Task assigned", body: "Task 1", read_at: null, created_at: "2026-12-01T09:01:00Z", type: "task", link: "/tasks" },
      { id: "n3", user_id: "user-1", title: "Request update", body: "Reviewed", read_at: null, created_at: "2026-12-01T09:02:00Z", type: "request", link: "/requests" },
      { id: "n4", user_id: "user-1", title: "KPI reminder", body: "Update KPI", read_at: null, created_at: "2026-12-01T09:03:00Z", type: "kpi", link: "/kpi" },
    ];

    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/notifications/read")) {
        const nowIso = new Date().toISOString();
        serverStore = serverStore.map((item) => ({ ...item, read_at: item.read_at || nowIso }));
        return new Response(
          JSON.stringify({ success: true, count: 4, unreadCount: 0, readAt: nowIso }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.startsWith("/api/notifications")) {
        return new Response(
          JSON.stringify({
            notifications: serverStore,
            unreadCount: serverStore.filter((n) => !n.read_at).length,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("clears badge count and header bell pink dot immediately on Mark all read and stays 0 on reload", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <TopNavBar userRole="admin" />
      </QueryClientProvider>
    );

    // Wait for header bell to reflect 4 unread notifications (and pink dot rendered)
    const bellBtn = await screen.findByRole("button", { name: "Notifications (4 unread)" });
    expect(bellBtn.querySelector(".bg-\\[\\#FF1493\\]")).toBeTruthy();

    // Open NotificationCenter popover
    fireEvent.click(bellBtn);

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("4");

    const markAllBtn = screen.getByRole("button", { name: /Mark all notifications as read/i });
    fireEvent.click(markAllBtn);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Mark all notifications as read/i })).toBeNull();
    });

    const updatedBell = screen.getByRole("button", { name: "Notifications" });
    expect(updatedBell.querySelector(".bg-\\[\\#FF1493\\]")).toBeNull();

    const readCall = fetchMock.mock.calls.find(([u]) =>
      String(u).startsWith("/api/notifications/read")
    );
    expect(readCall?.[1]).toMatchObject({
      method: "POST",
      cache: "no-store",
      headers: expect.objectContaining({
        Authorization: "Bearer tok-123",
      }),
    });

    // Simulate page reload with fresh QueryClient reading persisted serverStore
    unmount();
    const freshQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={freshQueryClient}>
        <TopNavBar userRole="admin" />
      </QueryClientProvider>
    );

    await waitFor(() => {
      const reloadedBell = screen.getByRole("button", { name: "Notifications" });
      expect(reloadedBell.querySelector(".bg-\\[\\#FF1493\\]")).toBeNull();
    });
  });
});
