import { NextRequest, NextResponse } from "next/server";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authResult = await requireApprovedUser(request);
    if ("response" in authResult) {
      return authResult.response;
    }

    const { user, role, organizationId: orgId } = authResult;
    if (!orgId) {
      return NextResponse.json({ error: "Forbidden: Active organization required." }, { status: 403 });
    }
    const adminClient = (getAdminClient() || supabaseAdmin) as any;
    const { id } = await params;
    const body = await request.json().catch(() => ({}));

    // Fetch existing recurrence
    const { data: rec, error: fetchErr } = await adminClient
      .from("task_recurrences")
      .select("*")
      .eq("id", id)
      .eq("organization_id", orgId)
      .single();

    if (fetchErr || !rec) {
      return NextResponse.json({ error: "Recurrence not found." }, { status: 404 });
    }

    if (rec.created_by !== user.id && !["admin", "hr"].includes(String(role || "").toLowerCase())) {
      return NextResponse.json(
        { error: "Forbidden: Only the creator, HR, or Admin can modify this recurrence." },
        { status: 403 }
      );
    }

    const updates: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };

    if (body.is_active !== undefined) {
      updates.is_active = Boolean(body.is_active);
    }
    if (body.end_date !== undefined) {
      updates.end_date = body.end_date || null;
    }
    if (body.last_created_task_id !== undefined) {
      updates.last_created_task_id = body.last_created_task_id;
    }
    if (body.next_run_date !== undefined) {
      updates.next_run_date = body.next_run_date;
    }

    const { data: updated, error } = await adminClient
      .from("task_recurrences")
      .update(updates)
      .eq("id", id)
      .eq("organization_id", orgId)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ recurrence: updated });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to update recurrence" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authResult = await requireApprovedUser(request);
    if ("response" in authResult) {
      return authResult.response;
    }

    const { user, role, organizationId: orgId } = authResult;
    if (!orgId) {
      return NextResponse.json({ error: "Forbidden: Active organization required." }, { status: 403 });
    }
    const adminClient = (getAdminClient() || supabaseAdmin) as any;
    const { id } = await params;

    const { data: existingRec } = await adminClient
      .from("task_recurrences")
      .select("id, created_by")
      .eq("id", id)
      .eq("organization_id", orgId)
      .maybeSingle();

    if (!existingRec) {
      return NextResponse.json({ error: "Recurrence not found." }, { status: 404 });
    }

    if (existingRec.created_by !== user.id && !["admin", "hr"].includes(role)) {
      return NextResponse.json(
        { error: "Forbidden: Only the creator, HR, or Admin can stop this recurrence." },
        { status: 403 }
      );
    }

    // Soft delete / deactivate recurrence to preserve foreign keys
    const { data: rec, error } = await adminClient
      .from("task_recurrences")
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("organization_id", orgId)
      .select()
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ success: true, message: "Recurrence stopped.", recurrence: rec });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to stop recurrence" },
      { status: 500 }
    );
  }
}
