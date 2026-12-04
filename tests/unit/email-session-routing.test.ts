// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { updateSession } from "@/lib/supabase/middleware";

const from = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({
  getClaims: vi.fn(),
  mfa: { getAuthenticatorAssuranceLevel: vi.fn() },
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth, from }) }));

function expiredSession(method: string) {
  auth.getClaims.mockResolvedValue({ data: { claims: {
    sub: "employee", amr: [{ method }], app_metadata: { onboarding_approved: true },
    user_metadata: { must_change_password: true, temp_password_expires_at: "2020-01-01" },
  } } });
}
function visit(path: string) {
  return updateSession(new NextRequest(new URL(path, "https://pulse.example")));
}

describe("email sign-in with an expired temporary password", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    expiredSession("password");
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { nextLevel: "aal1" } });
  });

  it("ends the redirect on the login error page and leaves recovery reachable", async () => {
    const first = await visit("/");
    expect(first.headers.get("location")).toBe("https://pulse.example/login?error=expired_temp_password");
    for (const path of ["/login?redirect=%2F&error=expired_temp_password", "/forgot-password", "/auth/confirm", "/auth/callback"]) {
      expect((await visit(path)).headers.get("location")).toBeNull();
    }
  });

  it("sends a verified email session to password change and allows the form to load", async () => {
    expiredSession("otp");
    expect((await visit("/")).headers.get("location")).toBe("https://pulse.example/settings?must_change_password=true");
    expect((await visit("/settings?must_change_password=true")).headers.get("location")).toBeNull();
  });

  it("lets an enrolled user complete MFA before changing the password", async () => {
    expiredSession("otp");
    auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { nextLevel: "aal2" } });
    expect((await visit("/settings?must_change_password=true")).headers.get("location")).toContain("/mfa-challenge");
    expect((await visit("/mfa-challenge")).headers.get("location")).toBeNull();
  });
});

it.each([
  ["draft", "/", "/onboarding"],
  ["draft", "/onboarding", null],
  ["submitted", "/", "/onboarding/pending"],
  ["submitted", "/onboarding/pending", null],
  ["approved", "/onboarding", "/dashboard"],
])("routes %s onboarding at %s using the stored review", async (status, path, destination) => {
  auth.getClaims.mockResolvedValue({ data: { claims: { sub: "candidate", aal: "aal2",
    app_metadata: { onboarding_approved: true } } } });
  from.mockImplementation((table: string) => {
    const q = {
      select: () => q, eq: () => q,
      limit: async () => ({ data: [{ role: "employee", organization_id: "org1" }] }),
      maybeSingle: async () => ({ data: { status: table === "employees" ? "active" : status } }),
    };
    return q;
  });
  const result = await visit(path!);
  expect(result.headers.get("location")).toBe(destination ? "https://pulse.example" + destination : null);
});

it("does not trap active onboarded employees or demo-mode sessions on /onboarding when onboarding_profiles is absent", async () => {
  auth.getClaims.mockResolvedValue({
    data: { claims: { sub: "emp-onboarded", aal: "aal2", email: "user@zenxea.com" } },
  });
  from.mockImplementation((table: string) => {
    const q = {
      select: () => q,
      eq: () => q,
      limit: async () => ({ data: [{ role: "employee", organization_id: "org1" }] }),
      maybeSingle: async () =>
        table === "employees"
          ? { data: { status: "active", onboarding_completed: true } }
          : { data: null },
    };
    return q;
  });

  expect((await visit("/leave")).headers.get("location")).toBeNull();
  expect((await visit("/onboarding")).headers.get("location")).toBe("https://pulse.example/dashboard");

  const prevDemo = process.env.NEXT_PUBLIC_DEMO_MODE;
  process.env.NEXT_PUBLIC_DEMO_MODE = "true";
  try {
    from.mockImplementation(() => {
      const q = {
        select: () => q,
        eq: () => q,
        limit: async () => ({ data: [] }),
        maybeSingle: async () => ({ data: null }),
      };
      return q;
    });
    expect((await visit("/attendance")).headers.get("location")).toBeNull();
    expect((await visit("/onboarding")).headers.get("location")).toBe("https://pulse.example/dashboard");
  } finally {
    if (prevDemo === undefined) {
      delete process.env.NEXT_PUBLIC_DEMO_MODE;
    } else {
      process.env.NEXT_PUBLIC_DEMO_MODE = prevDemo;
    }
  }
});
