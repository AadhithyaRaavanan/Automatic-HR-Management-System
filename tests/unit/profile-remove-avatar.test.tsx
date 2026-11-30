import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { NextRequest } from "next/server";

import {
  extractAvatarStoragePath,
  collectUserAvatarPaths,
} from "@/features/profile/avatar-storage";

// --- Mocks for API route & UI component tests ---
const mockRouterRefresh = vi.fn();
const mockRouterPush = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mockRouterRefresh, push: mockRouterPush }),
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

vi.mock("@/lib/config/demo", () => ({
  isDemoModeEnabled: () => false,
}));

vi.mock("@/components/shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useAppSession: () => ({
    userId: "user-123",
    userRole: "employee",
    isLoaded: true,
    fullName: "Aadhithya Raavanan",
    timezone: "Asia/Kolkata",
  }),
}));

let mockEmployeeAvatarUrl: string | null = "user-123/avatar.jpg";
const mockCreateSignedUrl = vi.fn().mockResolvedValue({
  data: { signedUrl: "https://example.supabase.co/storage/v1/object/sign/avatars/user-123/avatar.jpg?token=abc" },
});

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: "tok-123", user: { id: "user-123" } } },
      }),
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: "user-123" } },
      }),
    },
    storage: {
      from: () => ({
        createSignedUrl: mockCreateSignedUrl,
        upload: vi.fn().mockResolvedValue({ error: null }),
      }),
    },
    from: () => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockImplementation(async () => ({
            data: {
              id: "user-123",
              full_name: "Aadhithya Raavanan",
              email: "aadhithya@zenxea.com",
              phone: "9999999999",
              emergency_contact: "",
              avatar_url: mockEmployeeAvatarUrl,
              timezone: "Asia/Kolkata",
              work_mode: "remote",
              work_target_minutes: 480,
              departments: { name: "Engineering" },
              job_titles: { title_name: "Engineer" },
            },
            error: null,
          })),
        }),
      }),
      update: vi.fn().mockReturnValue({
        eq: vi.fn().mockResolvedValue({ error: null }),
      }),
    }),
  }),
}));

// Admin client mock for DELETE /api/profile/avatar route test
const mockRouteRemove = vi.fn().mockResolvedValue({ error: null });
const mockRouteList = vi.fn().mockResolvedValue({
  data: [{ name: "avatar.jpg" }, { name: "avatar.png" }],
  error: null,
});
const mockRouteUpdateEqOrg = vi.fn().mockResolvedValue({ error: null });
const mockRouteUpdateEqId = vi.fn().mockReturnValue({ eq: mockRouteUpdateEqOrg });
const mockRouteUpdate = vi.fn().mockReturnValue({ eq: mockRouteUpdateEqId });
let mockRouteAuthUser: any = { id: "user-123" };

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: vi.fn().mockImplementation(async () => ({
        data: { user: mockRouteAuthUser },
      })),
    },
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  isSupabaseAdminConfigured: () => true,
  getAdminClient: () => ({
    auth: {
      getUser: vi.fn().mockImplementation(async () => ({
        data: { user: mockRouteAuthUser },
      })),
    },
    storage: {
      from: () => ({
        list: mockRouteList,
        remove: mockRouteRemove,
      }),
    },
    from: () => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({
            data: {
              id: "user-123",
              organization_id: "org-1",
              avatar_url:
                "https://proj.supabase.co/storage/v1/object/sign/avatars/user-123/avatar.jpg?token=signed",
            },
            error: null,
          }),
        }),
      }),
      update: mockRouteUpdate,
    }),
  }),
}));

import { DELETE as deleteAvatarRoute } from "@/app/api/profile/avatar/route";
import ProfilePage from "@/app/profile/page";

describe("Avatar storage helpers", () => {
  it("extracts user-scoped paths from raw paths and signed/public URLs", () => {
    expect(extractAvatarStoragePath("user-1/avatar.jpg", "user-1")).toBe("user-1/avatar.jpg");
    expect(extractAvatarStoragePath("/avatars/user-1/avatar.png", "user-1")).toBe(
      "user-1/avatar.png"
    );
    expect(
      extractAvatarStoragePath(
        "https://xyz.supabase.co/storage/v1/object/sign/avatars/user-1/avatar.webp?token=123",
        "user-1"
      )
    ).toBe("user-1/avatar.webp");
    expect(extractAvatarStoragePath("other-user/avatar.jpg", "user-1")).toBeNull();
    expect(extractAvatarStoragePath("user-1/../secret.jpg", "user-1")).toBeNull();
  });

  it("collects deduplicated avatar objects under the user folder", async () => {
    const paths = await collectUserAvatarPaths(
      {
        list: async () => ({
          data: [{ name: "avatar.jpg" }, { name: "avatar.png" }, { name: ".emptyFolderPlaceholder" }],
        }),
      },
      "user-1",
      "https://xyz.supabase.co/storage/v1/object/sign/avatars/user-1/avatar.jpg?token=123"
    );
    expect(paths).toEqual(["user-1/avatar.jpg", "user-1/avatar.png"]);
  });
});

describe("DELETE /api/profile/avatar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRouteAuthUser = { id: "user-123" };
  });

  it("returns 401 when unauthenticated", async () => {
    mockRouteAuthUser = null;
    const req = new NextRequest("http://localhost:3000/api/profile/avatar", {
      method: "DELETE",
    });
    const res = await deleteAvatarRoute(req);
    expect(res.status).toBe(401);
  });

  it("removes storage objects in avatars bucket and sets avatar_url to null", async () => {
    const req = new NextRequest("http://localhost:3000/api/profile/avatar", {
      method: "DELETE",
      headers: { Authorization: "Bearer tok-123" },
    });
    const res = await deleteAvatarRoute(req);
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.avatar_url).toBeNull();
    expect(mockRouteRemove).toHaveBeenCalledWith(["user-123/avatar.jpg", "user-123/avatar.png"]);
    expect(mockRouteUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ avatar_url: null })
    );
    expect(mockRouteUpdateEqId).toHaveBeenCalledWith("id", "user-123");
    expect(mockRouteUpdateEqOrg).toHaveBeenCalledWith("organization_id", "org-1");
  });
});

describe("/profile Remove Photo UI", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockEmployeeAvatarUrl = "user-123/avatar.jpg";
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/onboarding/profile")) {
        return new Response(
          JSON.stringify({
            user: {
              id: "user-123",
              email: "aadhithya@zenxea.com",
              fullName: "Aadhithya Raavanan",
              avatarUrl: mockEmployeeAvatarUrl,
            },
            profile: { onboarding_completed: true },
            onboardingProfile: null,
            documents: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "/api/profile/avatar" && init?.method === "DELETE") {
        mockEmployeeAvatarUrl = null;
        return new Response(JSON.stringify({ success: true, avatar_url: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows Remove Photo when avatar exists, removes it cleanly, and hides the button with initials", async () => {
    render(<ProfilePage />);

    const removeBtn = await screen.findByRole("button", { name: /Remove Photo/i });
    expect(removeBtn).toBeTruthy();
    expect(screen.getByAltText("Aadhithya Raavanan")).toBeTruthy();

    fireEvent.click(removeBtn);

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /Remove Photo/i })).toBeNull();
      expect(screen.queryByAltText("Aadhithya Raavanan")).toBeNull();
      expect(screen.getByText("AR")).toBeTruthy();
    });

    expect(mockToastSuccess).toHaveBeenCalledWith("Profile photo removed");
    expect(mockRouterRefresh).toHaveBeenCalled();

    const deleteCall = fetchMock.mock.calls.find(
      ([u, opts]) => u === "/api/profile/avatar" && opts?.method === "DELETE"
    );
    expect(deleteCall?.[1]).toMatchObject({ cache: "no-store" });
  });

  it("hides Remove Photo when no profile photo is set", async () => {
    mockEmployeeAvatarUrl = null;
    render(<ProfilePage />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Change Profile Photo/i })).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: /Remove Photo/i })).toBeNull();
    expect(screen.getByText("AR")).toBeTruthy();
  });
});
