import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const { mockAdminClient, mockSendWelcomeEmail } = vi.hoisted(() => ({
  mockAdminClient: {
    auth: {
      admin: {
        listUsers: vi.fn(),
        createUser: vi.fn(),
        generateLink: vi.fn(),
        updateUserById: vi.fn(),
        deleteUser: vi.fn(),
      },
    },
    rpc: vi.fn(),
    from: vi.fn(),
  },
  mockSendWelcomeEmail: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getAdminClient: () => mockAdminClient,
  supabaseAdmin: mockAdminClient,
}));

vi.mock("@/lib/supabase/admin-config", () => ({
  getSupabaseAdminConfigError: () => null,
  isSupabaseAdminConfigured: () => true,
}));

vi.mock("@/lib/email/resend", () => ({
  sendWelcomeCredentialsEmail: (...args: any[]) => mockSendWelcomeEmail(...args),
}));

vi.mock("@/lib/site-url", () => ({
  getSiteUrl: () => "http://localhost:3000",
}));

import { inviteSingleEmployee } from "@/features/admin/invite-employee";

function buildDbMock({
  existingOrgMembers = [] as any[],
  existingOnboarding = null as any,
  missingOnboardingColumns = [] as string[],
} = {}) {
  const omInserts: any[] = [];
  const omUpdates: any[] = [];
  const onbInserts: any[] = [];
  const onbUpdates: any[] = [];
  let employeeUpserted = false;

  mockAdminClient.from.mockImplementation((table: string) => {
    const chain: any = {
      _mode: "select",
      _payload: null,
      _filters: {} as Record<string, any>,
      select: () => chain,
      eq: (col: string, val: any) => {
        chain._filters[col] = val;
        return chain;
      },
      ilike: (col: string, val: any) => {
        chain._filters[col] = val;
        return chain;
      },
      delete: () => {
        chain._mode = "delete";
        return chain;
      },
      limit: () => chain,
      insert: (payload: any) => {
        chain._mode = "insert";
        chain._payload = payload;
        if (table === "organization_members") {
          omInserts.push(payload);
        } else if (table === "onboarding_profiles") {
          for (const missingCol of missingOnboardingColumns) {
            if (missingCol in payload) {
              return Promise.resolve({
                data: null,
                error: {
                  code: "PGRST204",
                  message: `Could not find the '${missingCol}' column of 'onboarding_profiles' in the schema cache`,
                },
              });
            }
          }
          onbInserts.push({ ...payload });
        }
        return Promise.resolve({ data: payload, error: null });
      },
      update: (payload: any) => {
        chain._mode = "update";
        chain._payload = payload;
        if (table === "organization_members") {
          omUpdates.push({ payload, filters: chain._filters });
        } else if (table === "onboarding_profiles") {
          onbUpdates.push({ payload, filters: chain._filters });
        }
        return chain;
      },
      upsert: (_payload: any, opts?: any) => {
        if (table === "employees") {
          employeeUpserted = true;
        }
        // Fail loudly if organization_members or onboarding_profiles still calls upsert with onConflict
        if (
          (table === "organization_members" || table === "onboarding_profiles") &&
          opts?.onConflict
        ) {
          return Promise.resolve({
            data: null,
            error: {
              code: "42P10",
              message:
                "there is no unique or exclusion constraint matching the ON CONFLICT specification",
            },
          });
        }
        return Promise.resolve({ data: _payload, error: null });
      },
      maybeSingle: async () => {
        if (table === "employees") {
          if (employeeUpserted && chain._filters.id) {
            return {
              data: {
                id: chain._filters.id,
                organization_id: "org-1",
                email: "new.emp@example.com",
                full_name: "New Employee",
                status: "active",
              },
              error: null,
            };
          }
          return { data: null, error: null };
        }
        if (table === "onboarding_profiles") {
          return { data: existingOnboarding, error: null };
        }
        return { data: null, error: null };
      },
      then: (resolve: any, reject?: any) => {
        if (table === "organization_members" && chain._mode === "select") {
          const matches = existingOrgMembers.filter((m) =>
            chain._filters.user_id ? m.user_id === chain._filters.user_id : true
          );
          return Promise.resolve({ data: matches, error: null }).then(resolve, reject);
        }
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      },
    };
    return chain;
  });

  return { omInserts, omUpdates, onbInserts, onbUpdates };
}

describe("inviteSingleEmployee organization_members check-then-insert/update", () => {
  const callerContext = {
    userId: "admin-1",
    organizationId: "org-1",
    role: "admin" as const,
    aal: "aal2",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockAdminClient.auth.admin.listUsers.mockResolvedValue({
      data: { users: [] },
      error: null,
    });
    mockAdminClient.auth.admin.createUser.mockResolvedValue({
      data: { user: { id: "user-new-1", email: "new.emp@example.com" } },
      error: null,
    });
    mockAdminClient.auth.admin.generateLink.mockResolvedValue({
      data: {
        user: { id: "user-new-1", email: "new.emp@example.com" },
        properties: { action_link: "http://localhost:3000/auth/confirm" },
      },
      error: null,
    });
    mockAdminClient.auth.admin.updateUserById.mockResolvedValue({ error: null });
    mockAdminClient.auth.admin.deleteUser.mockResolvedValue({ error: null });
    mockAdminClient.rpc.mockResolvedValue({
      data: null,
      error: { message: "function missing" },
    });
    mockSendWelcomeEmail.mockResolvedValue({ sent: true });
  });

  it("inserts organization_members cleanly without ON CONFLICT when no membership exists", async () => {
    const tracker = buildDbMock({ existingOrgMembers: [], existingOnboarding: null });

    const res = await inviteSingleEmployee(callerContext, {
      email: "new.emp@example.com",
      fullName: "New Employee",
      role: "employee",
    });

    expect(res).toMatchObject({ ok: true });
    expect(tracker.omInserts).toHaveLength(1);
    expect(tracker.omInserts[0]).toMatchObject({
      organization_id: "org-1",
      user_id: "user-new-1",
      role: "employee",
      status: "active",
    });
    expect(tracker.omUpdates).toHaveLength(0);
    expect(tracker.onbInserts).toHaveLength(1);
  });

  it("updates existing organization_members row cleanly when membership already exists in same org", async () => {
    mockAdminClient.auth.admin.listUsers.mockResolvedValue({
      data: {
        users: [{ id: "user-new-1", email: "new.emp@example.com" }],
      },
      error: null,
    });

    const tracker = buildDbMock({
      existingOrgMembers: [
        {
          id: "om-existing-1",
          organization_id: "org-1",
          user_id: "user-new-1",
          role: "employee",
          status: "active",
        },
      ],
      existingOnboarding: { id: "onb-1", status: "draft", education_details: {} },
    });

    const res = await inviteSingleEmployee(callerContext, {
      email: "new.emp@example.com",
      fullName: "New Employee",
      role: "manager",
    });

    expect(res).toMatchObject({ ok: true });
    expect(tracker.omInserts).toHaveLength(0);
    expect(tracker.omUpdates).toHaveLength(1);
    expect(tracker.omUpdates[0].payload).toMatchObject({
      organization_id: "org-1",
      user_id: "user-new-1",
      role: "manager",
    });
    expect(tracker.onbUpdates).toHaveLength(1);
  });

  it("rejects cross-tenant membership conflicts with 409", async () => {
    mockAdminClient.auth.admin.listUsers.mockResolvedValue({
      data: {
        users: [{ id: "user-new-1", email: "new.emp@example.com" }],
      },
      error: null,
    });

    buildDbMock({
      existingOrgMembers: [
        {
          id: "om-other-1",
          organization_id: "org-other",
          user_id: "user-new-1",
          role: "employee",
          status: "active",
        },
      ],
    });

    const res = await inviteSingleEmployee(callerContext, {
      email: "new.emp@example.com",
      fullName: "New Employee",
      role: "employee",
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(409);
    }
  });

  it("strips missing 'has_experience' column from onboarding_profiles and retries cleanly without failing provisioning", async () => {
    const tracker = buildDbMock({
      missingOnboardingColumns: ["has_experience"],
    });

    const res = await inviteSingleEmployee(callerContext, {
      email: "xyz@gmail.com",
      fullName: "xyz",
      role: "employee",
      employmentCategory: "intern",
    });

    expect(res).toMatchObject({ ok: true });
    expect(tracker.onbInserts).toHaveLength(1);
    expect(res).toMatchObject({ inviteLink: "http://localhost:3000/login?redirect=%2Fonboarding" });
    expect(tracker.onbInserts[0].candidate_type).toBe("STUDENT_INTERN");
    expect(tracker.onbInserts[0]).not.toHaveProperty("has_experience");
    expect(tracker.onbInserts[0].education_details).toMatchObject({
      employment_category: "intern",
      has_experience: false,
    });
    expect(mockAdminClient.auth.admin.deleteUser).not.toHaveBeenCalled();
  });
});
