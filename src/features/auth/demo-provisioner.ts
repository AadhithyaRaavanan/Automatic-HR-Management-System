import "server-only";
import { getAdminClient } from "@/lib/supabase/admin";

interface DemoAccountConfig {
  id: string;
  name: string;
  email: string;
  role: "admin" | "hr" | "manager" | "employee";
}

export const DEMO_ACCOUNTS: Record<string, DemoAccountConfig> = {
  "aadhithya.raavanan@gmail.com": {
    id: "952a33f0-3af4-4a69-a382-26fef3b7fa11",
    name: "Aadhithya Raavanan",
    email: "aadhithya.raavanan@gmail.com",
    role: "admin",
  },
  "hr@zenxea.com": {
    id: "76e85632-6646-48ed-a73c-ed8012ff40f5",
    name: "HR Lead",
    email: "hr@zenxea.com",
    role: "hr",
  },
  "manager@zenxea.com": {
    id: "49ad3845-b687-4907-bc9e-7fb361e304db",
    name: "Team Manager",
    email: "manager@zenxea.com",
    role: "manager",
  },
  "employee@zenxea.com": {
    id: "8fb54487-1fde-45cd-96d7-dcf9a9a16a4b",
    name: "Staff Employee",
    email: "employee@zenxea.com",
    role: "employee",
  },
};

/**
 * Ensures demo user, company organization, and memberships exist in Supabase.
 * Automatically called when demo mode is active and a demo preset is clicked.
 */
export async function ensureDemoAccount(emailInput: string): Promise<boolean> {
  const account = DEMO_ACCOUNTS[emailInput.toLowerCase().trim()];
  if (!account) return false;

  const admin = getAdminClient();
  const orgId = "00000000-0000-0000-0000-000000000001";

  try {
    // 1. Ensure Organization exists (tolerant of missing newer columns)
    try {
      await admin.from("organizations").upsert({
        id: orgId,
        name: "Acme Corp",
        slug: "acme-corp",
        work_mode: "hybrid",
        timezone: "UTC",
      } as any);
    } catch (orgErr) {
      console.warn("[DemoProvisioner] org upsert notice:", orgErr);
    }

    // 2. Ensure User exists in auth.users
    let userId: string | undefined;

    const { data: newUser, error: createErr } = await admin.auth.admin.createUser({
      email: account.email,
      password: "DemoPassword123!",
      email_confirm: true,
      user_metadata: { full_name: account.name },
      app_metadata: {
        provider: "email",
        providers: ["email"],
        user_role: account.role,
      },
    });

    if (newUser?.user?.id) {
      userId = newUser.user.id;
    } else {
      // User might already exist: paginate listUsers to find ID and sync demo password/role
      try {
        let existingUser: any = null;
        for (let page = 1; page <= 10 && !existingUser; page++) {
          const { data: usersData } = await admin.auth.admin.listUsers({ page, perPage: 100 });
          if (!usersData?.users || usersData.users.length === 0) break;
          existingUser = usersData.users.find(
            (u) => u.email?.toLowerCase() === account.email.toLowerCase()
          );
        }
        if (existingUser) {
          userId = existingUser.id;
          await admin.auth.admin.updateUserById(existingUser.id, {
            password: "DemoPassword123!",
            email_confirm: true,
            app_metadata: {
              ...existingUser.app_metadata,
              user_role: account.role,
            },
          });
        }
      } catch (findErr) {
        console.warn("[DemoProvisioner] listUsers notice:", findErr);
      }
    }

    if (!userId) {
      console.error("[DemoProvisioner] Could not resolve or create userId:", createErr);
      return false;
    }

    // 3. Ensure employee record exists
    try {
      await admin.from("employees").upsert({
        id: userId,
        organization_id: orgId,
        full_name: account.name,
        email: account.email,
        timezone: "UTC",
        work_target_minutes: 480,
        status: "active",
      } as any);
    } catch (empErr) {
      console.warn("[DemoProvisioner] employees upsert notice:", empErr);
    }

    // 4. Ensure organization_members record exists
    try {
      await (admin.from("organization_members") as any).upsert(
        {
          organization_id: orgId,
          user_id: userId,
          role: account.role,
          status: "active",
          shift_start_time: "09:00:00",
          shift_end_time: "17:00:00",
        },
        { onConflict: "organization_id,user_id" }
      );
    } catch (memberErr) {
      console.warn("[DemoProvisioner] member upsert notice:", memberErr);
    }

    return true;
  } catch (err) {
    console.error("[DemoProvisioner] Exception while ensuring demo account:", err);
    return false;
  }
}
