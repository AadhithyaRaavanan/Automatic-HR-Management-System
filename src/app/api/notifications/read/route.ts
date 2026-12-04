import { NextRequest, NextResponse } from "next/server";
import { getNotificationAuth } from "@/features/notifications/auth";
import { isSupabaseAdminConfigured, supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function getRemainingUnreadCount(client: any, userId: string, organizationId: string): Promise<number> {
  try {
    const { count, error } = await (client.from("notifications") as any)
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("organization_id", organizationId)
      .is("read_at", null);
    if (!error && typeof count === "number") {
      return count;
    }
  } catch {}
  return 0;
}

export async function POST(request: NextRequest) {
  try {
    const { user, supabase, organizationId, errorResponse } = await getNotificationAuth(request);
    if (errorResponse) {
      return errorResponse;
    }
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!organizationId) {
      return NextResponse.json(
        { error: "Forbidden: Active organization context is required." },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { ids, all } = body;
    const nowIso = new Date().toISOString();
    const adminConfigured = isSupabaseAdminConfigured();
    const primaryClient: any = adminConfigured ? supabaseAdmin : supabase;

    const noStoreHeaders = {
      "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      Pragma: "no-cache",
      Expires: "0",
    };

    if (all === true) {
      let activeClient = primaryClient;
      let { data, error } = await (primaryClient.from("notifications") as any)
        .update({ read_at: nowIso })
        .eq("user_id", user.id)
        .eq("organization_id", organizationId)
        .is("read_at", null)
        .select("id");

      if (error && adminConfigured) {
        activeClient = supabase;
        const fallback = await (supabase.from("notifications") as any)
          .update({ read_at: nowIso })
          .eq("user_id", user.id)
          .eq("organization_id", organizationId)
          .is("read_at", null);
        data = fallback.data;
        error = fallback.error;
      } else if (error) {
        // Fallback without RETURNING if column-level SELECT after UPDATE is restricted
        const retry = await (supabase.from("notifications") as any)
          .update({ read_at: nowIso })
          .eq("user_id", user.id)
          .eq("organization_id", organizationId)
          .is("read_at", null);
        data = retry.data;
        error = retry.error;
      }

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 403 });
      }

      const unreadCount = await getRemainingUnreadCount(activeClient, user.id, organizationId);

      return NextResponse.json(
        {
          success: true,
          count: Array.isArray(data) ? data.length : 0,
          unreadCount,
          readAt: nowIso,
          organizationId,
        },
        { headers: noStoreHeaders }
      );
    }

    if (Array.isArray(ids) && ids.length > 0) {
      let activeClient = primaryClient;
      let { data, error } = await (primaryClient.from("notifications") as any)
        .update({ read_at: nowIso })
        .eq("user_id", user.id)
        .eq("organization_id", organizationId)
        .in("id", ids)
        .is("read_at", null)
        .select("id");

      if (error && adminConfigured) {
        activeClient = supabase;
        const fallback = await (supabase.from("notifications") as any)
          .update({ read_at: nowIso })
          .eq("user_id", user.id)
          .eq("organization_id", organizationId)
          .in("id", ids)
          .is("read_at", null);
        data = fallback.data;
        error = fallback.error;
      } else if (error) {
        const retry = await (supabase.from("notifications") as any)
          .update({ read_at: nowIso })
          .eq("user_id", user.id)
          .eq("organization_id", organizationId)
          .in("id", ids)
          .is("read_at", null);
        data = retry.data;
        error = retry.error;
      }

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 403 });
      }

      const unreadCount = await getRemainingUnreadCount(activeClient, user.id, organizationId);

      return NextResponse.json(
        {
          success: true,
          count: Array.isArray(data) ? data.length : 0,
          unreadCount,
          readAt: nowIso,
          organizationId,
        },
        { headers: noStoreHeaders }
      );
    }

    return NextResponse.json(
      { error: "Provide 'ids' array or 'all: true'" },
      { status: 400 }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Internal server error" },
      { status: 500 }
    );
  }
}
