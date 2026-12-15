import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { NextRequest } from "next/server";

const mockPush = vi.fn();
const mockRefresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: mockRefresh }),
  useSearchParams: () => new URLSearchParams("redirect=/"),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      setSession: vi.fn().mockResolvedValue({ error: null }),
      getSession: mockGetSession,
      getUser: mockGetUser,
      refreshSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      onAuthStateChange: mockOnAuthStateChange,
      mfa: {
        listFactors: mockListFactors,
        getAuthenticatorAssuranceLevel: mockGetAal,
        challengeAndVerify: vi.fn().mockResolvedValue({ data: {}, error: null }),
        unenroll: vi.fn().mockResolvedValue({ error: null }),
      },
    },
  }),
}));

vi.mock("@/features/auth/components/turnstile-captcha", () => ({
  TurnstileCaptcha: () => null,
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(),
}));

import { createServerClient } from "@supabase/ssr";
import { POST as loginPost } from "@/app/api/auth/login/route";
import LoginPage from "@/app/(auth)/login/page";
import { config as middlewareConfig } from "@/middleware";
import { SECURITY_HEADERS } from "@/lib/security/headers";
import { AttendanceProvider } from "@/features/attendance/context/attendance-context";
import MfaChallengePage from "@/app/(auth)/mfa-challenge/page";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockGetSession = vi.fn().mockResolvedValue({ data: { session: null } });
const mockOnAuthStateChange = vi.fn().mockReturnValue({
  data: { subscription: { unsubscribe: vi.fn() } },
});
const mockListFactors = vi.fn().mockResolvedValue({
  data: { totp: [{ id: "factor-1", status: "verified" }] },
  error: null,
});
const mockGetUser = vi.fn().mockResolvedValue({
  data: { user: { id: "emp-1", email: "emp@zenxea.com" } },
});
const mockGetAal = vi.fn().mockResolvedValue({
  data: { currentLevel: "aal1", nextLevel: "aal2" },
});

describe("Login UI loading/error state & HTTP/HTTPS cookie normalization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("clears 'Signing in...' overlay and displays inline error alert when POST /api/auth/login returns 401", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({
          error: "Invalid email or password. Please verify your credentials and try again.",
        }),
      } as Response)
    );

    render(<LoginPage />);

    const emailInput = screen.getByPlaceholderText("you@company.com");
    const passwordInput = screen.getByPlaceholderText("••••••••••••");
    fireEvent.change(emailInput, { target: { value: "user@zenxea.com" } });
    fireEvent.change(passwordInput, { target: { value: "wrong-pass" } });

    fireEvent.click(screen.getByRole("button", { name: /sign in$/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Invalid email or password. Please verify your credentials and try again."
      );
    });

    expect(screen.queryByText("Please wait while we verify your account.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in$/i })).not.toBeDisabled();
  });

  it("navigates to redirect destination on 200 and clears authenticating overlay via fallback if page stays mounted", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          role: "employee",
          destination: "/",
        }),
      } as Response)
    );

    render(<LoginPage />);

    fireEvent.change(screen.getByPlaceholderText("you@company.com"), {
      target: { value: "user@zenxea.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("••••••••••••"), {
      target: { value: "ValidPassword123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /sign in$/i }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/");
    });

    // Advance past 1500ms fallback so overlay does not remain stuck if router.push doesn't unmount
    vi.advanceTimersByTime(1600);
    await waitFor(() => {
      expect(screen.queryByText("Please wait while we verify your account.")).not.toBeInTheDocument();
    });
  });

  it("normalizes cookie secure flag to false on http://localhost:3000 and true on https://pulse.zenxea.com", async () => {
    const buildClient = () => ({
      auth: {
        signInWithPassword: vi.fn().mockResolvedValue({
          data: {
            user: { id: "emp-1", email: "emp@zenxea.com", app_metadata: { user_role: "employee" }, user_metadata: {} },
            session: { access_token: "hdr." + Buffer.from(JSON.stringify({ user_role: "employee" })).toString("base64") + ".sig" },
          },
          error: null,
        }),
        mfa: { listFactors: vi.fn().mockResolvedValue({ data: { totp: [] } }) },
      },
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: { status: "active", organization_id: "org-1", onboarding_completed: true }, error: null }),
      }),
    });

    (createServerClient as any).mockImplementation((_url: string, _key: string, opts: any) => {
      opts.cookies.setAll([{ name: "sb-access-token", value: "tok", options: { secure: true, httpOnly: true } }]);
      return buildClient();
    });

    const httpReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "127.0.0.1" },
      body: JSON.stringify({ email: "emp@zenxea.com", password: "ValidPassword123!" }),
    });
    const httpRes = await loginPost(httpReq);
    expect(httpRes.status).toBe(200);
    expect(httpRes.cookies.get("remotehr_role")?.secure).toBe(false);
    expect(httpRes.cookies.get("sb-access-token")?.secure).toBe(false);

    const httpsReq = new NextRequest("https://pulse.zenxea.com/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "127.0.0.1",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ email: "emp@zenxea.com", password: "ValidPassword123!" }),
    });
    const httpsRes = await loginPost(httpsReq);
    expect(httpsRes.status).toBe(200);
    expect(httpsRes.cookies.get("remotehr_role")?.secure).toBe(true);
    expect(httpsRes.cookies.get("sb-access-token")?.secure).toBe(true);
  });

  it("excludes .mp3/.wav/.ogg in middleware matcher and includes worker-src 'self' blob: in CSP", () => {
    const matcherRegex = new RegExp(`^${middlewareConfig.matcher[0]}$`);
    expect(matcherRegex.test("/notification.mp3")).toBe(false);
    expect(matcherRegex.test("/sound.wav")).toBe(false);
    expect(matcherRegex.test("/alert.ogg")).toBe(false);
    expect(matcherRegex.test("/dashboard")).toBe(true);

    const csp = SECURITY_HEADERS.find((h) => h.key === "Content-Security-Policy")?.value || "";
    expect(csp).toContain("worker-src 'self' blob:;");
  });

  it("does not fire shift-reminders, process-timeouts, or create Workers in AttendanceProvider while unauthenticated", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const workerSpy = vi.fn();
    vi.stubGlobal("Worker", workerSpy);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AttendanceProvider>
          <div>Child</div>
        </AttendanceProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(mockGetSession).toHaveBeenCalled();
    });

    expect(fetchSpy).not.toHaveBeenCalledWith(
      "/api/attendance/shift-reminders",
      expect.anything()
    );
    expect(fetchSpy).not.toHaveBeenCalledWith(
      "/api/attendance/process-timeouts",
      expect.anything()
    );
    expect(workerSpy).not.toHaveBeenCalled();
  });

  it("shows clear error and clears 'Signing in...' when demo preset receives 401", async () => {
    const prevDemo = process.env.NEXT_PUBLIC_DEMO_MODE;
    process.env.NEXT_PUBLIC_DEMO_MODE = "true";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({
          error: "Demo preset credentials did not match this Supabase instance.",
        }),
      } as Response)
    );

    try {
      render(<LoginPage />);
      fireEvent.click(screen.getByRole("button", { name: "Admin Preset" }));

      await waitFor(() => {
        expect(screen.getByRole("alert")).toHaveTextContent(
          "Demo preset credentials did not match this Supabase instance."
        );
      });
      expect(screen.queryByText("Please wait while we verify your account.")).not.toBeInTheDocument();
      expect(mockPush).not.toHaveBeenCalled();
    } finally {
      process.env.NEXT_PUBLIC_DEMO_MODE = prevDemo;
    }
  });

  it("does not poll attendance endpoints or create Workers when on /mfa-challenge with aal1 session", async () => {
    mockGetSession.mockResolvedValueOnce({
      data: { session: { access_token: "aal1-token", user: { id: "emp-1" } } },
    });
    const prevPath = window.location.pathname;
    window.history.pushState({}, "", "/mfa-challenge?redirect=%2F");

    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const workerSpy = vi.fn();
    vi.stubGlobal("Worker", workerSpy);

    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <AttendanceProvider>
            <div>MFA</div>
          </AttendanceProvider>
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(mockGetSession).toHaveBeenCalled();
      });

      expect(fetchSpy).not.toHaveBeenCalledWith(
        "/api/attendance/shift-reminders",
        expect.anything()
      );
      expect(fetchSpy).not.toHaveBeenCalledWith(
        "/api/attendance/process-timeouts",
        expect.anything()
      );
      expect(workerSpy).not.toHaveBeenCalled();
    } finally {
      window.history.pushState({}, "", prevPath || "/");
    }
  });

  it("loads MFA factors only once on mount and does not re-fetch while typing into the 6-digit OTP input", async () => {
    render(<MfaChallengePage />);

    await waitFor(() => {
      expect(mockListFactors).toHaveBeenCalledTimes(1);
    });

    const otpInput = screen.getByRole("textbox");
    fireEvent.change(otpInput, { target: { value: "1" } });
    fireEvent.change(otpInput, { target: { value: "12" } });
    fireEvent.change(otpInput, { target: { value: "123456" } });

    expect(mockListFactors).toHaveBeenCalledTimes(1);
    expect(otpInput).toHaveValue("123456");
  });
});
