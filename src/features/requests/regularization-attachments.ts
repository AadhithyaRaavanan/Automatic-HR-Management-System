import "server-only";

import { NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { randomUUID } from "crypto";
import { Database } from "@/types/database.types";
import { getAdminClient, supabaseAdmin } from "@/lib/supabase/admin";
import { resolveUserOrganizationId } from "@/features/ems/teams-store";
import { REGULARIZATION_MAX_FILE_BYTES } from "@/features/requests/types";

export interface RegularizationCallerContext {
  user: any;
  userId: string;
  role: string;
  organizationId: string;
}

export async function getRegularizationCallerContext(
  request: NextRequest,
  admin: any
): Promise<RegularizationCallerContext | null> {
  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL || "https://dummy-project.supabase.co",
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "dummy-anon-key",
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll() {},
      },
    }
  );

  const authHeader = request.headers.get("Authorization");
  let user: any = null;
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    const { data } = await admin.auth.getUser(token);
    user = data?.user || null;
  }
  if (!user) {
    const { data } = await supabase.auth.getUser();
    user = data?.user || null;
  }
  if (!user) return null;

  const organizationId = await resolveUserOrganizationId(admin, user);
  let role = String(
    user.app_metadata?.user_role ||
      user.app_metadata?.role ||
      user.user_metadata?.role ||
      user.user_metadata?.user_role ||
      "employee"
  )
    .trim()
    .toLowerCase();

  try {
    const { data: member } = await admin
      .from("organization_members")
      .select("role")
      .eq("user_id", user.id)
      .eq("status", "active")
      .maybeSingle();
    if (member?.role) {
      role = String(member.role).trim().toLowerCase();
    }
  } catch {}

  const compactRole = role.replace(/[\s_-]+/g, "");
  const normalizedRole =
    compactRole === "superadmin" || compactRole === "admin" ? "admin" : role;

  return {
    user,
    userId: user.id,
    role: normalizedRole,
    organizationId,
  };
}

export const REGULARIZATION_PRIMARY_BUCKET = "regularization-docs";
export const REGULARIZATION_FALLBACK_BUCKET = "onboarding-docs";
export const REGULARIZATION_AUDIT_TABLE = "regularization_requests";
export const REGULARIZATION_ATTACHMENT_ACTION = "REGULARIZATION_ATTACHMENT_SAVED";
export const MAX_FALLBACK_DATA_URL_BYTES = 512 * 1024; // 512 KB inline fallback cap

export interface RegularizationAttachmentMetadata {
  request_id: string;
  document_name: string | null;
  document_url: string | null;
  storage_bucket: string | null;
  storage_path: string | null;
  file_mime: string | null;
  file_size: number | null;
  data_url_fallback?: string | null;
  created_at: string;
}

export function resolveRequestsAdminClient(): any {
  return (typeof getAdminClient === "function" ? getAdminClient() : supabaseAdmin) as any;
}

export function getRequestErrorText(error: unknown): { code: string; message: string } {
  const err = error as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown } | null;
  const code = typeof err?.code === "string" ? err.code : "";
  const message = [err?.message, err?.details, err?.hint]
    .filter((p): p is string => typeof p === "string" && p.length > 0)
    .join(" ");
  return { code, message };
}

export function extractMissingColumnName(error: unknown): string | null {
  const { code, message } = getRequestErrorText(error);
  const isMissingCol =
    code === "PGRST204" ||
    code === "42703" ||
    /could not find the ['"]?([a-zA-Z0-9_]+)['"]? column|column ['"]?([a-zA-Z0-9_.]+)['"]? (?:of relation .* )?does not exist/i.test(
      message
    );
  if (!isMissingCol) return null;
  const match = message.match(
    /(?:could not find the ['"]?([a-zA-Z0-9_]+)['"]? column|column ['"]?(?:[a-zA-Z0-9_]+\.)?([a-zA-Z0-9_]+)['"]?)/i
  );
  return (match?.[1] || match?.[2] || "").trim() || null;
}

export function isMissingTableError(error: unknown): boolean {
  const { code, message } = getRequestErrorText(error);
  return (
    code === "PGRST205" ||
    code === "42P01" ||
    /could not find the table|relation .* does not exist|schema cache/i.test(message)
  );
}

/**
 * Validates file type (.png or .pdf), size, and magic bytes for server uploads.
 */
export function inspectRegularizationFileBuffer(
  buffer: Buffer,
  fileName: string,
  declaredMime?: string
):
  | { valid: true; ext: "png" | "pdf"; mime: "image/png" | "application/pdf"; safeFileName: string }
  | { valid: false; error: string } {
  const trimmedName = String(fileName || "").trim();
  const lowerName = trimmedName.toLowerCase();
  const isPngExt = lowerName.endsWith(".png");
  const isPdfExt = lowerName.endsWith(".pdf");

  if (!isPngExt && !isPdfExt) {
    return { valid: false, error: "Only .png and .pdf files are supported." };
  }

  if (!buffer || buffer.length === 0) {
    return { valid: false, error: "Uploaded file is empty." };
  }

  if (buffer.length > REGULARIZATION_MAX_FILE_BYTES) {
    return { valid: false, error: "File exceeds the 5 MB upload size limit." };
  }

  const normalizedMime = String(declaredMime || "").trim().toLowerCase();
  if (normalizedMime) {
    if (isPngExt && normalizedMime !== "image/png") {
      return { valid: false, error: "Uploaded file MIME type does not match .png." };
    }
    if (isPdfExt && normalizedMime !== "application/pdf") {
      return { valid: false, error: "Uploaded file MIME type does not match .pdf." };
    }
  }

  if (buffer.length >= 4) {
    const isPngMagic =
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47;
    const isPdfMagic =
      buffer[0] === 0x25 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x44 &&
      buffer[3] === 0x46;

    if (isPngExt && !isPngMagic) {
      return { valid: false, error: "Invalid PNG file header." };
    }
    if (isPdfExt && !isPdfMagic) {
      return { valid: false, error: "Invalid PDF file header." };
    }
  }

  const safeBase =
    trimmedName.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^_+|_+$/g, "") ||
    `supporting-document.${isPngExt ? "png" : "pdf"}`;

  return {
    valid: true,
    ext: isPngExt ? "png" : "pdf",
    mime: isPngExt ? "image/png" : "application/pdf",
    safeFileName: safeBase,
  };
}

/**
 * Uploads a .png/.pdf attachment to Supabase Storage using SUPABASE_SERVICE_ROLE_KEY,
 * creating the primary bucket if needed, trying the shared onboarding-docs bucket next,
 * and degrading gracefully to inline/reference metadata if Storage is unavailable.
 */
export async function uploadRegularizationAttachmentToStorage(
  admin: any,
  params: {
    userId: string;
    organizationId?: string | null;
    fileName: string;
    buffer: Buffer;
    mime: "image/png" | "application/pdf";
  }
): Promise<{
  storageBucket: string | null;
  storagePath: string | null;
  signedUrl: string | null;
  dataUrlFallback: string | null;
  storageFallback: boolean;
}> {
  const safeName = params.fileName.replace(/[^a-zA-Z0-9._-]/g, "_") || `attachment`;
  const folderOrg = (params.organizationId || "default").replace(/[^a-zA-Z0-9_-]/g, "_");
  const folderUser = (params.userId || "user").replace(/[^a-zA-Z0-9_-]/g, "_");
  const objectPath = `regularizations/${folderOrg}/${folderUser}/${Date.now()}-${randomUUID().slice(0, 8)}-${safeName}`;

  const storageApi = admin?.storage;
  if (storageApi && typeof storageApi.from === "function") {
    const candidateBuckets = [REGULARIZATION_PRIMARY_BUCKET, REGULARIZATION_FALLBACK_BUCKET];

    for (let i = 0; i < candidateBuckets.length; i++) {
      const bucket = candidateBuckets[i];
      try {
        let uploadRes = await storageApi.from(bucket).upload(objectPath, params.buffer, {
          contentType: params.mime,
          upsert: true,
        });

        // Create primary bucket automatically when absent in schema/storage
        if (
          uploadRes?.error &&
          bucket === REGULARIZATION_PRIMARY_BUCKET &&
          typeof storageApi.createBucket === "function" &&
          /bucket not found|not found|404/i.test(String(uploadRes.error.message || ""))
        ) {
          try {
            await storageApi.createBucket(bucket, {
              public: false,
              fileSizeLimit: REGULARIZATION_MAX_FILE_BYTES,
              allowedMimeTypes: ["image/png", "application/pdf"],
            });
            uploadRes = await storageApi.from(bucket).upload(objectPath, params.buffer, {
              contentType: params.mime,
              upsert: true,
            });
          } catch {}
        }

        if (!uploadRes?.error) {
          let signedUrl: string | null = null;
          try {
            const signedRes = await storageApi
              .from(bucket)
              .createSignedUrl(objectPath, 60 * 60 * 24 * 7);
            signedUrl = signedRes?.data?.signedUrl || null;
          } catch {}

          return {
            storageBucket: bucket,
            storagePath: objectPath,
            signedUrl,
            dataUrlFallback: null,
            storageFallback: false,
          };
        }
      } catch {
        // Try next bucket or fallback gracefully
      }
    }
  }

  // Graceful fallback when storage buckets are unavailable
  const dataUrlFallback =
    params.buffer.length <= MAX_FALLBACK_DATA_URL_BYTES
      ? `data:${params.mime};base64,${params.buffer.toString("base64")}`
      : null;

  return {
    storageBucket: null,
    storagePath: null,
    signedUrl: null,
    dataUrlFallback,
    storageFallback: true,
  };
}

/**
 * Persists attachment metadata in audit_logs so reviewers/admins can view attached
 * filenames and files even when regularization_requests lacks optional document columns.
 */
export async function saveRegularizationAttachmentMetadata(
  admin: any,
  params: {
    requestId: string;
    employeeId: string;
    organizationId?: string | null;
    documentName?: string | null;
    documentUrl?: string | null;
    storageBucket?: string | null;
    storagePath?: string | null;
    fileMime?: string | null;
    fileSize?: number | null;
    dataUrlFallback?: string | null;
  }
): Promise<{ saved: boolean; error: string | null }> {
  const hasAnyAttachment = Boolean(
    params.documentName ||
      params.documentUrl ||
      params.storagePath ||
      params.dataUrlFallback
  );
  if (!hasAnyAttachment) {
    return { saved: true, error: null };
  }

  const now = new Date().toISOString();
  const metadata: RegularizationAttachmentMetadata = {
    request_id: params.requestId,
    document_name: params.documentName || null,
    document_url: params.documentUrl || null,
    storage_bucket: params.storageBucket || null,
    storage_path: params.storagePath || null,
    file_mime: params.fileMime || null,
    file_size: typeof params.fileSize === "number" ? params.fileSize : null,
    ...(params.dataUrlFallback ? { data_url_fallback: params.dataUrlFallback } : {}),
    created_at: now,
  };

  let payload: Record<string, unknown> = {
    actor_id: params.employeeId,
    action: REGULARIZATION_ATTACHMENT_ACTION,
    table_name: REGULARIZATION_AUDIT_TABLE,
    record_id: params.requestId,
    new_data: metadata,
    created_at: now,
  };

  if (params.organizationId) {
    payload.organization_id = params.organizationId;
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const { error } = await admin.from("audit_logs").insert(payload);
    if (!error) {
      return { saved: true, error: null };
    }

    const missingCol = extractMissingColumnName(error);
    const { code, message } = getRequestErrorText(error);
    if (
      "organization_id" in payload &&
      (missingCol === "organization_id" ||
        (code === "23503" && message.toLowerCase().includes("organization")))
    ) {
      const { organization_id: _omittedOrg, ...rest } = payload;
      payload = rest;
      continue;
    }
    if (missingCol && missingCol in payload && missingCol !== "new_data" && missingCol !== "action") {
      const { [missingCol]: _omitted, ...rest } = payload;
      payload = rest;
      continue;
    }
    if (isMissingTableError(error)) {
      return { saved: false, error: message };
    }

    return { saved: false, error: message || "Failed to persist attachment metadata" };
  }

  return { saved: false, error: "Failed to persist attachment metadata" };
}

export async function listRegularizationAttachmentsMap(
  admin: any,
  requestIds: string[]
): Promise<Map<string, RegularizationAttachmentMetadata>> {
  const result = new Map<string, RegularizationAttachmentMetadata>();
  if (!requestIds || requestIds.length === 0) return result;

  try {
    const { data, error } = await admin
      .from("audit_logs")
      .select("record_id, new_data, created_at")
      .eq("table_name", REGULARIZATION_AUDIT_TABLE)
      .eq("action", REGULARIZATION_ATTACHMENT_ACTION)
      .in("record_id", requestIds)
      .order("created_at", { ascending: true });

    if (error || !Array.isArray(data)) return result;

    for (const row of data) {
      const id = String(row?.record_id || row?.new_data?.request_id || "").trim();
      const raw = row?.new_data;
      if (!id || !raw || typeof raw !== "object") continue;
      result.set(id, {
        request_id: id,
        document_name: typeof raw.document_name === "string" ? raw.document_name : null,
        document_url: typeof raw.document_url === "string" ? raw.document_url : null,
        storage_bucket: typeof raw.storage_bucket === "string" ? raw.storage_bucket : null,
        storage_path: typeof raw.storage_path === "string" ? raw.storage_path : null,
        file_mime: typeof raw.file_mime === "string" ? raw.file_mime : null,
        file_size: typeof raw.file_size === "number" ? raw.file_size : null,
        data_url_fallback: typeof raw.data_url_fallback === "string" ? raw.data_url_fallback : null,
        created_at: typeof raw.created_at === "string" ? raw.created_at : String(row?.created_at || ""),
      });
    }
  } catch {}

  return result;
}

export async function getRegularizationAttachmentByRequestId(
  admin: any,
  requestId: string
): Promise<RegularizationAttachmentMetadata | null> {
  const map = await listRegularizationAttachmentsMap(admin, [requestId]);
  return map.get(requestId) ?? null;
}

export function resolvePublicAttachmentHref(
  requestId: string,
  meta?: {
    document_name?: string | null;
    document_url?: string | null;
    storage_bucket?: string | null;
    storage_path?: string | null;
    data_url_fallback?: string | null;
  } | null
): string | null {
  if (!meta) return null;
  if (meta.storage_path || meta.data_url_fallback) {
    return `/api/requests/regularizations/attachment?requestId=${encodeURIComponent(requestId)}`;
  }
  if (meta.document_url && /^https?:\/\//i.test(meta.document_url)) {
    return meta.document_url;
  }
  return null;
}
