import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { Database } from "@/types/database.types";
import { getAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase/admin";
import { collectUserAvatarPaths } from "@/features/profile/avatar-storage";

export const dynamic = "force-dynamic";

export async function DELETE(request: NextRequest) {
  try {
    let response = NextResponse.next();
    const authHeader = request.headers.get("authorization");
    const bearerToken =
      authHeader && authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : undefined;

    const supabase = createServerClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL || "https://dummy-project.supabase.co",
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "dummy-anon-key",
      {
        ...(bearerToken
          ? {
              global: {
                headers: {
                  Authorization: `Bearer ${bearerToken}`,
                },
              },
            }
          : {}),
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
            cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
            response = NextResponse.next();
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options)
            );
          },
        },
      }
    );

    const adminAvailable = isSupabaseAdminConfigured();
    const adminClient: any = adminAvailable ? getAdminClient() : null;

    let user: any = null;
    if (bearerToken && adminClient) {
      const { data: tokenData } = await adminClient.auth.getUser(bearerToken);
      user = tokenData?.user || null;
    }
    if (!user) {
      const { data: userData } = await supabase.auth.getUser();
      user = userData?.user || null;
    }

    if (!user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const db: any = adminClient || supabase;

    // 1. Fetch authenticated user's employee record
    const { data: empRow, error: empFetchErr } = await db
      .from("employees")
      .select("id, organization_id, avatar_url")
      .eq("id", user.id)
      .maybeSingle();

    if (empFetchErr) {
      return NextResponse.json(
        { error: empFetchErr.message || "Failed to load profile." },
        { status: 500 }
      );
    }

    // 2. Collect and delete all avatar objects in private `avatars` bucket under `<user.id>/`
    const bucket = db.storage.from("avatars");
    const pathsToRemove = await collectUserAvatarPaths(
      bucket,
      user.id,
      empRow?.avatar_url || null
    );

    if (pathsToRemove.length > 0) {
      const { error: removeErr } = await bucket.remove(pathsToRemove);
      if (removeErr) {
        const msg = String(removeErr.message || "");
        if (!/not found|no such/i.test(msg)) {
          return NextResponse.json(
            { error: msg || "Failed to delete photo from storage." },
            { status: 500 }
          );
        }
      }
    }

    // 3. Clear `avatar_url` on the employee record (scoped to user.id & organization_id if set)
    let updateQuery = db
      .from("employees")
      .update({
        avatar_url: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", user.id);

    if (empRow?.organization_id) {
      updateQuery = updateQuery.eq("organization_id", empRow.organization_id);
    }

    const { error: updateErr } = await updateQuery;
    if (updateErr) {
      return NextResponse.json(
        { error: updateErr.message || "Failed to clear profile avatar." },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        removedPaths: pathsToRemove,
        avatar_url: null,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to remove profile photo." },
      { status: 500 }
    );
  }
}
