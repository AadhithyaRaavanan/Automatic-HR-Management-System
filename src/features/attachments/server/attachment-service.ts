import "server-only";

import { getAdminClient } from "@/lib/supabase/admin";
import {
  ONBOARDING_DOCS_BUCKET,
  detectFileMimeAndExtension,
  ensureOnboardingDocsBucket,
} from "@/features/onboarding/storage";

export type AttachmentEntityType =
  | "onboarding_document"
  | "employee_certificate"
  | "regularization_request"
  | "leave_request"
  | "task"
  | "task_attachment";

export type AttachmentStorageProvider = "supabase_storage" | "google_drive";
export type AttachmentVerificationStatus = "unverified" | "verified" | "rejected";

export interface EntityAttachmentRecord {
  id: string;
  organization_id: string;
  entity_type: AttachmentEntityType;
  entity_id: string;
  doc_type: string | null;
  file_name: string;
  mime_type: string;
  file_size: number;
  storage_provider: AttachmentStorageProvider;
  external_file_id: string;
  file_url: string | null;
  uploaded_by: string | null;
  verification_status: AttachmentVerificationStatus;
  created_at: string;
}

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB

const ALLOWED_ENTITY_TYPES = new Set<AttachmentEntityType>([
  "onboarding_document",
  "employee_certificate",
  "regularization_request",
  "leave_request",
  "task",
  "task_attachment",
]);

export function isAllowedAttachmentEntityType(val: string): val is AttachmentEntityType {
  return ALLOWED_ENTITY_TYPES.has(val as AttachmentEntityType);
}

export function isGoogleDriveConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_DRIVE_CLIENT_EMAIL?.trim() &&
      process.env.GOOGLE_DRIVE_PRIVATE_KEY?.trim() &&
      process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID?.trim()
  );
}

export function resolveAttachmentStorageProvider(): AttachmentStorageProvider {
  return isGoogleDriveConfigured() ? "google_drive" : "supabase_storage";
}

function isMissingAttachmentsTableError(err: any): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /entity_attachments|does not exist|schema cache/i.test(msg)
  );
}

export async function recordEntityAttachmentMetadata(params: {
  db?: any;
  organizationId: string;
  entityType: AttachmentEntityType;
  entityId: string;
  docType?: string | null;
  fileName: string;
  mimeType: string;
  fileSize: number;
  storageProvider?: AttachmentStorageProvider;
  externalFileId: string;
  fileUrl?: string | null;
  uploadedBy?: string | null;
  verificationStatus?: AttachmentVerificationStatus;
}): Promise<{ ok: boolean; record?: EntityAttachmentRecord; migrationPending?: boolean; error?: string }> {
  const db = params.db || (getAdminClient() as any);
  const payload = {
    organization_id: params.organizationId,
    entity_type: params.entityType,
    entity_id: params.entityId,
    doc_type: params.docType || null,
    file_name: params.fileName,
    mime_type: params.mimeType,
    file_size: params.fileSize,
    storage_provider: params.storageProvider || resolveAttachmentStorageProvider(),
    external_file_id: params.externalFileId,
    file_url: params.fileUrl || null,
    uploaded_by: params.uploadedBy || null,
    verification_status: params.verificationStatus || "unverified",
  };

  const { data, error } = await db
    .from("entity_attachments")
    .insert(payload)
    .select("*")
    .maybeSingle();

  if (error) {
    if (isMissingAttachmentsTableError(error)) {
      return { ok: false, migrationPending: true };
    }
    return { ok: false, error: error.message || "Failed to persist attachment metadata." };
  }

  return { ok: true, record: data as EntityAttachmentRecord };
}

export async function updateEntityAttachmentVerificationStatus(params: {
  db?: any;
  organizationId: string;
  externalFileId: string;
  verificationStatus: AttachmentVerificationStatus;
}): Promise<void> {
  const db = params.db || (getAdminClient() as any);
  const { error } = await db
    .from("entity_attachments")
    .update({ verification_status: params.verificationStatus })
    .eq("organization_id", params.organizationId)
    .eq("external_file_id", params.externalFileId);

  if (error && !isMissingAttachmentsTableError(error)) {
    throw new Error(error.message || "Failed to update attachment verification status.");
  }
}

export async function listEntityAttachments(params: {
  db?: any;
  organizationId: string;
  entityType: AttachmentEntityType;
  entityId: string;
}): Promise<{ attachments: EntityAttachmentRecord[]; migrationPending: boolean }> {
  const db = params.db || (getAdminClient() as any);
  const { data, error } = await db
    .from("entity_attachments")
    .select("*")
    .eq("organization_id", params.organizationId)
    .eq("entity_type", params.entityType)
    .eq("entity_id", params.entityId)
    .order("created_at", { ascending: false });

  if (error) {
    if (isMissingAttachmentsTableError(error)) {
      return { attachments: [], migrationPending: true };
    }
    throw new Error(error.message || "Failed to load attachments.");
  }

  return {
    attachments: (Array.isArray(data) ? data : []) as EntityAttachmentRecord[],
    migrationPending: false,
  };
}

export async function uploadAndSaveEntityAttachment(params: {
  db?: any;
  organizationId: string;
  entityType: AttachmentEntityType;
  entityId: string;
  docType?: string | null;
  fileName: string;
  buffer: Buffer;
  uploadedBy: string;
  verificationStatus?: AttachmentVerificationStatus;
}): Promise<{
  ok: boolean;
  attachment?: EntityAttachmentRecord;
  signedUrl?: string | null;
  storagePath?: string;
  storageProvider?: AttachmentStorageProvider;
  migrationPending?: boolean;
  error?: string;
  status?: number;
}> {
  const db = params.db || (getAdminClient() as any);
  if (!params.buffer || params.buffer.length === 0) {
    return { ok: false, error: "Empty file provided.", status: 400 };
  }
  if (params.buffer.length > MAX_ATTACHMENT_BYTES) {
    return { ok: false, error: "File exceeds 10MB size limit.", status: 400 };
  }

  const detected = detectFileMimeAndExtension(params.buffer, params.fileName);
  if (!detected.valid) {
    return {
      ok: false,
      error: "Unsupported file format. Please upload a valid PDF, JPG, or PNG file.",
      status: 400,
    };
  }

  const safeName = (params.fileName || `attachment.${detected.ext}`).replace(/[^a-zA-Z0-9._-]/g, "_");
  const folderSegment =
    params.entityType === "task_attachment" || params.entityType === "task"
      ? "tasks"
      : params.entityType;
  const storagePath = `${params.organizationId}/${folderSegment}/${params.entityId}/${Date.now()}_${safeName}`;

  const uploadToBucket = () =>
    db.storage
      .from(ONBOARDING_DOCS_BUCKET)
      .upload(storagePath, params.buffer, {
        contentType: detected.mime,
        upsert: true,
      });

  let { error: uploadErr } = await uploadToBucket();
  if (uploadErr && /bucket\s+not\s+found|does\s+not\s+exist/i.test(String(uploadErr.message || ""))) {
    const ensured = await ensureOnboardingDocsBucket();
    if (ensured.ok) {
      const retry = await uploadToBucket();
      uploadErr = retry.error;
    }
  }

  if (uploadErr) {
    return {
      ok: false,
      error: uploadErr.message || "Failed to upload file to storage.",
      status: 500,
    };
  }

  let signedUrl: string | null = null;
  try {
    const { data: signed } = await db.storage
      .from(ONBOARDING_DOCS_BUCKET)
      .createSignedUrl(storagePath, 60 * 60 * 24);
    signedUrl = signed?.signedUrl || null;
  } catch {
    signedUrl = null;
  }

  const defaultVerification: AttachmentVerificationStatus =
    params.verificationStatus ||
    (params.entityType === "onboarding_document" ||
    params.entityType === "employee_certificate" ||
    params.entityType === "task_attachment"
      ? "unverified"
      : "verified");

  const metaRes = await recordEntityAttachmentMetadata({
    db,
    organizationId: params.organizationId,
    entityType: params.entityType,
    entityId: params.entityId,
    docType: params.docType || null,
    fileName: safeName,
    mimeType: detected.mime,
    fileSize: params.buffer.length,
    storageProvider: "supabase_storage",
    externalFileId: storagePath,
    fileUrl: signedUrl,
    uploadedBy: params.uploadedBy,
    verificationStatus: defaultVerification,
  });

  if (!metaRes.ok && !metaRes.migrationPending) {
    return { ok: false, error: metaRes.error || "Failed to save attachment metadata.", status: 500 };
  }

  return {
    ok: true,
    attachment: metaRes.record,
    signedUrl,
    storagePath,
    storageProvider: "supabase_storage",
    migrationPending: metaRes.migrationPending,
  };
}
