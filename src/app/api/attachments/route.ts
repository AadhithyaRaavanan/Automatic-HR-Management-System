import { NextRequest, NextResponse } from "next/server";
import { requireApprovedUser } from "@/features/auth/require-approved-user";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  isAllowedAttachmentEntityType,
  listEntityAttachments,
  uploadAndSaveEntityAttachment,
} from "@/features/attachments/server/attachment-service";

export const dynamic = "force-dynamic";

async function authorizeTaskAttachmentAccess(params: {
  db: any;
  organizationId: string;
  taskId: string;
  userId: string;
  role: string;
}): Promise<{ allowed: true } | { allowed: false; status: number; error: string }> {
  const isPrivileged = params.role === "admin" || params.role === "hr";
  const { data: task, error } = await params.db
    .from("tasks")
    .select("id, organization_id, assignee_id, creator_id")
    .eq("id", params.taskId)
    .eq("organization_id", params.organizationId)
    .maybeSingle();

  if (error) {
    return { allowed: false, status: 500, error: error.message || "Failed to verify task access." };
  }
  if (!task) {
    return { allowed: false, status: 404, error: "Task not found in your organization." };
  }
  if (
    !isPrivileged &&
    task.assignee_id !== params.userId &&
    task.creator_id !== params.userId
  ) {
    return {
      allowed: false,
      status: 403,
      error: "Forbidden: Only the task assignee, creator, or HR/Admin can access task attachments.",
    };
  }
  return { allowed: true };
}

export async function GET(request: NextRequest) {
  const auth = await requireApprovedUser(request);
  if ("response" in auth) return auth.response;
  if (!auth.organizationId) {
    return NextResponse.json({ error: "Forbidden: Active organization context required." }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const entityType = String(searchParams.get("entityType") || "").trim();
  const entityId = String(searchParams.get("entityId") || "").trim();

  if (!isAllowedAttachmentEntityType(entityType) || !entityId) {
    return NextResponse.json({ error: "Valid entityType and entityId are required." }, { status: 400 });
  }

  const isPrivileged = auth.role === "admin" || auth.role === "hr";
  if (
    !isPrivileged &&
    (entityType === "onboarding_document" || entityType === "employee_certificate") &&
    entityId !== auth.user.id
  ) {
    return NextResponse.json({ error: "Forbidden: Cannot view another employee's attachments." }, { status: 403 });
  }

  const db = getAdminClient();
  if (entityType === "task_attachment" || entityType === "task") {
    const taskAuth = await authorizeTaskAttachmentAccess({
      db,
      organizationId: auth.organizationId,
      taskId: entityId,
      userId: auth.user.id,
      role: auth.role,
    });
    if (!taskAuth.allowed) {
      return NextResponse.json({ error: taskAuth.error }, { status: taskAuth.status });
    }
  }

  try {
    const res = await listEntityAttachments({
      db,
      organizationId: auth.organizationId,
      entityType,
      entityId,
    });
    return NextResponse.json({
      attachments: res.attachments,
      migrationPending: res.migrationPending,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || "Failed to load attachments." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireApprovedUser(request);
  if ("response" in auth) return auth.response;
  if (!auth.organizationId) {
    return NextResponse.json({ error: "Forbidden: Active organization context required." }, { status: 403 });
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const entityType = String(formData.get("entityType") || "").trim();
    const entityId = String(formData.get("entityId") || auth.user.id).trim();
    const docType = String(formData.get("docType") || "").trim() || null;

    if (!file) {
      return NextResponse.json({ error: "No file was provided." }, { status: 400 });
    }
    if (!isAllowedAttachmentEntityType(entityType) || !entityId) {
      return NextResponse.json({ error: "Valid entityType and entityId are required." }, { status: 400 });
    }

    const isPrivileged = auth.role === "admin" || auth.role === "hr";
    if (
      !isPrivileged &&
      (entityType === "onboarding_document" || entityType === "employee_certificate") &&
      entityId !== auth.user.id
    ) {
      return NextResponse.json(
        { error: "Forbidden: Only HR/Admin or the employee can upload these attachments." },
        { status: 403 }
      );
    }

    const db = getAdminClient();
    if (entityType === "task_attachment" || entityType === "task") {
      const taskAuth = await authorizeTaskAttachmentAccess({
        db,
        organizationId: auth.organizationId,
        taskId: entityId,
        userId: auth.user.id,
        role: auth.role,
      });
      if (!taskAuth.allowed) {
        return NextResponse.json({ error: taskAuth.error }, { status: taskAuth.status });
      }
    }

    const arrayBuffer =
      typeof (file as any).arrayBuffer === "function"
        ? await file.arrayBuffer()
        : await new Response(file as any).arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const uploaded = await uploadAndSaveEntityAttachment({
      db,
      organizationId: auth.organizationId,
      entityType,
      entityId,
      docType,
      fileName: file.name,
      buffer,
      uploadedBy: auth.user.id,
      verificationStatus:
        entityType === "onboarding_document" ||
        entityType === "employee_certificate" ||
        entityType === "task_attachment"
          ? "unverified"
          : "verified",
    });

    if (!uploaded.ok) {
      return NextResponse.json(
        { error: uploaded.error || "Upload failed." },
        { status: uploaded.status || 400 }
      );
    }

    return NextResponse.json({
      success: true,
      attachment: uploaded.attachment || null,
      storagePath: uploaded.storagePath,
      storageProvider: uploaded.storageProvider,
      signedUrl: uploaded.signedUrl,
      verificationStatus: uploaded.attachment?.verification_status || "unverified",
      migrationPending: Boolean(uploaded.migrationPending),
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to upload attachment." },
      { status: 500 }
    );
  }
}
